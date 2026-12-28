import React from "react";
import ReactDOM from "react-dom/client";
import Profiles from './pages/Profiles';
import './i18n'; // Import i18n config
import "./App.css";

import { isTauri } from "./utils/env";
// 启动时显式调用 Rust 命令显示主窗口（仅在主窗口上下文触发，悬浮窗不调用）
// 配合 visible:false 使用，解决启动黑屏问题
const profilesOnly = isTauri() && new URLSearchParams(location.search).get('profiles') === '1';
if (isTauri() && !profilesOnly) {
  const isMini =
    (typeof window !== 'undefined' && window.location.search.includes('mini')) ||
    (typeof window !== 'undefined' &&
      (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'mini');
  if (!isMini) {
    import("@tauri-apps/api/core").then(({ invoke }) => {
      invoke("show_main_window").catch(console.error);
    });
  }
}

const root = ReactDOM.createRoot(document.getElementById("root")!);
if (profilesOnly) {
  root.render(<Profiles />);
} else {
  void import('./App').then(({ default: App }) => {
    root.render(<React.StrictMode><App /></React.StrictMode>);
  });
}
