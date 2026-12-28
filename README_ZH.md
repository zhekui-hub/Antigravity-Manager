# Antigravity 多开空间

> 面向 macOS 的原生 **Antigravity 应用多开工作台**：多账号并行隔离运行、刷新令牌秒登、只读账号池直连与实时配额刷新倒计时。

<div align="center">
  <img src="public/icon.png" width="96" height="96" alt="Antigravity 多开空间 Logo">
  <h3>Antigravity Multi-Instance Studio</h3>
  <p>无需管理员权限、无需虚拟机、不碰宿主机原版配置，在同一台 Mac 上同时运行多个独立登录的 Antigravity 窗口。</p>

  <p>
    <a href="https://github.com/zhekui-hub/Antigravity-Manager">
      <img src="https://img.shields.io/badge/Maintainer-zhekui--hub-111827?style=flat-square&logo=github" alt="Maintainer zhekui-hub">
    </a>
    <img src="https://img.shields.io/badge/Platform-macOS-000000?style=flat-square&logo=apple" alt="macOS">
    <img src="https://img.shields.io/badge/Tauri-v2-f97316?style=flat-square" alt="Tauri v2">
    <img src="https://img.shields.io/badge/Backend-Rust-dc2626?style=flat-square" alt="Rust">
    <img src="https://img.shields.io/badge/Frontend-React-0ea5e9?style=flat-square" alt="React">
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-CC--BY--NC--SA--4.0-64748b?style=flat-square" alt="License CC-BY-NC-SA-4.0">
    </a>
  </p>

  <p>
    <a href="#为什么做这个项目">与原版区别</a> •
    <a href="#核心功能">核心功能</a> •
    <a href="#多开隔离架构">隔离架构</a> •
    <a href="#快速构建与使用">快速构建</a> •
    <a href="#技术原理与目录结构">技术原理</a> •
    <a href="#安全与隐私边界">安全边界</a> •
    <a href="#致谢与开源协议">致谢与协议</a>
  </p>

  <p>
    <strong>简体中文</strong> |
    <a href="./README_EN.md">English</a>
  </p>
</div>

---

## 为什么做这个项目

在 macOS 上使用 Antigravity 2.40+ 时，官方桌面客户端与 CLI 共用统一认证存储，默认同一系统用户下只能登录单个账号；传统“切号工具”每次切换都会重启覆盖当前窗口，难以让多个账号同时处理不同项目或分担 5H 配额。

