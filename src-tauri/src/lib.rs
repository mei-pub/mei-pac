pub mod commands;
#[cfg(feature = "core-mihomo")]
pub mod core_mihomo;
pub mod discovery;
pub mod logs;
pub mod model;
pub mod pac;
pub mod state;
pub mod storage;
pub mod sysproxy;

use crate::model::ProxyMode;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Rect, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

#[cfg(feature = "core-mihomo")]
const PRODUCT_NAME: &str = "MeiRoute";
#[cfg(not(feature = "core-mihomo"))]
const PRODUCT_NAME: &str = "Mei PAC";

const TRAY_ID: &str = "mei-pac-tray";
const TRAY_POPOVER_LABEL: &str = "tray-popover";
const MENU_MODE_SMART: &str = "mode_smart";
const MENU_MODE_GLOBAL: &str = "mode_global";
const MENU_MODE_DIRECT: &str = "mode_direct";
const MENU_AUTOSTART: &str = "autostart";
const MENU_SHOW_WINDOW: &str = "show_window";
const MENU_SAFE_QUIT: &str = "safe_quit";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppCapabilities {
    pub has_embedded_core: bool,
    pub app_version: String,
    pub edition: String,
}

pub fn build_app_capabilities() -> AppCapabilities {
    let has_embedded_core = cfg!(feature = "core-mihomo");
    let edition = if has_embedded_core {
        "meiroute"
    } else {
        "mei-pac"
    };

    AppCapabilities {
        has_embedded_core,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        edition: edition.to_string(),
    }
}

#[tauri::command]
fn get_app_capabilities() -> AppCapabilities {
    build_app_capabilities()
}

#[cfg(target_os = "macos")]
pub fn set_macos_dock_visible(app: &AppHandle, visible: bool) {
    let policy = if visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    let _ = app.set_activation_policy(policy);
}

#[cfg(not(target_os = "macos"))]
pub fn set_macos_dock_visible(_app: &AppHandle, _visible: bool) {}

fn show_main_window(app: &AppHandle) {
    if let Some(popover) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        let _ = popover.hide();
    }
    set_macos_dock_visible(app, true);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn position_and_show_popover(
    window: &WebviewWindow,
    tray_rect: Rect,
    logical_w: f64,
    logical_h: f64,
) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let phys_w = logical_w * scale;
    let phys_h = logical_h * scale;
    let gap = 6.0 * scale;
    let margin = 8.0 * scale;

    let tray_pos = tray_rect.position.to_physical::<f64>(scale);
    let tray_size = tray_rect.size.to_physical::<f64>(scale);
    let tray_center_x = tray_pos.x + tray_size.width / 2.0;

    let mut x = tray_center_x - phys_w / 2.0;
    #[cfg(target_os = "macos")]
    let mut y = tray_pos.y + tray_size.height + gap;
    #[cfg(not(target_os = "macos"))]
    let mut y = tray_pos.y - phys_h - gap;

    let monitor = window
        .available_monitors()
        .ok()
        .and_then(|monitors| {
            monitors.into_iter().find(|m| {
                let p = m.position();
                let s = m.size();
                let left = p.x as f64;
                let top = p.y as f64;
                let right = left + s.width as f64;
                let bottom = top + s.height as f64;
                tray_center_x >= left
                    && tray_center_x <= right
                    && tray_pos.y >= top
                    && tray_pos.y <= bottom
            })
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());

    if let Some(mon) = monitor {
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let min_x = mon_pos.x as f64 + margin;
        let max_x = (mon_pos.x as f64 + mon_size.width as f64 - phys_w - margin).max(min_x);
        let min_y = mon_pos.y as f64 + margin;
        let max_y = (mon_pos.y as f64 + mon_size.height as f64 - phys_h - margin).max(min_y);
        x = x.clamp(min_x, max_x);
        y = y.clamp(min_y, max_y);
    }

    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    let _ = window.emit("tray-popover-refresh", ());
    let _ = window.show();
    let _ = window.set_focus();
}

fn toggle_tray_popover(app: &AppHandle, tray_rect: Rect) {
    #[cfg(feature = "core-mihomo")]
    let (win_w, win_h): (f64, f64) = (360.0, 560.0);
    #[cfg(not(feature = "core-mihomo"))]
    let (win_w, win_h): (f64, f64) = (324.0, 380.0);

    if let Some(existing) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        if existing.is_visible().unwrap_or(false) {
            let _ = existing.hide();
            return;
        }
        position_and_show_popover(&existing, tray_rect, win_w, win_h);
        return;
    }

    let builder = WebviewWindowBuilder::new(
        app,
        TRAY_POPOVER_LABEL,
        WebviewUrl::App("index.html?view=tray".into()),
    )
    .title(PRODUCT_NAME)
    .decorations(false)
    .resizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .visible(false)
    .inner_size(win_w, win_h)
    .shadow(true);

    if let Ok(window) = builder.build() {
        position_and_show_popover(&window, tray_rect, win_w, win_h);
    }
}

