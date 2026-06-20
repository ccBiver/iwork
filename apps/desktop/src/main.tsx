import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { NotchPage } from './pages/NotchPage.tsx';
import { PetPage } from './pages/PetPage.tsx';
import { TrayPage } from './pages/TrayPage.tsx';
import { initTheme } from './lib/theme.ts';
import { preloadAvatars } from './office/imageProc.ts';
import './styles.css';

const params = new URLSearchParams(location.search);

// 桌宠/刘海是覆盖在桌面上的深色玻璃 HUD，恒定深色，不跟随应用主题
if (params.has('pet') || params.has('notch')) {
  document.documentElement.dataset.theme = 'dark';
} else {
  initTheme();
}

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 容器');
const page = params.has('pet') ? (
  <PetPage />
) : params.has('tray') ? (
  <TrayPage />
) : params.has('notch') ? (
  <NotchPage />
) : (
  <App />
);

// 每个窗口（主/桌宠/刘海/托盘）各自的模块缓存：启动即预热全部 agent 形象，
// 切换/打开任意 agent 时直接显示真实形象，不先闪默认小人
preloadAvatars();

createRoot(container).render(<React.StrictMode>{page}</React.StrictMode>);