本项目由 **[zhekui](https://github.com/zhekui-hub)** 基于上游 `Antigravity-Manager` 深度二次开发，定位从单一的“切号/反代工具”演进为 **macOS 原生应用多开工作台（`Antigravity Tools Profiles.app`）**：

| 维度 | 原版 Antigravity Tools | 本项目（Antigravity 多开空间） |
| :--- | :--- | :--- |
| **多账号运行方式** | 单实例切号，覆盖并重启当前客户端 | **同一 macOS 用户原生并行多开**，多个独立窗口同时在线、互不顶号 |
| **账号登录方式** | 走浏览器 OAuth 或账号池整机切号 | **刷新令牌本机秒登**（单条 / 多行 / JSON 数组）+ **账号池一键新开/派发** |
| **Antigravity 2.40+ 隔离** | 写入共享系统 Keychain | 独立 `HOME` + `--user-data-dir` + `SSH_CONNECTION=1` 文件凭据，**自动识别 Legacy / Unified 双槽位** |
| **额度与刷新时间展示** | 侧重网关与账号列表管理 | **多开双栏工作台**：分身卡片、账号池、主实例提示条全链路展示 `5H` 与 `周额` 剩余比例及**实时倒计时 + 本地刷新时刻** |
| **对宿主机与原版的影响** | 会改动主实例状态与账号池 | 独立应用标识 `local.antigravity.tools.profiles`，**绝不触碰宿主机原版应用，对 `~/.antigravity_tools` 严格只读** |

---

## 核心功能

### 1. macOS 原生应用多开工作台
- **独立应用分身管理**：支持动态新建、自定义名称与图标主题色、一键启动/置前（基于 macOS AppKit `NSWorkspace` / `NSRunningApplication`）、带指定项目目录启动、单分身安全停止与删除自定义分身（默认 `work` / `personal` 受保护不可误删）。
- **状态一目了然**：每个分身卡片展示独立应用角标、运行状态呼吸灯、PID、已绑定账号及套餐档位，并在顶部状态栏只读呈现宿主机主实例账号与 5H 剩余额度。

### 2. 刷新令牌快捷登录（自动适配 2.40+ 双槽位）
- **多种粘贴格式**：支持单条 `1//...` 刷新令牌、单条账号 JSON 对象、多行令牌以及账号 JSON 数组批量导入，批量导入时可逐条指定已有分身或自动新建分身。
- **双槽位自动探测**：令牌仅在本机内存中向 Google 官方 OAuth 端点兑换，自动识别 **Legacy** 与 **Unified** 客户端，原子写入对应槽位的 `0600` 凭据文件与 `antigravity-unified-session` 标记。
- **安全重载**：先完成令牌兑换校验再处理目标进程；若目标分身正在运行则自动安全重启使新账号生效，无效令牌绝不会关闭当前窗口。

### 3. 只读账号池直连与实时配额刷新倒计时
- **不浪费已有账号池**：以**严格只读**方式直连本地 `~/.antigravity_tools` 账号池，前端不接收任何 `refresh_token` 或 `access_token`。
- **实时倒计时 + 本地刷新时刻**：为每个账号解析 `Gemini` 与 `Claude & GPT` 分组的 **`5H` 滑动窗口**和**`周额` 窗口**，直接显示剩余百分比、每 30 秒自动刷新的倒计时和本地刷新时间（如 `2h 44m (20:27)`、`明 11:42`）。
- **高频调度操作**：支持关键词搜索、`全部` / `PRO` / `有余量` / `空闲` 筛选、`推荐排序` / `5H 余量高优先` / `最快刷新优先` 排序，一键 **「新开」**（先校验令牌再新建独立分身并登录）或 **「派发」** 到任意已有分身。

### 4. 独立轻量打包，同时兼容原版完整构建
- 通过 `src-tauri/tauri.profiles.conf.json` 打包出的 **`Antigravity Tools Profiles.app`** 启动时直接进入多开工作台，跳过原版反代服务、托盘、定时刷新与自动切号，可与原版 `Antigravity Tools.app` 并存运行。
- 若不指定 `--config`，仍保留原版全部桌面端与 API 网关功能，并在 macOS 导航栏新增「并行窗口」入口。

---

## 多开隔离架构

```mermaid
flowchart LR
    subgraph Host["宿主机环境（保持原样，零写入）"]
        MainApp["原版 Antigravity.app\n~/.gemini + 系统钥匙串"]
        Pool["~/.antigravity_tools\n本地账号池（仅只读读取）"]
    end

    subgraph Studio["Antigravity 多开空间\n(local.antigravity.tools.profiles)"]
        UI["双栏工作台 UI\n分身卡片 + 账号池调度 + 实时倒计时"]
        Engine["Rust Profiles 引擎\n内存 OAuth 兑换 · 0600 原子写入 · AppKit 置前"]
        UI <--> Engine
    end

    Pool -. 只读元数据 / 内存换票 .-> Engine

    subgraph Clones["隔离分身空间 (~/.antigravity-tools-profiles/)"]
        W["work\n独立 HOME · data · 0600 凭据 · SSH_CONNECTION=1"]
        P["personal\n独立 HOME · data · 0600 凭据 · SSH_CONNECTION=1"]
        C["clone-N（动态新建）\n独立 HOME · data · 0600 凭据 · SSH_CONNECTION=1"]
    end

    Engine --> W
    Engine --> P
    Engine --> C
```

---

## 快速构建与使用

### 环境要求
- macOS（Apple Silicon / Intel）
- 已安装 `Antigravity.app`（位于 `/Applications` 或 `~/Applications`）
- Node.js 18+、Rust 工具链（`cargo` / `rustc`）、CMake

### 源码构建独立多开应用（推荐）

```bash
# 1. 克隆本仓库
git clone https://github.com/zhekui-hub/Antigravity-Manager.git
cd Antigravity-Manager

# 2. 安装前端依赖
npm install

# 3. 构建独立的 macOS 多开工作台应用包
npx tauri build --debug --bundles app --no-sign --config src-tauri/tauri.profiles.conf.json

# 4. 本地签名并安装到 ~/Applications（不会覆盖原版 Antigravity Tools.app）
APP_SRC="src-tauri/target/debug/bundle/macos/Antigravity Tools Profiles.app"
codesign --force --sign - "$APP_SRC"
ditto "$APP_SRC" "$HOME/Applications/Antigravity Tools Profiles.app"

# 5. 启动应用
open "$HOME/Applications/Antigravity Tools Profiles.app"
```

> 首次在新 Mac 上启动时，应用会自动创建 `~/.antigravity-tools-profiles` 目录（权限 `0700`），并在检测到已安装 `Antigravity.app` 时自动初始化 `work` 与 `personal` 两个默认分身。

### 日常使用方式

1. **从账号池一键多开**：在右侧「账号池」按 `5H 余量高优先` 或 `最快刷新优先` 找到满额账号，点击 **「新开」** 自动生成独立分身并登录，或点 **「派发」** 绑定到 `work` / `personal`。
2. **用刷新令牌秒登**：点击顶部 **「令牌导入」** 或分身卡片上的 **「令牌秒登」**，粘贴单条 `1//...` 或账号 JSON 数组，即可自动完成兑换与窗口重载。
3. **多窗口并行切换**：点击卡片上的 **「启动分身」** / **「切换至前台」**，或点击文件夹图标指定项目目录启动，不同分身窗口同时运行互不干扰。

---

## 技术原理与目录结构

### 分身隔离目录布局

```text
~/.antigravity-tools-profiles/          # 0700，仅当前用户可读写
├── work/
│   ├── profile.json                    # 分身元数据（名称、主题色、隔离策略）
│   ├── data/                           # 传给 --user-data-dir 的独立 Chromium 数据目录
│   ├── logs/
│   └── home/                           # 传给子进程的独立 HOME 目录
│       └── .gemini/
│           ├── antigravity-unified-session          # 仅 Unified 槽位存在
│           ├── antigravity/
│           │   ├── antigravity-oauth-token          # Legacy 槽位凭据 (0600)
│           │   └── antigravity-oauth-token-unified  # Unified 槽位凭据 (0600)
│           ├── jetski-standalone-oauth-token        # Standalone 回退凭据 (0600)
│           ├── oauth_creds.json                     # 0600
│           └── google_accounts.json                 # 0600
└── personal/
    └── ...
```

### 核心模块速览

- [src-tauri/src/modules/profiles.rs](src-tauri/src/modules/profiles.rs)：分身生命周期管理、AppKit 窗口激活、内存双槽位 OAuth 刷新兑换、只读账号池与 `quota_groups` 解析。
- [src-tauri/src/commands/profiles.rs](src-tauri/src/commands/profiles.rs)：暴露给前端的 10 个 Tauri 多开与账号池命令。
- [src-tauri/src/modules/oauth.rs](src-tauri/src/modules/oauth.rs)：提供 `profile_oauth_endpoints()` 复用内置官方 OAuth 客户端配置。
- [src-tauri/tauri.profiles.conf.json](src-tauri/tauri.profiles.conf.json)：独立多开应用包配置（`local.antigravity.tools.profiles`、`1180×740` 窗口、`index.html?profiles=1`）。
- [src/pages/Profiles.tsx](src/pages/Profiles.tsx)：双栏多开工作台、实时配额倒计时组件与原生 `<dialog>` 弹窗。

### 网络代理说明

本机 OAuth 令牌兑换会自动遵循环境变量中的 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`；若启动环境中未设置代理变量，会自动以只读方式尝试读取 `~/.antigravity_tools/gui_config.json` 中的 `proxy.upstream_proxy` 配置。

---

## 安全与隐私边界

- **绝不触碰宿主机配置**：不修改 `~/.gemini`、系统 Keychain、`~/.antigravity_tools` 及正在运行的原版进程。
- **拒绝软链接与越权路径**：所有分身目录与凭据文件在读写前都会校验属主 UID、非软链类型与 `0700` / `0600` 权限位。
- **前端零凭据暴露**：账号池元数据接口仅下发邮箱、套餐档位与配额刷新时间，从不向 WebView 返回任何 `refresh_token` / `access_token`。
- **零个人信息入库**：本仓库不包含任何个人刷新令牌、真实邮箱或本机路径。

---

## 致谢与开源协议

- 本项目由 **[zhekui](https://github.com/zhekui-hub)** 维护与二次开发，基于开源项目 [lbjlaq/Antigravity-Manager](https://github.com/lbjlaq/Antigravity-Manager)（`v5.0.8`）构建。
- 原版 Antigravity Tools 的 API 网关、代理池与服务端部署能力仍保留在代码库中，相关历史文档可参考 [docs/](docs/)。
- 本项目沿用上游 **[CC-BY-NC-SA-4.0](./LICENSE)** 开源协议（署名 - 非商业性使用 - 相同方式共享 4.0 国际）。
