#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use tauri::{Emitter, Manager, PhysicalPosition};

const PET_MARGIN: i32 = 24;
// 刘海展开状态（供鼠标轮询计算可见区域）
static NOTCH_EXPANDED: AtomicBool = AtomicBool::new(false);
const PET_W: f64 = 340.0;
const PET_COLLAPSED_H: f64 = 250.0;
const PET_EXPANDED_H: f64 = 440.0;
// 与前端 NotchPage 的 BAR/PANEL 尺寸保持一致
const NOTCH_BAR_W: f64 = 420.0;
const NOTCH_BAR_H: f64 = 32.0;
const NOTCH_PANEL_W: f64 = 660.0;
const NOTCH_PANEL_H: f64 = 568.0;

// 调整刘海窗尺寸并保持水平居中（窗口本身透明，视觉过渡由前端 CSS 完成）
fn place_notch(app: &tauri::AppHandle, w: f64, h: f64) {
    let Some(win) = app.get_webview_window("notch") else { return };
    let _ = win.set_size(tauri::LogicalSize::new(w, h));
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let phys_w = (w * monitor.scale_factor()) as i32;
        let x = monitor.position().x + (monitor.size().width as i32 - phys_w) / 2;
        let _ = win.set_position(PhysicalPosition::new(x, monitor.position().y));
    }
}

// 窗口常驻展开尺寸、从不 resize（resize 是闪烁根源）。
// 收起态：鼠标穿透，点击落到下层应用；展开态：恢复交互。
#[tauri::command]
fn notch_expand(app: tauri::AppHandle) {
    NOTCH_EXPANDED.store(true, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("notch") {
        let _ = win.set_ignore_cursor_events(false);
    }
}

#[tauri::command]
fn notch_collapse(app: tauri::AppHandle) {
    NOTCH_EXPANDED.store(false, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("notch") {
        let _ = win.set_ignore_cursor_events(true);
    }
}

// 从刘海点击会话：显示并聚焦主窗，再通知它打开对应会话
#[tauri::command]
fn open_session(app: tauri::AppHandle, session_id: String) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = win.emit("open-session", session_id);
    }
}

// 用系统默认浏览器打开外链
#[tauri::command]
fn open_url(url: String) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("cmd").args(["/C", "start", "", &url]).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(&url).spawn();
}

// 桌宠状态卡开合：顶边固定（桌宠原地不动），卡片向下展开；
// 仅当下方空间不足（贴近 Dock）时才向上让位
#[tauri::command]
fn pet_card(app: tauri::AppHandle, open: bool) {
    let Some(win) = app.get_webview_window("pet") else { return };
    let (Ok(pos), Ok(scale)) = (win.outer_position(), win.scale_factor()) else { return };
    let target_h = if open { PET_EXPANDED_H } else { PET_COLLAPSED_H };
    let target_phys_h = (target_h * scale) as i32;
    let mut new_y = pos.y;
    if open {
        if let Ok(Some(monitor)) = win.primary_monitor() {
            let area = monitor.work_area();
            let bottom_limit = area.position.y + area.size.height as i32 - PET_MARGIN;
            if new_y + target_phys_h > bottom_limit {
                new_y = bottom_limit - target_phys_h;
            }
        }
    }
    let _ = win.set_size(tauri::LogicalSize::new(PET_W, target_h));
    let _ = win.set_position(PhysicalPosition::new(pos.x, new_y));
}

