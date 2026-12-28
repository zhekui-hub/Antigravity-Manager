// Author: zhekui
// Purpose: Manage isolated macOS Antigravity multi-instance profiles, local refresh-token login,
//          and strictly read-only account pool dispatch with quota/reset metadata.
// Main functions:
//   list(), create(), update(), switch(), stop(), delete(): Isolated profile lifecycle and window focus.
//   import_refresh_token(): Exchange a refresh token in memory and write 0600 per-profile slot files.
//   list_pool_accounts(): Read ~/.antigravity_tools metadata and quota groups without exposing tokens.
//   assign_pool_account(), spawn_from_pool_account(): Bind or spawn isolated clones from pool records.

use super::oauth::profile_oauth_endpoints;
use super::process::snapshot_processes_with_identity;
use base64::Engine as _;
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::time::{sleep, timeout, Instant};

const DEFAULT_NAMES: [&str; 2] = ["work", "personal"];
const ALLOWED_COLORS: [&str; 6] = ["blue", "teal", "violet", "amber", "rose", "emerald"];
const EXE: &str = "Contents/MacOS/Antigravity";

#[derive(Serialize, Debug, Clone)]
pub struct ProfileInfo {
    pub name: String,
    pub label: String,
    pub color: String,
    pub is_default: bool,
    pub pid: Option<u32>,
    pub email: Option<String>,
    pub auth_slot: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct ImportTokenResult {
    pub name: String,
    pub email: String,
    pub auth_slot: String,
    pub pid: Option<u32>,
    pub restarted: bool,
}

#[derive(Serialize, Debug, Clone)]
pub struct PoolQuotaBucket {
    pub bucket_id: String,
    pub window: String,
    pub remaining_percent: u8,
    pub reset_time: Option<String>,
    pub description: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
pub struct PoolQuotaGroup {
    pub key: String,
    pub display_name: String,
    pub buckets: Vec<PoolQuotaBucket>,
}

#[derive(Serialize, Debug)]
pub struct PoolAccountInfo {
    pub id: String,
    pub email: String,
    pub name: Option<String>,
    pub subscription_tier: Option<String>,
    pub avg_quota_percent: Option<u8>,
    pub model_count: usize,
    pub quota_groups: Vec<PoolQuotaGroup>,
    pub quota_last_updated: Option<i64>,
    pub next_reset_time: Option<String>,
    pub oauth_channels: Vec<String>,
    pub probe_state: Option<String>,
    pub disabled: bool,
    pub banned: bool,
    pub is_forbidden: bool,
    pub is_host_current: bool,
    pub assigned_profiles: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TokenSlot {
    Legacy,
    Unified,
}

impl TokenSlot {
    fn as_str(self) -> &'static str {
        match self {
            TokenSlot::Legacy => "legacy",
            TokenSlot::Unified => "unified",
        }
    }
}

struct Profile {
    name: String,
    label: String,
    color: String,
    created_at: Option<String>,
    dir: PathBuf,
    app: PathBuf,
    marker: String,
}

fn profiles_root() -> Result<(PathBuf, u32), String> {
    let home = dirs::home_dir().ok_or("无法确定用户目录")?;
    let owner = fs::metadata(&home).map_err(|e| e.to_string())?.uid();
    Ok((home.join(".antigravity-tools-profiles"), owner))
}

fn validate_profile_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 32 {
        return Err("分身标识长度需在 1~32 个字符之间".into());
    }
    let mut chars = name.chars();
    let first = chars.next().unwrap();
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return Err("分身标识必须以小写字母或数字开头".into());
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err("分身标识仅支持小写字母、数字、连字符和下划线".into());
    }
    Ok(())
}

fn default_label_for(name: &str) -> String {
    match name {
        "work" => "工作分身".into(),
        "personal" => "个人分身".into(),
        other => other.to_string(),
    }
}

fn default_color_for(name: &str) -> String {
    match name {
        "work" => "blue".into(),
        "personal" => "teal".into(),
        other => {
            let sum: usize = other.bytes().map(usize::from).sum();
            ALLOWED_COLORS[sum % ALLOWED_COLORS.len()].to_string()
        }
    }
}

fn sanitize_color(color: Option<&str>, fallback_name: &str) -> String {
    if let Some(c) = color.map(str::trim).filter(|s| !s.is_empty()) {
        if ALLOWED_COLORS.contains(&c) {
            return c.to_string();
        }
    }
    default_color_for(fallback_name)
}