fn setup_tray(app: &AppHandle, app_state: Arc<AppState>) -> tauri::Result<()> {
    let autostart_checked = app_state.persisted_clone().settings.autostart;

    let item_smart = MenuItem::with_id(app, MENU_MODE_SMART, "智能连接", true, None::<&str>)?;
    let item_global = MenuItem::with_id(app, MENU_MODE_GLOBAL, "全局代理", true, None::<&str>)?;
    let item_direct = MenuItem::with_id(app, MENU_MODE_DIRECT, "直连暂停", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let item_autostart = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART,
        "开机自启动",
        true,
        autostart_checked,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let item_show = MenuItem::with_id(app, MENU_SHOW_WINDOW, "打开主窗口", true, None::<&str>)?;
    let item_quit = MenuItem::with_id(app, MENU_SAFE_QUIT, "安全退出", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &item_smart,
            &item_global,
            &item_direct,
            &sep1,
            &item_autostart,
            &sep2,
            &item_show,
            &item_quit,
        ],
    )?;

    let autostart_item_for_cb = item_autostart.clone();
    let state_for_menu = Arc::clone(&app_state);

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(PRODUCT_NAME)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                toggle_tray_popover(tray.app_handle(), rect);
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            MENU_MODE_SMART => {
                let _ = state_for_menu.set_proxy_mode(ProxyMode::Whitelist);
            }
            MENU_MODE_GLOBAL => {
                let _ = state_for_menu.set_proxy_mode(ProxyMode::Global);
            }
            MENU_MODE_DIRECT => {
                let _ = state_for_menu.set_proxy_mode(ProxyMode::Direct);
            }
            MENU_AUTOSTART => {
                let next = !state_for_menu.persisted_clone().settings.autostart;
                if state_for_menu.toggle_autostart(next).is_ok() {
                    let _ = autostart_item_for_cb.set_checked(next);
                }
            }
            MENU_SHOW_WINDOW => {
                show_main_window(app);
            }
            MENU_SAFE_QUIT => {
                state_for_menu.shutdown_cleanup();
                app.exit(0);
            }
            _ => {}
        });

    #[cfg(target_os = "macos")]
    {
        #[cfg(feature = "core-mihomo")]
        const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons-meiroute/tray-meiroute.png");
        #[cfg(not(feature = "core-mihomo"))]
        const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-mei-pac.png");

        if let Ok(tray_icon) = tauri::image::Image::from_bytes(TRAY_ICON_BYTES) {
            builder = builder.icon_templated(tray_icon);
        } else if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
    }

    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _tray = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("./mei-pac-data"));
            let log_dir = app
                .path()
                .app_log_dir()
                .unwrap_or_else(|_| data_dir.join("logs"));

            let app_state = tauri::async_runtime::block_on(AppState::initialize(data_dir, log_dir))
                .map_err(std::io::Error::other)?;

            let silent_start = app_state.persisted_clone().settings.silent_start;
            app_state.spawn_network_change_watcher();
            app.manage(Arc::clone(&app_state));

            setup_tray(app.handle(), Arc::clone(&app_state))?;

            if silent_start {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
                set_macos_dock_visible(app.handle(), false);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == TRAY_POPOVER_LABEL {
                match event {
                    WindowEvent::Focused(false) => {
                        let _ = window.hide();
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    _ => {}
                }
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                set_macos_dock_visible(window.app_handle(), false);
            }
        });

    #[cfg(feature = "core-mihomo")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        get_app_capabilities,
        commands::pac_cmds::get_state,
        commands::pac_cmds::set_proxy_mode,
        commands::pac_cmds::set_sysproxy_enabled,
        commands::pac_cmds::save_app_group,
        commands::pac_cmds::delete_custom_group,
        commands::pac_cmds::toggle_group_enabled,
        commands::pac_cmds::quick_add_rule,
        commands::pac_cmds::save_external_ports,
        commands::pac_cmds::save_settings,
        commands::pac_cmds::preview_pac,
        commands::pac_cmds::get_pac_structured_preview,
        commands::pac_cmds::evaluate_pac_url,
        commands::pac_cmds::export_config_json,
        commands::pac_cmds::import_config_json,
        commands::pac_cmds::import_pac_rules,
        commands::pac_cmds::check_sysproxy_conflict,
        commands::pac_cmds::get_log_dir_path,
        commands::pac_cmds::get_app_logs,
        commands::pac_cmds::clear_app_logs,
        commands::pac_cmds::open_main_window,
        commands::pac_cmds::hide_tray_popover,
        commands::pac_cmds::resize_tray_popover,
        commands::pac_cmds::safe_quit,
        commands::pac_cmds::get_extension_info,
        commands::pac_cmds::open_extension_folder,
        commands::pac_cmds::save_browser_groups,
        commands::discovery_cmds::list_running_apps,
        commands::discovery_cmds::start_discovery,
        commands::discovery_cmds::stop_discovery_and_probe,
        commands::discovery_cmds::get_discovery_status,
        commands::discovery_cmds::get_discovery_telemetry,
        commands::discovery_cmds::apply_discovery_suggestions,
        commands::discovery_cmds::prune_discovery_rules,
        commands::discovery_cmds::open_discovery_radar_window,
        commands::discovery_cmds::close_discovery_radar_window,
        commands::core_cmds::list_subscriptions,
        commands::core_cmds::add_subscription_url,
        commands::core_cmds::import_subscription_yaml,
        commands::core_cmds::refresh_subscription,
        commands::core_cmds::update_subscription_meta,
        commands::core_cmds::refresh_all_subscriptions,
        commands::core_cmds::delete_subscription,
        commands::core_cmds::set_subscription_manual_quota,
        commands::core_cmds::get_unified_nodes,
        commands::core_cmds::save_strategy_channels,
        commands::core_cmds::clone_main_channels_to_browser,
        commands::core_cmds::get_channel_statuses,
        commands::core_cmds::trigger_strategy_evaluation,
        commands::core_cmds::get_mihomo_status,
        commands::core_cmds::start_mihomo,
        commands::core_cmds::stop_mihomo,
        commands::core_cmds::restart_mihomo,
        commands::core_cmds::test_all_nodes_delay,
        commands::core_cmds::test_single_node_delay,
        commands::core_cmds::check_exit_ips,
        commands::core_cmds::get_mihomo_connections,
        commands::core_cmds::close_mihomo_connection,
        commands::core_cmds::close_all_mihomo_connections,
        commands::core_cmds::get_traffic_history,
    ]);

    #[cfg(not(feature = "core-mihomo"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        get_app_capabilities,
        commands::pac_cmds::get_state,
        commands::pac_cmds::set_proxy_mode,
        commands::pac_cmds::set_sysproxy_enabled,
        commands::pac_cmds::save_app_group,
        commands::pac_cmds::delete_custom_group,
        commands::pac_cmds::toggle_group_enabled,
        commands::pac_cmds::quick_add_rule,
        commands::pac_cmds::save_external_ports,
        commands::pac_cmds::save_settings,
        commands::pac_cmds::preview_pac,
        commands::pac_cmds::get_pac_structured_preview,
        commands::pac_cmds::evaluate_pac_url,
        commands::pac_cmds::export_config_json,
        commands::pac_cmds::import_config_json,
        commands::pac_cmds::import_pac_rules,
        commands::pac_cmds::check_sysproxy_conflict,
        commands::pac_cmds::get_log_dir_path,
        commands::pac_cmds::get_app_logs,
        commands::pac_cmds::clear_app_logs,
        commands::pac_cmds::open_main_window,
        commands::pac_cmds::hide_tray_popover,
        commands::pac_cmds::resize_tray_popover,
        commands::pac_cmds::safe_quit,
        commands::pac_cmds::get_extension_info,
        commands::pac_cmds::open_extension_folder,
        commands::pac_cmds::save_browser_groups,
        commands::discovery_cmds::list_running_apps,
        commands::discovery_cmds::start_discovery,
        commands::discovery_cmds::stop_discovery_and_probe,
        commands::discovery_cmds::get_discovery_status,
        commands::discovery_cmds::get_discovery_telemetry,
        commands::discovery_cmds::apply_discovery_suggestions,
        commands::discovery_cmds::prune_discovery_rules,
        commands::discovery_cmds::open_discovery_radar_window,
        commands::discovery_cmds::close_discovery_radar_window,
    ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                state.shutdown_cleanup();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_capabilities_reflect_cargo_feature() {
        let caps = build_app_capabilities();
        assert_eq!(caps.has_embedded_core, cfg!(feature = "core-mihomo"));
        assert!(!caps.app_version.is_empty());
        if cfg!(feature = "core-mihomo") {
            assert_eq!(caps.edition, "meiroute");
        } else {
            assert_eq!(caps.edition, "mei-pac");
        }
    }
}
