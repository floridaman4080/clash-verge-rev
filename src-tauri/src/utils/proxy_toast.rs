use crate::{config::Config, core::handle, process::AsyncHandler};
use clash_verge_logging::{Type, logging, logging_error};
use dark_light::{Mode as SystemTheme, detect as detect_system_theme};
use parking_lot::Mutex;
use serde::Serialize;
use serde_yaml_ng::{Mapping, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tauri::{Manager as _, WebviewWindow, utils::config::Color, webview::PageLoadEvent};
use tauri_plugin_mihomo::models::{Proxy, ProxyType};

const TOAST_LABEL: &str = "proxy-toast";
const TOAST_WIDTH: f64 = 304.0;
const TOAST_HEIGHT: f64 = 84.0;
const TOAST_MARGIN: f64 = 16.0;
const DISPLAY_DURATION_MS: u64 = 2000;
const EXIT_ANIMATION_GRACE_MS: u64 = 260;
const PROXY_QUERY_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_CHAIN_DEPTH: usize = 16;

static TOAST_GENERATION: AtomicU64 = AtomicU64::new(0);
static LATEST_PAYLOAD: Mutex<Option<(u64, String)>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyToastPayload {
    generation: u64,
    enabled: bool,
    title: &'static str,
    node_label: &'static str,
    node: Option<String>,
    theme: &'static str,
    duration_ms: u64,
}

fn is_chinese_language(language: Option<&str>) -> bool {
    language.is_some_and(|lang| lang.to_ascii_lowercase().starts_with("zh"))
}

fn resolve_theme(theme_mode: Option<&str>) -> &'static str {
    match theme_mode {
        Some("dark") => "dark",
        Some("light") => "light",
        _ => match detect_system_theme().ok() {
            Some(SystemTheme::Light) => "light",
            _ => "dark",
        },
    }
}

fn extract_match_rule_target(config: &Mapping) -> Option<&str> {
    let rules = config.get(Value::String("rules".to_owned()))?.as_sequence()?;
    for rule in rules {
        let Some(rule_str) = rule.as_str() else {
            continue;
        };
        let mut parts = rule_str.split(',').map(str::trim);
        if parts.next().is_some_and(|kind| kind.eq_ignore_ascii_case("MATCH"))
            && let Some(target) = parts.next()
            && !target.is_empty()
        {
            return Some(target);
        }
    }
    None
}

fn extract_first_select_group(config: &Mapping) -> Option<&str> {
    let groups = config.get(Value::String("proxy-groups".to_owned()))?.as_sequence()?;
    for group in groups {
        let Some(map) = group.as_mapping() else {
            continue;
        };
        let hidden = map
            .get(Value::String("hidden".to_owned()))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if hidden {
            continue;
        }
        let is_select = map
            .get(Value::String("type".to_owned()))
            .and_then(Value::as_str)
            .is_some_and(|kind| kind.eq_ignore_ascii_case("select"));
        if is_select && let Some(name) = map.get(Value::String("name".to_owned())).and_then(Value::as_str) {
            return Some(name);
        }
    }
    None
}

fn follow_selection_chain(proxies: &HashMap<String, Proxy>, start: &str) -> String {
    let mut visited = HashSet::new();
    let mut current = start;
    for _ in 0..MAX_CHAIN_DEPTH {
        if !visited.insert(current) {
            break;
        }
        let Some(proxy) = proxies.get(current) else {
            return current.to_owned();
        };
        let Some(next) = proxy.now.as_deref().filter(|value| !value.is_empty()) else {
            return current.to_owned();
        };
        current = next;
    }
    current.to_owned()
}