fn detect_installed_antigravity() -> Result<(PathBuf, String), String> {
    let home = dirs::home_dir().ok_or("无法确定用户目录")?;
    let app = [
        home.join("Applications/Antigravity.app"),
        PathBuf::from("/Applications/Antigravity.app"),
    ]
    .into_iter()
    .find(|a| a.join(EXE).is_file())
    .ok_or("未找到已安装的 Antigravity.app")?;

    let plist_path = app.join("Contents/Info.plist");
    let version = plist::Value::from_file(&plist_path)
        .ok()
        .and_then(|v| {
            v.as_dictionary()
                .and_then(|d| d.get("CFBundleShortVersionString"))
                .and_then(|s| s.as_string())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "2.43.1".to_string());
    Ok((app, version))
}

impl Profile {
    fn load(name: &str) -> Result<Self, String> {
        validate_profile_name(name)?;
        let home = dirs::home_dir().ok_or("无法确定用户目录")?;
        let root = home.join(".antigravity-tools-profiles");
        let dir = root.join(name);
        // Use only private profiles provisioned under ~/.antigravity-tools-profiles.
        // Never fall back to the default account, config or executable resolver.
        let mut paths = vec![
            root,
            dir.clone(),
            dir.join("home"),
            dir.join("data"),
            dir.join("profile.json"),
        ];
        for leaf in ["home/.gemini", "home/.gemini/antigravity", "home/Library"] {
            let path = dir.join(leaf);
            if fs::symlink_metadata(&path).is_ok() {
                paths.push(path);
            }
        }
        let owner = fs::metadata(&home).map_err(|e| e.to_string())?.uid();
        for path in paths {
            let meta = fs::symlink_metadata(&path).map_err(|_| format!("{name} 目录不完整"))?;
            let kind_ok = if path == dir.join("profile.json") {
                meta.is_file()
            } else {
                meta.is_dir()
            };
            if !kind_ok || meta.uid() != owner || meta.mode() & 0o022 != 0 {
                return Err(format!("{name} 路径或权限异常，已停止操作"));
            }
        }
        let meta: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("profile.json")).map_err(|e| e.to_string())?)
                .map_err(|_| format!("{name} 配置无法读取"))?;
        if meta["name"] != name || meta["symlink_policy"] != "none" || meta["enable_cli"] != false {
            return Err(format!("{name} 隔离配置不匹配"));
        }
        let app = [
            home.join("Applications/Antigravity.app"),
            PathBuf::from("/Applications/Antigravity.app"),
        ]
        .into_iter()
        .find(|a| {
            Some(a.as_path()) == meta["app_path"].as_str().map(Path::new) && a.join(EXE).is_file()
        })
        .ok_or("未找到配置指定的 Antigravity.app")?;
        let label = meta
            .get("label")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| default_label_for(name));
        let color = sanitize_color(meta.get("color").and_then(|v| v.as_str()), name);
        let created_at = meta
            .get("created_at")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let marker = format!("--user-data-dir={}", dir.join("data").display());
        Ok(Self {
            name: name.to_string(),
            label,
            color,
            created_at,
            dir,
            app,
            marker,
        })
    }

    fn pid(&self, system: &sysinfo::System) -> Result<Option<u32>, String> {
        let exe = self.app.join(EXE);
        let mut matches = system.processes().values().filter(|p| {
            p.exe() == Some(exe.as_path())
                && p.cmd().get(1).and_then(|s| s.to_str()) == Some(self.marker.as_str())
        });
        let pid = matches.next().map(|p| p.pid().as_u32());
        if matches.next().is_some() {
            return Err("多个进程使用同一数据目录，无法确认窗口".into());
        }
        Ok(pid)
    }

    fn read_logged_in_account(&self) -> (Option<String>, Option<String>) {
        let gemini = self.dir.join("home/.gemini");
        let unified_flag = gemini.join("antigravity-unified-session");
        let unified_active = fs::symlink_metadata(&unified_flag)
            .map(|m| m.is_file())
            .unwrap_or(false);
        let candidates: [(PathBuf, TokenSlot); 2] = if unified_active {
            [
                (
                    gemini.join("antigravity/antigravity-oauth-token-unified"),
                    TokenSlot::Unified,
                ),
                (
                    gemini.join("jetski-standalone-oauth-token-unified"),
                    TokenSlot::Unified,
                ),
            ]
        } else {
            [
                (
                    gemini.join("antigravity/antigravity-oauth-token"),
                    TokenSlot::Legacy,
                ),
                (
                    gemini.join("jetski-standalone-oauth-token"),
                    TokenSlot::Legacy,
                ),
            ]
        };

        for (path, slot) in candidates {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                continue;
            };
            if let Some(email) = val
                .get("id_token_email")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return (Some(email.to_string()), Some(slot.as_str().to_string()));
            }
        }
        (None, None)
    }

    fn to_info(&self, system: &sysinfo::System) -> Result<ProfileInfo, String> {
        let pid = self.pid(system)?;
        let (email, auth_slot) = self.read_logged_in_account();
        Ok(ProfileInfo {
            name: self.name.clone(),
            label: self.label.clone(),
            color: self.color.clone(),
            is_default: DEFAULT_NAMES.contains(&self.name.as_str()),
            pid,
            email,
            auth_slot,
            created_at: self.created_at.clone(),
        })
    }

    async fn launch(&self, project: Option<&Path>) -> Result<(), String> {
        let mut cmd = tokio::process::Command::new("/usr/bin/open");
        cmd.kill_on_drop(true)
            .args(["-n", "-a"])
            .arg(&self.app)
            .arg("--env")
            .arg(format!("HOME={}", self.dir.join("home").display()))
            .args(["--env", "SSH_CONNECTION=1", "--args"])
            .arg(&self.marker);
        if let Some(path) = project {
            if !path.is_absolute() || !path.is_dir() {
                return Err("请选择有效的本地目录".into());
            }
            cmd.arg(path);
        }
        let result = timeout(Duration::from_secs(8), cmd.output())
            .await
            .map_err(|_| "启动请求超时，请刷新窗口状态")?
            .map_err(|e| e.to_string())?;
        if !result.status.success() {
            return Err("macOS 未能启动 Antigravity".into());
        }
        Ok(())
    }
}

fn discover_profile_names() -> Result<Vec<String>, String> {
    let (root, owner) = profiles_root()?;
    match fs::symlink_metadata(&root) {
        Ok(meta) => {
            if !meta.is_dir() || meta.uid() != owner || meta.mode() & 0o022 != 0 {
                return Err("分身根目录路径或权限异常".into());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            ensure_private_dir(&root)?;
            if detect_installed_antigravity().is_ok() {
                for &default_name in &DEFAULT_NAMES {
                    let _ = create(Some(default_name), None, None);
                }
            }
        }
        Err(e) => return Err(format!("无法访问分身根目录：{e}")),
    }
    let mut custom = Vec::new();
    let entries = fs::read_dir(&root).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if DEFAULT_NAMES.contains(&name.as_str()) {
            continue;
        }
        if validate_profile_name(&name).is_err() {
            continue;
        }
        let p = entry.path();
        let Ok(m) = fs::symlink_metadata(&p) else {
            continue;
        };
        if m.is_dir() && p.join("profile.json").is_file() {
            custom.push(name);
        }
    }
    custom.sort();

    let mut ordered = Vec::new();
    for &default_name in &DEFAULT_NAMES {
        if root.join(default_name).join("profile.json").is_file() {
            ordered.push(default_name.to_string());
        }
    }
    ordered.extend(custom);
    Ok(ordered)
}