// 全局鼠标轮询：指针进出刘海可见区域时向前端广播。
// 防闪烁三件套：按展开状态算可见区域（而非窗口矩形）、滞回边距、连续两次采样一致才切换。
#[cfg(target_os = "macos")]
fn spawn_notch_hover_watcher(app: &tauri::AppHandle) {
    use std::sync::Arc;

    let last_inside = Arc::new(AtomicBool::new(false));
    let pending = Arc::new(AtomicU8::new(0));
    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(100));
        let h = handle.clone();
        let last = last_inside.clone();
        let pending = pending.clone();
        let _ = handle.run_on_main_thread(move || {
            let Some(win) = h.get_webview_window("notch") else { return };
            let (Ok(pos), Ok(size), Ok(Some(monitor))) =
                (win.outer_position(), win.outer_size(), win.primary_monitor())
            else {
                return;
            };
            let scale = monitor.scale_factor();
            let mouse = unsafe { objc2_app_kit::NSEvent::mouseLocation() };
            let screen_h = monitor.size().height as f64 / scale;
            let my = screen_h - mouse.y;
            let wx = pos.x as f64 / scale;
            let wy = pos.y as f64 / scale;
            let ww = size.width as f64 / scale;

            // 可见黑条区域：以窗口为容器、按状态尺寸水平居中（收起动画期窗口仍大，不能用窗口矩形）
            let (vw, vh) = if NOTCH_EXPANDED.load(Ordering::Relaxed) {
                (NOTCH_PANEL_W, NOTCH_PANEL_H)
            } else {
                (NOTCH_BAR_W, NOTCH_BAR_H)
            };
            let vx = wx + (ww - vw) / 2.0;

            let was = last.load(Ordering::Relaxed);
            // 滞回：已在内时往外扩 14pt 才算离开，避免边缘抖动
            let m = if was { 14.0 } else { 0.0 };
            let inside = mouse.x >= vx - m && mouse.x <= vx + vw + m && my >= wy && my <= wy + vh + m;

            // 展开且在内：持续广播光标的窗口内坐标，前端据此高亮行（macOS 非 key 窗口收不到 mousemove）
            if inside && NOTCH_EXPANDED.load(Ordering::Relaxed) {
                let _ = h.emit("notch-cursor", (mouse.x - wx, my - wy));
            }

            if inside == was {
                pending.store(0, Ordering::Relaxed);
                return;
            }
            if pending.fetch_add(1, Ordering::Relaxed) >= 1 {
                pending.store(0, Ordering::Relaxed);
                last.store(inside, Ordering::Relaxed);
                let _ = h.emit("notch-hover", inside);
            }
        });
    });
}

// GUI 启动时 PATH 不含 nvm/homebrew，按常见位置探测 node
fn find_node() -> String {
    if let Ok(home) = std::env::var("HOME") {
        let nvm = std::path::Path::new(&home).join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm) {
            let mut versions: Vec<_> = entries.flatten().map(|e| e.path()).collect();
            versions.sort();
            for dir in versions.iter().rev() {
                let node = dir.join("bin/node");
                if node.exists() {
                    return node.to_string_lossy().into_owned();
                }
            }
        }
    }
    for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
        if std::path::Path::new(candidate).exists() {
            return candidate.to_string();
        }
    }
    "node".to_string()
}

// 生产：后台线程看护 sidecar daemon——崩溃自动重启(指数退避),stderr 落到
// 数据目录 daemon.log 便于排障。宿主退出时本线程随进程消失;daemon 端靠
// IWORK_PARENT_PID 看护自我了断,不留孤儿占端口。
fn spawn_supervised_sidecar(port: u16, data_dir: Option<std::path::PathBuf>) {
    let Ok(exe) = std::env::current_exe() else { return };
    let Some(dir) = exe.parent().map(|p| p.to_path_buf()) else { return };
    let sidecar = dir.join("iwork-daemon");
    if !sidecar.exists() {
        return;
    }
    let log_path = data_dir.as_ref().map(|d| d.join("daemon.log"));
    std::thread::spawn(move || {
        let Ok(addr) = format!("127.0.0.1:{port}").parse::<std::net::SocketAddr>() else { return };
        // 启动时清空一次旧日志,避免无限增长
        if let Some(p) = &log_path {
            let _ = std::fs::File::create(p);
        }
        let mut backoff = std::time::Duration::from_millis(500);
        loop {
            // 端口已在监听(外部启动或残留实例)：本线程不重复拉起,定期回探
            if std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(400)).is_ok() {
                std::thread::sleep(std::time::Duration::from_secs(2));
                continue;
            }
            let mut cmd = std::process::Command::new(&sidecar);
            cmd.env("IWORK_PORT", port.to_string())
                .env("IWORK_PARENT_PID", std::process::id().to_string());
            if let Some(d) = &data_dir {
                cmd.env("IWORK_DATA_DIR", d);
            }
            // stdout/stderr 落日志(可得时),否则丢弃
            match log_path
                .as_ref()
                .and_then(|p| std::fs::OpenOptions::new().create(true).append(true).open(p).ok())
            {
                Some(file) => {
                    let err = file.try_clone().ok();
                    cmd.stdout(std::process::Stdio::from(file));
                    if let Some(e) = err {
                        cmd.stderr(std::process::Stdio::from(e));
                    }
                }
                None => {
                    cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
                }
            }
            let started = std::time::Instant::now();
            if let Ok(mut child) = cmd.spawn() {
                let _ = child.wait(); // 阻塞直到 daemon 退出
            }
            // 跑够 10s 说明是正常服务后才崩,退避重置;短时间反复崩则指数退避到 10s 封顶
            if started.elapsed() >= std::time::Duration::from_secs(10) {
                backoff = std::time::Duration::from_millis(500);
            }
            std::thread::sleep(backoff);
            backoff = (backoff * 2).min(std::time::Duration::from_secs(10));
        }
    });
}