fn resolve_current_node(
    mode: &str,
    runtime_config: Option<&Mapping>,
    proxies: &HashMap<String, Proxy>,
) -> Option<String> {
    if mode.eq_ignore_ascii_case("direct") {
        return Some("DIRECT".to_owned());
    }

    if mode.eq_ignore_ascii_case("global") {
        return Some(follow_selection_chain(proxies, "GLOBAL"));
    }

    let root = runtime_config
        .and_then(extract_match_rule_target)
        .filter(|target| proxies.contains_key(*target) || target.eq_ignore_ascii_case("DIRECT"))
        .or_else(|| {
            runtime_config
                .and_then(extract_first_select_group)
                .filter(|name| proxies.contains_key(*name))
        })
        .or_else(|| {
            proxies.iter().find_map(|(name, proxy)| {
                (name != "GLOBAL" && !proxy.hidden.unwrap_or(false) && matches!(proxy.proxy_type, ProxyType::Selector))
                    .then_some(name.as_str())
            })
        })?;

    Some(follow_selection_chain(proxies, root))
}

async fn fetch_current_node() -> Option<String> {
    let mode = Config::clash()
        .await
        .latest_arc()
        .0
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("rule")
        .to_owned();

    if mode.eq_ignore_ascii_case("direct") {
        return Some("DIRECT".to_owned());
    }

    let runtime = Config::runtime().await.latest_arc();
    let proxies = tokio::time::timeout(PROXY_QUERY_TIMEOUT, crate::feat::selectable_proxies())
        .await
        .ok()
        .and_then(Result::ok)?;

    resolve_current_node(&mode, runtime.config.as_ref(), &proxies.proxies)
}

fn position_bottom_right(window: &WebviewWindow) {
    let monitor = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };

    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let width_px = (TOAST_WIDTH * scale).round() as i32;
    let height_px = (TOAST_HEIGHT * scale).round() as i32;
    let margin_px = (TOAST_MARGIN * scale).round() as i32;
    let x = work.position.x + work.size.width as i32 - width_px - margin_px;
    let y = work.position.y + work.size.height as i32 - height_px - margin_px;

    logging_error!(Type::Window, window.set_position(tauri::PhysicalPosition::new(x, y)));
}

fn schedule_auto_hide(generation: u64) {
    AsyncHandler::spawn(move || async move {
        tokio::time::sleep(Duration::from_millis(DISPLAY_DURATION_MS + EXIT_ANIMATION_GRACE_MS)).await;
        if TOAST_GENERATION.load(Ordering::Acquire) != generation {
            return;
        }
        let app_handle = handle::Handle::app_handle();
        let dispatch_handle = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            if TOAST_GENERATION.load(Ordering::Acquire) != generation {
                return;
            }
            if let Some(window) = dispatch_handle.get_webview_window(TOAST_LABEL) {
                logging_error!(Type::Window, window.hide());
            }
        });
    });
}

fn show_or_create_window(app_handle: &tauri::AppHandle, generation: u64, payload_json: &str) {
    *LATEST_PAYLOAD.lock() = Some((generation, payload_json.to_owned()));

    if let Some(window) = app_handle.get_webview_window(TOAST_LABEL) {
        position_bottom_right(&window);
        let script = format!("window.__showProxyToast?.({payload_json});");
        logging_error!(Type::Window, window.eval(&script));
        logging_error!(Type::Window, window.show());
        schedule_auto_hide(generation);
        return;
    }

    let init_script = format!("window.__PROXY_TOAST_INITIAL__ = {payload_json};");
    let builder =
        tauri::WebviewWindowBuilder::new(app_handle, TOAST_LABEL, tauri::WebviewUrl::App("toast.html".into()))
            .title("")
            .inner_size(TOAST_WIDTH, TOAST_HEIGHT)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focusable(false)
            .visible(false)
            .background_color(Color(0, 0, 0, 0))
            .initialization_script(&init_script)
            .on_page_load(move |window, payload| {
                if payload.event() != PageLoadEvent::Finished {
                    return;
                }
                let latest = LATEST_PAYLOAD.lock().clone();
                let Some((latest_gen, latest_json)) = latest else {
                    return;
                };
                if TOAST_GENERATION.load(Ordering::Acquire) != latest_gen {
                    return;
                }
                position_bottom_right(&window);
                let script = format!("window.__showProxyToast?.({latest_json});");
                logging_error!(Type::Window, window.eval(&script));
                logging_error!(Type::Window, window.show());
                schedule_auto_hide(latest_gen);
            });

    match builder.build() {
        Ok(window) => {
            position_bottom_right(&window);
        }
        Err(err) => {
            logging!(warn, Type::Window, "Failed to create proxy toast window: {err}");
        }
    }
}