pub fn list() -> Result<Vec<ProfileInfo>, String> {
    let system = snapshot_processes_with_identity();
    let names = discover_profile_names()?;
    let mut rows = Vec::with_capacity(names.len());
    for name in names {
        let profile = Profile::load(&name)?;
        rows.push(profile.to_info(&system)?);
    }
    Ok(rows)
}

fn allocate_slug(base_hint: &str) -> Result<String, String> {
    let (root, _) = profiles_root()?;
    let mut slug: String = base_hint
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    slug = slug.trim_matches('-').chars().take(24).collect();
    if slug.is_empty()
        || !slug
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        slug = "clone".into();
    }
    if !root.join(&slug).exists() && validate_profile_name(&slug).is_ok() {
        return Ok(slug);
    }
    for n in 2..=99 {
        let candidate = format!("{slug}-{n}");
        if !root.join(&candidate).exists() && validate_profile_name(&candidate).is_ok() {
            return Ok(candidate);
        }
    }
    Err("无法分配新的分身标识，请手动指定名称".into())
}

pub fn create(
    name: Option<&str>,
    label: Option<&str>,
    color: Option<&str>,
) -> Result<ProfileInfo, String> {
    let (root, owner) = profiles_root()?;
    ensure_private_dir(&root)?;
    let root_meta = fs::symlink_metadata(&root).map_err(|e| e.to_string())?;
    if !root_meta.is_dir() || root_meta.uid() != owner || root_meta.mode() & 0o022 != 0 {
        return Err("分身根目录权限异常".into());
    }

    let trimmed_label = label.map(str::trim).filter(|s| !s.is_empty());
    let slug = match name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(explicit) => {
            validate_profile_name(explicit)?;
            if root.join(explicit).exists() {
                return Err(format!("分身标识 {explicit} 已存在"));
            }
            explicit.to_string()
        }
        None => allocate_slug(trimmed_label.unwrap_or("clone"))?,
    };

    let display_label = trimmed_label
        .map(str::to_string)
        .unwrap_or_else(|| default_label_for(&slug));
    let chosen_color = sanitize_color(color, &slug);
    let (app_path, app_version) = detect_installed_antigravity()?;

    let dir = root.join(&slug);
    ensure_private_dir(&dir)?;
    ensure_private_dir(&dir.join("home"))?;
    ensure_private_dir(&dir.join("home/.gemini"))?;
    ensure_private_dir(&dir.join("home/.gemini/antigravity"))?;
    ensure_private_dir(&dir.join("data"))?;
    ensure_private_dir(&dir.join("logs"))?;

    let meta = serde_json::json!({
        "name": slug,
        "label": display_label,
        "color": chosen_color,
        "created_at": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
        "app_path": app_path.to_string_lossy(),
        "app_version": app_version,
        "symlink_policy": "none",
        "enable_cli": false,
        "authenticated": false
    });
    let bytes = serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?;
    write_private_file(&dir.join("profile.json"), &bytes)?;

    let system = snapshot_processes_with_identity();
    Profile::load(&slug)?.to_info(&system)
}

pub fn update(name: &str, label: Option<&str>, color: Option<&str>) -> Result<ProfileInfo, String> {
    let profile = Profile::load(name)?;
    let meta_path = profile.dir.join("profile.json");
    let lock = File::open(&meta_path).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| format!("{name} 正在执行其他操作，请稍后重试"))?;

    let mut meta: serde_json::Value =
        serde_json::from_slice(&fs::read(&meta_path).map_err(|e| e.to_string())?)
            .map_err(|_| format!("{name} 配置无法读取"))?;
    let obj = meta
        .as_object_mut()
        .ok_or_else(|| format!("{name} 配置格式无效"))?;

    if let Some(lbl) = label.map(str::trim).filter(|s| !s.is_empty()) {
        obj.insert("label".into(), lbl.to_string().into());
    }
    if let Some(c) = color.map(str::trim).filter(|s| ALLOWED_COLORS.contains(s)) {
        obj.insert("color".into(), c.to_string().into());
    }
    let bytes = serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?;
    write_private_file(&meta_path, &bytes)?;

    let system = snapshot_processes_with_identity();
    Profile::load(name)?.to_info(&system)
}

async fn current_pid(profile: &Profile) -> Result<Option<u32>, String> {
    let snapshot = tokio::task::spawn_blocking(snapshot_processes_with_identity)
        .await
        .map_err(|e| e.to_string())?;
    profile.pid(&snapshot)
}