// 开发：4517 未监听时用仓库 tsx 拉起 core(路径基于编译目录推导)。一次性,不看护——
// 开发者多半另开 `tsx watch`,由终端管理生命周期。
fn ensure_daemon_dev(port: u16, data_dir: Option<std::path::PathBuf>) {
    let addr: std::net::SocketAddr = format!("127.0.0.1:{port}").parse().expect("addr");
    if std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(400)).is_ok() {
        return;
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let root = root.canonicalize().unwrap_or(root);
    let tsx = root.join("node_modules/tsx/dist/cli.mjs");
    let entry = root.join("packages/core/src/index.ts");
    if !tsx.exists() || !entry.exists() {
        return;
    }
    let mut cmd = std::process::Command::new(find_node());
    cmd.arg(tsx)
        .arg(entry)
        .current_dir(&root)
        .env("IWORK_PORT", port.to_string())
        .env("IWORK_PARENT_PID", std::process::id().to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // 生产构建：数据写到用户目录(每用户独立、可写);dev 传 None 则沿用仓库 data/
    if let Some(dir) = data_dir {
        cmd.env("IWORK_DATA_DIR", dir);
    }
    let _ = cmd.spawn();
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![notch_expand, notch_collapse, pet_card, open_session, open_url])
        .setup(|app| {
            // dev(4517,仓库 tsx,data/)与生产(4518,sidecar,用户目录)隔离
            let (port, data_dir, use_sidecar) = if cfg!(debug_assertions) {
                (4517u16, None, false)
            } else {
                (4518u16, app.path().app_data_dir().ok(), true)
            };
            if use_sidecar {
                spawn_supervised_sidecar(port, data_dir);
            } else {
                ensure_daemon_dev(port, data_dir);
            }
            // 桌宠窗默认停靠屏幕右下角，下方预留状态卡展开空间（卡片向下长，桌宠不动）
            if let Some(pet) = app.get_webview_window("pet") {
                if let (Ok(Some(monitor)), Ok(win)) = (pet.primary_monitor(), pet.outer_size()) {
                    let area = monitor.work_area();
                    let scale = monitor.scale_factor();
                    let x = area.position.x + area.size.width as i32 - win.width as i32 - PET_MARGIN;
                    let y = area.position.y + area.size.height as i32
                        - (PET_EXPANDED_H * scale) as i32
                        - PET_MARGIN;
                    let _ = pet.set_position(PhysicalPosition::new(x, y));
                }
            }

            // 刘海常驻条：窗口固定为展开尺寸（视觉变化全靠 CSS），初始鼠标穿透
            place_notch(app.handle(), NOTCH_PANEL_W, NOTCH_PANEL_H);
            #[cfg(target_os = "macos")]
            {
                if let Some(notch) = app.get_webview_window("notch") {
                    let _ = notch.set_ignore_cursor_events(true);
                    if let Ok(ptr) = notch.ns_window() {
                        let ns_window = ptr as *mut objc2_app_kit::NSWindow;
                        // NSStatusWindowLevel(25) 之上，盖住刘海所在的菜单栏区域
                        unsafe { (*ns_window).setLevel(26) };
                    }
                }
                spawn_notch_hover_watcher(app.handle());
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("iwork 启动失败");
}
