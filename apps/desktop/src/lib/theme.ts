export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'iwork-theme';

/** 读取持久化主题；未设置时跟随系统偏好 */
export function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // localStorage 不可用时回退到系统偏好
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// 原生窗口（标题栏）主题跟随应用主题，否则浅色模式下标题栏仍是系统深色
function applyWindowTheme(theme: Theme): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(theme))
    .catch(() => undefined);
}

/** 应用主题到文档并持久化 */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  applyWindowTheme(theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // 持久化失败不影响当前窗口生效
  }
}

/** 窗口加载时初始化主题，并监听其他窗口的切换（storage 事件）保持同步 */
export function initTheme(): void {
  const theme = readTheme();
  document.documentElement.dataset.theme = theme;
  applyWindowTheme(theme);
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) {
      const next = readTheme();
      document.documentElement.dataset.theme = next;
      applyWindowTheme(next);
    }
  });
}