async fn launch_and_focus(
    profile: &Profile,
    name: &str,
    project: Option<&Path>,
) -> Result<u32, String> {
    let mut pid = current_pid(profile).await?;
    if pid.is_some() && project.is_some() {
        return Err("窗口已启动，请在该窗口内打开项目".into());
    }
    if pid.is_none() {
        profile.launch(project).await?;
    }
    let deadline = Instant::now() + Duration::from_secs(18);
    let mut requested = None;
    while Instant::now() < deadline {
        if let Some(id) = pid {
            let active = NSWorkspace::sharedWorkspace()
                .frontmostApplication()
                .map(|app| app.processIdentifier());
            if active == Some(id as i32) {
                return Ok(id);
            }
            if let Some((target, until)) = requested {
                if target != id || Instant::now() >= until {
                    break;
                }
            } else if let Some(app) =
                NSRunningApplication::runningApplicationWithProcessIdentifier(id as i32)
            {
                if app.isFinishedLaunching() {
                    let _ =
                        app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
                    requested = Some((id, Instant::now() + Duration::from_secs(4)));
                }
            }
        } else if requested.is_some() {
            break;
        }
        sleep(Duration::from_millis(200)).await;
        pid = current_pid(profile).await?;
    }
    if let Some(id) = pid {
        return Ok(id);
    }
    Err(format!("未确认 {name} 已启动，请检查窗口"))
}

async fn stop_verified_profile(profile: &Profile, name: &str) -> Result<bool, String> {
    let Some(pid) = current_pid(profile).await? else {
        return Ok(false);
    };
    let rc = unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    if rc != 0 {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() != Some(libc::ESRCH) {
            return Err(format!("无法停止 {name} 窗口（PID {pid}）：{err}"));
        }
    }
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if current_pid(profile).await?.is_none() {
            sleep(Duration::from_millis(300)).await;
            return Ok(true);
        }
        sleep(Duration::from_millis(200)).await;
    }
    Err(format!("等待 {name} 窗口退出超时，请手动关闭后重试"))
}

pub async fn switch(name: &str, project: Option<&Path>) -> Result<u32, String> {
    let profile = Profile::load(name)?;
    let lock = File::open(profile.dir.join("profile.json")).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| format!("{name} 正在启动，请稍后刷新"))?;
    launch_and_focus(&profile, name, project).await
}

pub async fn stop(name: &str) -> Result<bool, String> {
    let profile = Profile::load(name)?;
    let lock = File::open(profile.dir.join("profile.json")).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| format!("{name} 正在执行其他操作，请稍后重试"))?;
    stop_verified_profile(&profile, name).await
}

pub async fn delete(name: &str) -> Result<(), String> {
    if DEFAULT_NAMES.contains(&name) {
        return Err("默认分身 work / personal 不允许删除".into());
    }
    let profile = Profile::load(name)?;
    let (root, owner) = profiles_root()?;
    if profile.dir.parent() != Some(root.as_path()) {
        return Err("分身路径异常，已拒绝删除".into());
    }
    if current_pid(&profile).await?.is_some() {
        return Err("请先停止该分身窗口后再删除".into());
    }
    let meta = fs::symlink_metadata(&profile.dir).map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.file_type().is_symlink() || meta.uid() != owner {
        return Err("分身目录权限异常，已拒绝删除".into());
    }
    fs::remove_dir_all(&profile.dir).map_err(|e| format!("删除分身目录失败：{e}"))
}

#[derive(Deserialize)]
struct GoogleTokenResponse {
    access_token: String,
    expires_in: i64,
    #[serde(default)]
    token_type: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
}

#[derive(Deserialize)]
struct GoogleUserInfo {
    email: String,
}

#[derive(Serialize)]
struct AgyTokenDetails {
    access_token: String,
    token_type: String,
    refresh_token: String,
    expiry: String,
    expires_in: i64,
}

#[derive(Serialize)]
struct AgyOAuthTokenFile {
    token: AgyTokenDetails,
    auth_method: String,
    id_token_email: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    id_token: Option<String>,
}

#[derive(Serialize)]
struct OAuthCredsFile {
    access_token: String,
    refresh_token: String,
    token_type: String,
    expiry_date: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    id_token: Option<String>,
    scope: String,
}

struct ExchangedGrant {
    access_token: String,
    token_type: String,
    refresh_token: String,
    expires_in: i64,
    id_token: Option<String>,
    email: String,
    slot: TokenSlot,
}

fn parse_refresh_token_input(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入刷新令牌".into());
    }
    let token = if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let value: serde_json::Value = serde_json::from_str(trimmed)
            .map_err(|_| "JSON 格式无效，请检查粘贴内容".to_string())?;
        let extract = |obj: &serde_json::Value| -> Option<String> {
            obj.get("refresh_token")
                .or_else(|| obj.get("refreshToken"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        match value {
            serde_json::Value::Object(_) => {
                extract(&value).ok_or_else(|| "JSON 中缺少 refresh_token 字段".to_string())?
            }
            serde_json::Value::Array(items) => {
                if items.is_empty() {
                    return Err("JSON 数组为空".into());
                }
                if items.len() > 1 {
                    return Err("检测到多条账号 JSON，请使用顶部「刷新令牌导入」批量分配".into());
                }
                extract(&items[0]).ok_or_else(|| "JSON 中缺少 refresh_token 字段".to_string())?
            }
            _ => return Err("无法从粘贴内容中识别刷新令牌".into()),
        }
    } else {
        trimmed.to_string()
    };

    if token.len() < 20 || token.chars().any(char::is_whitespace) {
        return Err("刷新令牌格式无效".into());
    }
    Ok(token)
}

fn read_only_upstream_proxy_url() -> Option<String> {
    let env_present = [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ]
    .iter()
    .any(|k| std::env::var(k).ok().is_some_and(|v| !v.trim().is_empty()));
    if env_present {
        return None;
    }
    let path = dirs::home_dir()?.join(".antigravity_tools/gui_config.json");
    let text = fs::read_to_string(path).ok()?;
    let val: serde_json::Value = serde_json::from_str(&text).ok()?;
    let upstream = val.get("proxy")?.get("upstream_proxy")?;
    if !upstream.get("enabled")?.as_bool()? {
        return None;
    }
    let url = upstream.get("url")?.as_str()?.trim();
    if url.is_empty() {
        None
    } else {
        Some(url.to_string())
    }
}

fn build_isolated_http_client() -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20));
    if let Some(proxy_url) = read_only_upstream_proxy_url() {
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    builder
        .build()
        .map_err(|e| format!("初始化本地 HTTP 客户端失败：{e}"))
}

