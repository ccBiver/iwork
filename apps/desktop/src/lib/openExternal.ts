// 在系统默认浏览器打开外链：Tauri 环境走自定义 open_url 命令，否则退回 window.open
export async function openExternal(url: string): Promise<void> {
  if ('__TAURI_INTERNALS__' in window) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_url', { url });
      return;
    } catch {
      // 命令不可用时退回
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