pub(crate) async fn show_system_proxy_toast(enabled: bool) {
    if handle::Handle::global().is_exiting() {
        return;
    }

    let generation = TOAST_GENERATION.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    let verge = Config::verge().await.latest_arc();
    let zh = is_chinese_language(verge.language.as_deref());
    let title = match (zh, enabled) {
        (true, true) => "已打开系统代理",
        (true, false) => "已关闭系统代理",
        (false, true) => "System Proxy Enabled",
        (false, false) => "System Proxy Disabled",
    };
    let node_label = if zh { "当前节点" } else { "Current Node" };
    let theme = resolve_theme(verge.theme_mode.as_deref());
    let node = fetch_current_node().await;

    let payload = ProxyToastPayload {
        generation,
        enabled,
        title,
        node_label,
        node,
        theme,
        duration_ms: DISPLAY_DURATION_MS,
    };

    let Ok(payload_json) = serde_json::to_string(&payload) else {
        return;
    };

    let app_handle = handle::Handle::app_handle();
    let dispatch_handle = app_handle.clone();
    let _ = app_handle.run_on_main_thread(move || {
        if TOAST_GENERATION.load(Ordering::Acquire) != generation {
            return;
        }
        show_or_create_window(&dispatch_handle, generation, &payload_json);
    });
}

pub(crate) fn close_toast() {
    TOAST_GENERATION.fetch_add(1, Ordering::AcqRel);
    *LATEST_PAYLOAD.lock() = None;
    let app_handle = handle::Handle::app_handle();
    let dispatch_handle = app_handle.clone();
    let _ = app_handle.run_on_main_thread(move || {
        if let Some(window) = dispatch_handle.get_webview_window(TOAST_LABEL) {
            let _ = window.destroy();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::resolve_current_node;
    use serde_yaml_ng::{Mapping, Value};
    use std::collections::HashMap;
    use tauri_plugin_mihomo::models::{Proxy, ProxyType};

    fn group(name: &str, now: &str) -> (String, Proxy) {
        (
            name.to_owned(),
            Proxy {
                name: name.to_owned(),
                proxy_type: ProxyType::Selector,
                now: Some(now.to_owned()),
                ..Default::default()
            },
        )
    }

    fn node(name: &str) -> (String, Proxy) {
        (
            name.to_owned(),
            Proxy {
                name: name.to_owned(),
                proxy_type: ProxyType::Unknown("Shadowsocks".into()),
                ..Default::default()
            },
        )
    }

    #[test]
    fn resolves_rule_mode_from_match_target_through_nested_groups() {
        let mut config = Mapping::new();
        config.insert(
            Value::String("rules".to_owned()),
            Value::Sequence(vec![
                Value::String("DOMAIN-SUFFIX,cn,DIRECT".to_owned()),
                Value::String("MATCH,Proxy".to_owned()),
            ]),
        );
        let proxies = HashMap::from([
            group("GLOBAL", "DIRECT"),
            group("Proxy", "Auto"),
            group("Auto", "HK-01"),
            node("HK-01"),
        ]);

        assert_eq!(
            resolve_current_node("rule", Some(&config), &proxies).as_deref(),
            Some("HK-01")
        );
    }

    #[test]
    fn resolves_global_and_direct_modes() {
        let proxies = HashMap::from([group("GLOBAL", "JP-02"), node("JP-02")]);

        assert_eq!(resolve_current_node("global", None, &proxies).as_deref(), Some("JP-02"));
        assert_eq!(
            resolve_current_node("direct", None, &proxies).as_deref(),
            Some("DIRECT")
        );
    }

    #[test]
    fn handles_cycles_without_looping_forever() {
        let proxies = HashMap::from([group("A", "B"), group("B", "A")]);

        assert!(resolve_current_node("rule", None, &proxies).is_some());
    }
}