fn email_from_id_token(id_token: &str) -> Option<String> {
    let payload_b64 = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(payload_b64))
        .ok()?;
    let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    val.get("email")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

async fn exchange_refresh_token(refresh_token: &str) -> Result<ExchangedGrant, String> {
    let client = build_isolated_http_client()?;
    let (token_url, userinfo_url, legacy_client, unified_client) = profile_oauth_endpoints();
    let clients = [
        (TokenSlot::Legacy, legacy_client.0, legacy_client.1),
        (TokenSlot::Unified, unified_client.0, unified_client.1),
    ];

    let mut matched: Option<(TokenSlot, GoogleTokenResponse)> = None;
    let mut errors = Vec::new();

    for (slot, client_id, client_secret) in clients {
        let resp = client
            .post(token_url)
            .form(&[
                ("client_id", client_id),
                ("client_secret", client_secret),
                ("refresh_token", refresh_token),
                ("grant_type", "refresh_token"),
            ])
            .send()
            .await
            .map_err(|e| format!("连接 Google OAuth 失败，请检查本机代理或网络：{e}"))?;

        if resp.status().is_success() {
            let parsed = resp
                .json::<GoogleTokenResponse>()
                .await
                .map_err(|e| format!("解析 Google 令牌响应失败：{e}"))?;
            matched = Some((slot, parsed));
            break;
        }

        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let code = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
            .unwrap_or_else(|| status.as_u16().to_string());
        errors.push(format!("{}({})", slot.as_str(), code));

        if !status.is_client_error() {
            return Err(format!(
                "Google OAuth 服务返回错误（HTTP {}）",
                status.as_u16()
            ));
        }
    }

    let (slot, token_resp) = matched.ok_or_else(|| {
        format!(
            "刷新令牌验证失败（{}），令牌可能已失效、被撤销或不属于 Antigravity 客户端",
            errors.join(" / ")
        )
    })?;

    let userinfo_email = match client
        .get(userinfo_url)
        .bearer_auth(&token_resp.access_token)
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp
            .json::<GoogleUserInfo>()
            .await
            .ok()
            .map(|u| u.email.trim().to_string())
            .filter(|s| !s.is_empty()),
        _ => None,
    };

    let email = userinfo_email
        .or_else(|| token_resp.id_token.as_deref().and_then(email_from_id_token))
        .ok_or_else(|| "令牌兑换成功，但未能获取账号邮箱，请检查 OAuth 授权范围".to_string())?;

    let final_refresh = token_resp
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(refresh_token)
        .to_string();

    Ok(ExchangedGrant {
        access_token: token_resp.access_token,
        token_type: if token_resp.token_type.trim().is_empty() {
            "Bearer".to_string()
        } else {
            token_resp.token_type
        },
        refresh_token: final_refresh,
        expires_in: token_resp.expires_in.max(1),
        id_token: token_resp.id_token,
        email,
        slot,
    })
}

fn ensure_private_dir(path: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(format!("目录路径异常：{}", path.display()));
        }
    } else {
        fs::create_dir_all(path).map_err(|e| e.to_string())?;
    }
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(format!("拒绝写入软链接路径：{}", path.display()));
        }
    }
    let parent = path.parent().ok_or("无效的目标文件路径")?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("无效的文件名")?;
    let tmp = parent.join(format!(".{file_name}.tmp.{}", std::process::id()));
    let _ = fs::remove_file(&tmp);
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

fn remove_if_regular(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.is_file() {
            let _ = fs::remove_file(path);
        }
    }
}

fn write_profile_credentials(profile: &Profile, grant: &ExchangedGrant) -> Result<(), String> {
    let gemini_dir = profile.dir.join("home/.gemini");
    let agy_dir = gemini_dir.join("antigravity");
    ensure_private_dir(&gemini_dir)?;
    ensure_private_dir(&agy_dir)?;

    let expiry = chrono::Utc::now() + chrono::Duration::seconds(grant.expires_in);
    let payload = AgyOAuthTokenFile {
        token: AgyTokenDetails {
            access_token: grant.access_token.clone(),
            token_type: grant.token_type.clone(),
            refresh_token: grant.refresh_token.clone(),
            expiry: expiry.to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
            expires_in: grant.expires_in,
        },
        auth_method: "consumer".into(),
        id_token_email: grant.email.clone(),
        id_token: grant.id_token.clone(),
    };
    let token_bytes = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;

    let unified_flag = gemini_dir.join("antigravity-unified-session");
    let legacy_hub = agy_dir.join("antigravity-oauth-token");
    let legacy_standalone = gemini_dir.join("jetski-standalone-oauth-token");
    let unified_hub = agy_dir.join("antigravity-oauth-token-unified");
    let unified_standalone = gemini_dir.join("jetski-standalone-oauth-token-unified");

    match grant.slot {
        TokenSlot::Unified => {
            write_private_file(&unified_hub, &token_bytes)?;
            write_private_file(&unified_standalone, &token_bytes)?;
            write_private_file(&unified_flag, b"")?;
            remove_if_regular(&legacy_hub);
            remove_if_regular(&legacy_standalone);
        }
        TokenSlot::Legacy => {
            write_private_file(&legacy_hub, &token_bytes)?;
            write_private_file(&legacy_standalone, &token_bytes)?;
            remove_if_regular(&unified_flag);
            remove_if_regular(&unified_hub);
            remove_if_regular(&unified_standalone);
        }
    }

    let oauth_creds = OAuthCredsFile {
        access_token: grant.access_token.clone(),
        refresh_token: grant.refresh_token.clone(),
        token_type: grant.token_type.clone(),
        expiry_date: expiry.timestamp_millis(),
        id_token: grant.id_token.clone(),
        scope: "https://www.googleapis.com/auth/userinfo.email openid https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.profile".into(),
    };
    let oauth_bytes = serde_json::to_vec_pretty(&oauth_creds).map_err(|e| e.to_string())?;
    write_private_file(&gemini_dir.join("oauth_creds.json"), &oauth_bytes)?;

    let accounts_json = serde_json::json!({
        "active": grant.email,
        "old": []
    });
    let accounts_bytes = serde_json::to_vec_pretty(&accounts_json).map_err(|e| e.to_string())?;
    write_private_file(&gemini_dir.join("google_accounts.json"), &accounts_bytes)?;

    Ok(())
}

