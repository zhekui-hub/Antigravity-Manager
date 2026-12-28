<!--
Author: zhekui
Purpose: English repository README for zhekui-hub/Antigravity-Manager (Antigravity Multi-Instance Studio).
Content: Project overview, comparison with upstream, features, isolation architecture, macOS build guide, security boundaries, and license attribution.
-->

# Antigravity Multi-Instance Studio

> Native macOS multi-instance launcher for Antigravity: isolated parallel windows, refresh-token quick login, read-only account pool dispatch, and live quota reset countdowns.

<div align="center">
  <img src="public/icon.png" width="96" height="96" alt="Antigravity Multi-Instance Studio Logo">
  <h3>Antigravity Multi-Instance Studio</h3>
  <p>Run multiple isolated Antigravity desktop accounts simultaneously on one macOS user — no admin rights, no virtual machines, and zero mutation of your host setup.</p>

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
    <a href="#why-this-project">Differences</a> •
    <a href="#key-features">Features</a> •
    <a href="#isolation-architecture">Architecture</a> •
    <a href="#build--launch-macos">Build & Launch</a> •
    <a href="#security--privacy-guarantees">Security</a> •
    <a href="#acknowledgments--license">License</a>
  </p>

  <p>
    <a href="./README.md">简体中文</a> |
    <strong>English</strong>
  </p>
</div>

---

## Why This Project

Antigravity 2.40+ on macOS shares a unified local authentication layer across desktop and CLI sessions, making parallel multi-account workflows impossible out of the box. Traditional switchers overwrite and restart the single active window on every account switch.

Maintained and extended by **[zhekui](https://github.com/zhekui-hub)** from upstream `Antigravity-Manager`, this project transforms the workflow into a dedicated **macOS Multi-Instance Studio (`Antigravity Tools Profiles.app`)**:

| Area | Upstream Antigravity Tools | This Project (Multi-Instance Studio) |
| :--- | :--- | :--- |
| **Multi-Account Execution** | Single-instance account switching | **Native parallel multi-instance windows** under one macOS user |
| **Sign-In Flow** | Browser OAuth / whole-client switching | **In-memory refresh-token quick login** (single / multi-line / JSON array) + **one-click account pool spawn & dispatch** |
| **Antigravity 2.40+ Auth** | Shared system Keychain | Isolated `HOME` + `--user-data-dir` + `SSH_CONNECTION=1` file-backed auth with **automatic Legacy / Unified dual-slot detection** |
| **Quota Visibility** | Gateway & pool management | **Two-pane studio UI** showing live `5H` and `Weekly` quota bars with **live ticking reset countdowns and local reset clock times** |
| **Host Impact** | Mutates active host client & pool | Standalone bundle (`local.antigravity.tools.profiles`), **strictly read-only on `~/.antigravity_tools`**, zero host interference |

---

## Key Features

- **Native macOS Multi-Instance Management**: Dynamically create, rename, color-tag, focus (via AppKit), launch with a chosen project folder, safely stop, and delete custom clones (default `work` / `personal` are protected).
- **Refresh-Token Quick Login (Legacy & Unified Slots)**: Paste raw `1//...` tokens, a JSON object, multiple lines, or a JSON array. Exchanges tokens in memory against official Google OAuth endpoints, writes atomic `0600` credentials to the matching slot, and safely reloads active clone windows only after validation succeeds.
- **Read-Only Account Pool & Live Quota Reset Dock**: Reads `~/.antigravity_tools` strictly read-only without ever sending tokens to the WebView. Displays per-group (`Gemini` / `Claude & GPT`) `5H` and `Weekly` percentages, ticking countdowns, and local reset times, with search, filters (`All`, `PRO`, `Available`, `Idle`), sorting (`Recommended`, `5H Quota`, `Soonest Reset`), and one-click **Spawn** or **Dispatch**.
- **Lightweight Standalone Bundle**: Built via `src-tauri/tauri.profiles.conf.json` to skip background proxy, tray, and auto-switch services while coexisting cleanly with the original app (the full upstream gateway/proxy build remains available without `--config`).

---

## Isolation Architecture

```mermaid
flowchart LR
    subgraph Host["Host Environment (Untouched, Zero Writes)"]
        MainApp["Host Antigravity.app\n~/.gemini + macOS Keychain"]
        Pool["~/.antigravity_tools\nAccount Pool (Read-Only)"]
    end

    subgraph Studio["Antigravity Multi-Instance Studio\n(local.antigravity.tools.profiles)"]
        UI["Two-Pane Studio UI\nClone Cards + Pool Dock + Live Reset Timers"]
        Engine["Rust Profiles Engine\nIn-Memory OAuth · 0600 Atomic Writes · AppKit Focus"]
        UI <--> Engine
    end

    Pool -. Read-Only Metadata / In-Memory Exchange .-> Engine

    subgraph Clones["Isolated Clone Directories (~/.antigravity-tools-profiles/)"]
        W["work\nPrivate HOME · data · 0600 creds · SSH_CONNECTION=1"]
        P["personal\nPrivate HOME · data · 0600 creds · SSH_CONNECTION=1"]
        C["clone-N\nPrivate HOME · data · 0600 creds · SSH_CONNECTION=1"]
    end

    Engine --> W
    Engine --> P
    Engine --> C
```

---

## Build & Launch (macOS)

Prerequisites: macOS, installed `Antigravity.app` (in `/Applications` or `~/Applications`), Node.js 18+, Rust toolchain, and CMake.

```bash
git clone https://github.com/zhekui-hub/Antigravity-Manager.git
cd Antigravity-Manager
npm install

# Build the standalone macOS Multi-Instance Studio app
npx tauri build --debug --bundles app --no-sign --config src-tauri/tauri.profiles.conf.json

# Ad-hoc sign and install to ~/Applications
APP_SRC="src-tauri/target/debug/bundle/macos/Antigravity Tools Profiles.app"
codesign --force --sign - "$APP_SRC"
ditto "$APP_SRC" "$HOME/Applications/Antigravity Tools Profiles.app"

# Launch
open "$HOME/Applications/Antigravity Tools Profiles.app"
```

On first launch on a new machine, `~/.antigravity-tools-profiles` (`0700`) and default `work` / `personal` profiles are initialized automatically when `Antigravity.app` is present.

---

## Security & Privacy Guarantees

- **Zero host mutation**: Never touches `~/.gemini`, system Keychain, `~/.antigravity_tools`, or running host processes.
- **Strict filesystem checks**: Validates owner UID, rejects symlinks, and enforces `0700` directories and `0600` credential files.
- **Zero token leakage to UI**: Pool APIs expose only emails, subscription tiers, and quota reset timestamps — never `refresh_token` or `access_token`.
- **Sanitized repository**: Contains no personal tokens, real emails, or local user paths.

---

## Acknowledgments & License

- Maintained and extended by **[zhekui](https://github.com/zhekui-hub)**, forked from [lbjlaq/Antigravity-Manager](https://github.com/lbjlaq/Antigravity-Manager) (`v5.0.8`).
- Upstream API gateway and server docs remain available under [docs/](docs/).
- Licensed under **[CC-BY-NC-SA-4.0](./LICENSE)** (Attribution-NonCommercial-ShareAlike 4.0 International).