async fn apply_grant_to_profile(
    profile: &Profile,
    grant: &ExchangedGrant,
    launch_after: bool,
) -> Result<ImportTokenResult, String> {
    let lock = File::open(profile.dir.join("profile.json")).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| format!("{} 正在执行其他操作，请稍后重试", profile.name))?;

    let restarted = stop_verified_profile(profile, &profile.name).await?;
    write_profile_credentials(profile, grant)?;

    let pid = if launch_after || restarted {
        Some(launch_and_focus(profile, &profile.name, None).await?)
    } else {
        None
    };

    Ok(ImportTokenResult {
        name: profile.name.clone(),
        email: grant.email.clone(),
        auth_slot: grant.slot.as_str().to_string(),
        pid,
        restarted,
    })
}

pub async fn import_refresh_token(
    name: &str,
    refresh_token: &str,
    launch_after: bool,
) -> Result<ImportTokenResult, String> {
    let profile = Profile::load(name)?;
    let parsed_token = parse_refresh_token_input(refresh_token)?;
    let grant = exchange_refresh_token(&parsed_token).await?;
    apply_grant_to_profile(&profile, &grant, launch_after).await
}

fn tools_pool_dir() -> Result<PathBuf, String> {
    Ok(dirs::home_dir()
        .ok_or("无法确定用户目录")?
        .join(".antigravity_tools"))
}

fn validate_account_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("无效的账号池 ID".into());
    }
    Ok(())
}

fn classify_quota_group_key(display_name: &str, bucket_ids: &[String]) -> String {
    let lower = display_name.to_ascii_lowercase();
    if lower.contains("claude")
        || lower.contains("gpt")
        || lower.contains("3p")
        || bucket_ids
            .iter()
            .any(|id| id.to_ascii_lowercase().starts_with("3p"))
    {
        return "claude".into();
    }
    if lower.contains("neon") || lower.contains("argon") {
        return "argon".into();
    }
    if lower.contains("gemini")
        || bucket_ids
            .iter()
            .any(|id| id.to_ascii_lowercase().starts_with("gemini"))
    {
        return "gemini".into();
    }
    "other".into()
}

fn normalize_bucket_window(window: &str, bucket_id: &str) -> String {
    let combined = format!("{window} {bucket_id}").to_ascii_lowercase();
    if combined.contains("5h") || combined.contains("hour") {
        "5h".into()
    } else if combined.contains("week") || combined.contains("7d") {
        "weekly".into()
    } else if !window.trim().is_empty() {
        window.trim().to_ascii_lowercase()
    } else {
        "other".into()
    }
}

fn parse_quota_groups(quota: Option<&serde_json::Value>) -> (Vec<PoolQuotaGroup>, Option<String>) {
    let Some(q) = quota else {
        return (Vec::new(), None);
    };

    let models = q.get("models").and_then(|v| v.as_array());
    let mut model_reset_by_key: HashMap<&str, String> = HashMap::new();
    if let Some(list) = models {
        for m in list {
            let name = m
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let rt = m
                .get("reset_time")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(rt) = rt else { continue };
            let key = if name.starts_with("claude") || name.starts_with("gpt") {
                "claude"
            } else if name.starts_with("gemini") {
                "gemini"
            } else {
                continue;
            };
            model_reset_by_key
                .entry(key)
                .and_modify(|existing| {
                    if rt < existing.as_str() {
                        *existing = rt.to_string();
                    }
                })
                .or_insert_with(|| rt.to_string());
        }
    }

    let mut groups = Vec::new();
    if let Some(raw_groups) = q.get("quota_groups").and_then(|v| v.as_array()) {
        for g in raw_groups {
            let display_name = g
                .get("display_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let raw_buckets = g
                .get("buckets")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let bucket_ids: Vec<String> = raw_buckets
                .iter()
                .filter_map(|b| {
                    b.get("bucket_id")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                })
                .collect();
            let key = classify_quota_group_key(&display_name, &bucket_ids);

            let mut buckets = Vec::new();
            for b in raw_buckets {
                let bucket_id = b
                    .get("bucket_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let raw_window = b.get("window").and_then(|v| v.as_str()).unwrap_or("");
                let window = normalize_bucket_window(raw_window, &bucket_id);
                let frac = b
                    .get("remaining_fraction")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .clamp(0.0, 1.0);
                let remaining_percent = (frac * 100.0).round() as u8;
                let mut reset_time = b
                    .get("reset_time")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if reset_time.is_none() && window == "5h" && remaining_percent < 100 {
                    reset_time = model_reset_by_key.get(key.as_str()).cloned();
                }
                let description = b
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                buckets.push(PoolQuotaBucket {
                    bucket_id,
                    window,
                    remaining_percent,
                    reset_time,
                    description,
                });
            }

            // Show immediate 5h window before weekly window.
            buckets.sort_by_key(|b| match b.window.as_str() {
                "5h" => 0,
                "weekly" => 1,
                _ => 2,
            });

            if !buckets.is_empty() {
                groups.push(PoolQuotaGroup {
                    key,
                    display_name: if display_name.is_empty() {
                        "Models".into()
                    } else {
                        display_name
                    },
                    buckets,
                });
            }
        }
    } else if let Some(list) = models {
        // Fallback for accounts without quota_groups: synthesize Gemini & Claude summaries from models.
        for (key, title, matcher) in [
            ("gemini", "Gemini Models", true),
            ("claude", "Claude and GPT models", false),
        ] {
            let matching: Vec<&serde_json::Value> = list
                .iter()
                .filter(|m| {
                    let n = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if matcher {
                        n.starts_with("gemini")
                    } else {
                        n.starts_with("claude") || n.starts_with("gpt")
                    }
                })
                .collect();
            if matching.is_empty() {
                continue;
            }
            let min_pct = matching
                .iter()
                .filter_map(|m| m.get("percentage").and_then(|v| v.as_u64()))
                .min()
                .unwrap_or(0)
                .min(100) as u8;
            let earliest_reset = matching
                .iter()
                .filter_map(|m| m.get("reset_time").and_then(|v| v.as_str()))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .min()
                .map(str::to_string);
            groups.push(PoolQuotaGroup {
                key: key.into(),
                display_name: title.into(),
                buckets: vec![PoolQuotaBucket {
                    bucket_id: format!("{key}-fallback"),
                    window: "5h".into(),
                    remaining_percent: min_pct,
                    reset_time: earliest_reset,
                    description: None,
                }],
            });
        }
    }

    groups.sort_by_key(|g| match g.key.as_str() {
        "gemini" => 0,
        "argon" => 1,
        "claude" => 2,
        _ => 3,
    });

    let now = chrono::Utc::now();
    let parse_future = |rt: &Option<String>| -> Option<(chrono::DateTime<chrono::Utc>, String)> {
        let s = rt.as_deref()?;
        let dt = chrono::DateTime::parse_from_rfc3339(s)
            .ok()?
            .with_timezone(&chrono::Utc);
        if dt > now {
            Some((dt, s.to_string()))
        } else {
            None
        }
    };

    let next_consumed = groups
        .iter()
        .flat_map(|g| g.buckets.iter())
        .filter(|b| b.remaining_percent < 100)
        .filter_map(|b| parse_future(&b.reset_time))
        .min_by_key(|(dt, _)| *dt)
        .map(|(_, s)| s);

    let next_any = groups
        .iter()
        .flat_map(|g| g.buckets.iter())
        .filter_map(|b| parse_future(&b.reset_time))
        .min_by_key(|(dt, _)| *dt)
        .map(|(_, s)| s);

    (groups, next_consumed.or(next_any))
}

/// Strictly read-only inspection of ~/.antigravity_tools/accounts.json + accounts/<id>.json.
/// Never writes to or mutates the host Antigravity Tools account pool, and never returns tokens.
pub fn list_pool_accounts() -> Result<Vec<PoolAccountInfo>, String> {
    let root = tools_pool_dir()?;
    let index_path = root.join("accounts.json");
    if !index_path.is_file() {
        return Ok(Vec::new());
    }
    let idx_val: serde_json::Value = serde_json::from_slice(
        &fs::read(&index_path).map_err(|e| format!("读取账号池索引失败：{e}"))?,
    )
    .map_err(|e| format!("解析账号池索引失败：{e}"))?;

    let current_id = idx_val.get("current_account_id").and_then(|v| v.as_str());
    let current_classic_id = idx_val
        .get("current_classic_account_id")
        .and_then(|v| v.as_str());

    let mut assigned_by_email: HashMap<String, Vec<String>> = HashMap::new();
    if let Ok(profiles) = list() {
        for p in profiles {
            if let Some(email) = p.email {
                assigned_by_email
                    .entry(email.to_ascii_lowercase())
                    .or_default()
                    .push(p.name);
            }
        }
    }

    let mut out = Vec::new();
    let entries = idx_val
        .get("accounts")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for entry in entries {
        let Some(id) = entry.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if validate_account_id(id).is_err() {
            continue;
        }
        let acc_path = root.join("accounts").join(format!("{id}.json"));
        let Ok(acc_bytes) = fs::read(&acc_path) else {
            continue;
        };
        let Ok(acc) = serde_json::from_slice::<serde_json::Value>(&acc_bytes) else {
            continue;
        };
        let email = acc
            .get("email")
            .and_then(|v| v.as_str())
            .or_else(|| entry.get("email").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        if email.is_empty() {
            continue;
        }

        let name = acc
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let quota = acc.get("quota");
        let subscription_tier = quota
            .and_then(|q| q.get("subscription_tier"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty());
        let is_forbidden = quota
            .and_then(|q| q.get("is_forbidden"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let models = quota
            .and_then(|q| q.get("models"))
            .and_then(|v| v.as_array());
        let model_count = models.map(|m| m.len()).unwrap_or(0);
        let avg_quota_percent = models.and_then(|list| {
            if list.is_empty() {
                return None;
            }
            let sum: u64 = list
                .iter()
                .filter_map(|m| m.get("percentage").and_then(|v| v.as_u64()))
                .sum();
            Some((sum / list.len() as u64).min(100) as u8)
        });
        let quota_last_updated = quota
            .and_then(|q| q.get("last_updated"))
            .and_then(|v| v.as_i64());
        let (quota_groups, next_reset_time) = parse_quota_groups(quota);

        let mut oauth_channels = Vec::new();
        if let Some(tok) = acc.get("token") {
            let push_slot = |channels: &mut Vec<String>, key: &str| {
                let slot = if key.contains("unified") || key.contains("gcp") {
                    "unified"
                } else {
                    "legacy"
                };
                if !channels.iter().any(|c| c == slot) {
                    channels.push(slot.to_string());
                }
            };
            if let Some(k) = tok.get("oauth_client_key").and_then(|v| v.as_str()) {
                push_slot(&mut oauth_channels, k);
            }
            if let Some(map) = tok.get("channel_tokens").and_then(|v| v.as_object()) {
                for k in map.keys() {
                    push_slot(&mut oauth_channels, k);
                }
            }
        }

        let probe_state = acc
            .get("probe_state")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let disabled = acc
            .get("disabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let banned = acc.get("banned").and_then(|v| v.as_bool()).unwrap_or(false)
            || probe_state.as_deref() == Some("banned");
        let is_host_current = current_id == Some(id) || current_classic_id == Some(id);
        let assigned_profiles = assigned_by_email
            .get(&email.to_ascii_lowercase())
            .cloned()
            .unwrap_or_default();

        out.push(PoolAccountInfo {
            id: id.to_string(),
            email,
            name,
            subscription_tier,
            avg_quota_percent,
            model_count,
            quota_groups,
            quota_last_updated,
            next_reset_time,
            oauth_channels,
            probe_state,
            disabled,
            banned,
            is_forbidden,
            is_host_current,
            assigned_profiles,
        });
    }

    out.sort_by(|a, b| {
        let unhealthy = |x: &PoolAccountInfo| x.banned || x.disabled || x.is_forbidden;
        let tier_rank = |x: &PoolAccountInfo| match x.subscription_tier.as_deref() {
            Some("ULTRA") => 0,
            Some("PRO") => 1,
            Some("FREE") => 2,
            _ => 3,
        };
        unhealthy(a)
            .cmp(&unhealthy(b))
            .then_with(|| tier_rank(a).cmp(&tier_rank(b)))
            .then_with(|| {
                b.avg_quota_percent
                    .unwrap_or(0)
                    .cmp(&a.avg_quota_percent.unwrap_or(0))
            })
            .then_with(|| a.email.cmp(&b.email))
    });

    Ok(out)
}

fn read_pool_candidate_tokens(account_id: &str) -> Result<Vec<String>, String> {
    validate_account_id(account_id)?;
    let root = tools_pool_dir()?;
    let idx_bytes =
        fs::read(root.join("accounts.json")).map_err(|e| format!("读取账号池索引失败：{e}"))?;
    let idx: serde_json::Value =
        serde_json::from_slice(&idx_bytes).map_err(|e| format!("解析账号池索引失败：{e}"))?;
    let exists = idx
        .get("accounts")
        .and_then(|v| v.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|e| e.get("id").and_then(|v| v.as_str()) == Some(account_id))
        });
    if !exists {
        return Err("未在账号池中找到该账号".into());
    }

    let acc_path = root.join("accounts").join(format!("{account_id}.json"));
    let acc: serde_json::Value =
        serde_json::from_slice(&fs::read(&acc_path).map_err(|e| format!("读取账号文件失败：{e}"))?)
            .map_err(|e| format!("解析账号文件失败：{e}"))?;

    let tok = acc
        .get("token")
        .ok_or_else(|| "账号池记录缺少 token 信息".to_string())?;

    let mut candidates = Vec::new();
    let mut push = |val: Option<&str>| {
        if let Some(rt) = val.map(str::trim).filter(|s| s.len() >= 20) {
            if !candidates.iter().any(|c| c == rt) {
                candidates.push(rt.to_string());
            }
        }
    };

    // Prefer legacy/enterprise channel if present alongside unified, then primary, then any other channel.
    if let Some(ch) = tok.get("channel_tokens").and_then(|v| v.as_object()) {
        push(
            ch.get("antigravity_enterprise")
                .and_then(|v| v.get("refresh_token"))
                .and_then(|v| v.as_str()),
        );
        push(
            ch.get("antigravity_unified")
                .and_then(|v| v.get("refresh_token"))
                .and_then(|v| v.as_str()),
        );
    }
    push(tok.get("refresh_token").and_then(|v| v.as_str()));
    if let Some(ch) = tok.get("channel_tokens").and_then(|v| v.as_object()) {
        for entry in ch.values() {
            push(entry.get("refresh_token").and_then(|v| v.as_str()));
        }
    }

    if candidates.is_empty() {
        return Err("该账号在账号池中缺少可用的 refresh_token".into());
    }
    Ok(candidates)
}

async fn exchange_pool_account(account_id: &str) -> Result<ExchangedGrant, String> {
    let candidates = read_pool_candidate_tokens(account_id)?;
    let mut last_err = String::new();
    for rt in candidates {
        match exchange_refresh_token(&rt).await {
            Ok(grant) => return Ok(grant),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub async fn assign_pool_account(
    name: &str,
    account_id: &str,
    launch_after: bool,
) -> Result<ImportTokenResult, String> {
    let profile = Profile::load(name)?;
    let grant = exchange_pool_account(account_id).await?;
    apply_grant_to_profile(&profile, &grant, launch_after).await
}

pub async fn spawn_from_pool_account(
    account_id: &str,
    label: Option<&str>,
    color: Option<&str>,
) -> Result<ImportTokenResult, String> {
    // Validate and exchange with Google FIRST so failed/revoked accounts never create orphan clones.
    let grant = exchange_pool_account(account_id).await?;
    let email_prefix = grant.email.split('@').next().unwrap_or("clone");
    let chosen_label = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(email_prefix);
    let created = create(None, Some(chosen_label), color)?;
    let profile = Profile::load(&created.name)?;
    apply_grant_to_profile(&profile, &grant, true).await
}
