use crate::{config::Config, core::handle, process::AsyncHandler};
use clash_verge_logging::{Type, logging, logging_error};
use parking_lot::Mutex;
use serde::Serialize;
use serde_yaml_ng::{Mapping, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::Duration,
};
use tauri::{Manager as _, WebviewWindow, utils::config::Color, webview::PageLoadEvent};
use tauri_plugin_mihomo::models::{Proxy, ProxyType};

pub(crate) const TOAST_LABEL: &str = "proxy-toast";
const TOAST_WIDTH: f64 = 368.0;
const TOAST_HEIGHT: f64 = 142.0;
const TOAST_MARGIN_X: f64 = 2.0;
const TOAST_MARGIN_Y: f64 = 0.0;
const DISPLAY_DURATION_MS: u64 = 2200;
const FALLBACK_HIDE_MS: u64 = 15_000;
const PREWARM_DELAY: Duration = Duration::from_millis(1200);
const PROXY_QUERY_TIMEOUT: Duration = Duration::from_millis(1200);
const MAX_CHAIN_DEPTH: usize = 16;

static TOAST_GENERATION: AtomicU64 = AtomicU64::new(0);
static WINDOW_READY: AtomicBool = AtomicBool::new(false);
static WINDOW_CREATING: AtomicBool = AtomicBool::new(false);
static LATEST_PAYLOAD: Mutex<Option<ProxyToastPayload>> = Mutex::new(None);
static LAST_KNOWN_NODE: Mutex<Option<String>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyToastPayload {
    generation: u64,
    enabled: bool,
    status: &'static str,
    node: Option<String>,
    duration_ms: u64,
}

fn is_chinese_language(language: Option<&str>) -> bool {
    language.is_some_and(|lang| lang.to_ascii_lowercase().starts_with("zh"))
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

fn resolve_node_from_selected(
    mode: &str,
    runtime_config: Option<&Mapping>,
    selected: &[(String, String)],
) -> Option<String> {
    if mode.eq_ignore_ascii_case("direct") {
        return Some("DIRECT".to_owned());
    }
    if selected.is_empty() {
        return None;
    }

    let map: HashMap<&str, &str> = selected
        .iter()
        .map(|(name, now)| (name.as_str(), now.as_str()))
        .collect();

    let follow = |start: &str| -> String {
        let mut visited = HashSet::new();
        let mut current = start;
        for _ in 0..MAX_CHAIN_DEPTH {
            if !visited.insert(current) {
                break;
            }
            let Some(&next) = map.get(current) else {
                break;
            };
            if next.is_empty() {
                break;
            }
            current = next;
        }
        current.to_owned()
    };

    if mode.eq_ignore_ascii_case("global") {
        return map.get("GLOBAL").map(|now| follow(now));
    }

    let root = runtime_config
        .and_then(extract_match_rule_target)
        .filter(|target| map.contains_key(*target))
        .or_else(|| {
            runtime_config
                .and_then(extract_first_select_group)
                .filter(|name| map.contains_key(*name))
        })
        .or_else(|| selected.first().map(|(name, _)| name.as_str()))?;

    Some(follow(root))
}

async fn fallback_selected_node(mode: &str) -> Option<String> {
    let profiles = Config::profiles().await.latest_arc();
    let uid = profiles.current.as_ref()?;
    let item = profiles.get_item(uid).ok()?;
    let selected: Vec<(String, String)> = item
        .selected
        .as_ref()?
        .iter()
        .filter_map(|entry| {
            let name = entry.name.as_deref()?.trim();
            let now = entry.now.as_deref()?.trim();
            (!name.is_empty() && !now.is_empty()).then(|| (name.to_owned(), now.to_owned()))
        })
        .collect();
    let runtime = Config::runtime().await.latest_arc();
    resolve_node_from_selected(mode, runtime.config.as_ref(), &selected)
}

pub(crate) fn cache_node_from_proxies(mode: &str, runtime_config: Option<&Mapping>, proxies: &HashMap<String, Proxy>) {
    if let Some(node) = resolve_current_node(mode, runtime_config, proxies) {
        *LAST_KNOWN_NODE.lock() = Some(node);
    }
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
        let direct = "DIRECT".to_owned();
        *LAST_KNOWN_NODE.lock() = Some(direct.clone());
        return Some(direct);
    }

    let runtime = Config::runtime().await.latest_arc();
    let proxies = tokio::time::timeout(PROXY_QUERY_TIMEOUT, crate::feat::selectable_proxies())
        .await
        .ok()
        .and_then(Result::ok)?;

    let resolved = resolve_current_node(&mode, runtime.config.as_ref(), &proxies.proxies);
    if let Some(node) = resolved.as_ref() {
        *LAST_KNOWN_NODE.lock() = Some(node.clone());
    }
    resolved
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
    let width_px = (TOAST_WIDTH * scale).round() as u32;
    let height_px = (TOAST_HEIGHT * scale).round() as u32;
    let margin_x_px = (TOAST_MARGIN_X * scale).round() as i32;
    let margin_y_px = (TOAST_MARGIN_Y * scale).round() as i32;
    let x = work.position.x + work.size.width as i32 - width_px as i32 - margin_x_px;
    let y = work.position.y + work.size.height as i32 - height_px as i32 - margin_y_px;

    logging_error!(
        Type::Window,
        window.set_size(tauri::PhysicalSize::new(width_px, height_px))
    );
    logging_error!(Type::Window, window.set_position(tauri::PhysicalPosition::new(x, y)));
}

fn schedule_fallback_hide(generation: u64) {
    AsyncHandler::spawn(move || async move {
        tokio::time::sleep(Duration::from_millis(FALLBACK_HIDE_MS)).await;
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

fn display_on_ready_window(window: &WebviewWindow, payload: &ProxyToastPayload) {
    let Ok(payload_json) = serde_json::to_string(payload) else {
        return;
    };
    position_bottom_right(window);
    let script = format!("window.__PROXY_TOAST_INITIAL__ = {payload_json}; window.__showProxyToast?.({payload_json});");
    logging_error!(Type::Window, window.eval(&script));
    logging_error!(Type::Window, window.show());
    schedule_fallback_hide(payload.generation);
}

fn ensure_toast_window(app_handle: &tauri::AppHandle) {
    if app_handle.get_webview_window(TOAST_LABEL).is_some()
        || WINDOW_CREATING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
    {
        return;
    }

    WINDOW_READY.store(false, Ordering::Release);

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
            .on_page_load(move |window, payload| {
                if payload.event() != PageLoadEvent::Finished {
                    return;
                }
                WINDOW_READY.store(true, Ordering::Release);
                WINDOW_CREATING.store(false, Ordering::Release);

                let pending = LATEST_PAYLOAD.lock().take();
                let Some(latest_payload) = pending else {
                    return;
                };
                if TOAST_GENERATION.load(Ordering::Acquire) != latest_payload.generation {
                    return;
                }
                display_on_ready_window(&window, &latest_payload);
            });

    match builder.build() {
        Ok(window) => {
            position_bottom_right(&window);
        }
        Err(err) => {
            WINDOW_CREATING.store(false, Ordering::Release);
            logging!(warn, Type::Window, "Failed to create proxy toast window: {err}");
        }
    }
}

pub(crate) fn schedule_prewarm() {
    AsyncHandler::spawn(|| async {
        tokio::time::sleep(PREWARM_DELAY).await;
        if handle::Handle::global().is_exiting() {
            return;
        }
        let app_handle = handle::Handle::app_handle();
        let dispatch_handle = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            if !handle::Handle::global().is_exiting() {
                ensure_toast_window(&dispatch_handle);
            }
        });
        let _ = fetch_current_node().await;
    });
}

pub(crate) fn warm_wake() {
    if handle::Handle::global().is_exiting() {
        return;
    }
    let app_handle = handle::Handle::app_handle();
    let dispatch_handle = app_handle.clone();
    let _ = app_handle.run_on_main_thread(move || {
        if let Some(window) = dispatch_handle.get_webview_window(TOAST_LABEL) {
            if WINDOW_READY.load(Ordering::Acquire) {
                position_bottom_right(&window);
                let _ = window.eval("void 0;");
            }
        } else {
            ensure_toast_window(&dispatch_handle);
        }
    });
}

fn show_or_create_window(app_handle: &tauri::AppHandle, payload: ProxyToastPayload) {
    if let Some(window) = app_handle.get_webview_window(TOAST_LABEL)
        && WINDOW_READY.load(Ordering::Acquire)
    {
        *LATEST_PAYLOAD.lock() = None;
        display_on_ready_window(&window, &payload);
        return;
    }

    *LATEST_PAYLOAD.lock() = Some(payload);
    ensure_toast_window(app_handle);
}

fn push_node_update(generation: u64, node: Option<String>) {
    if TOAST_GENERATION.load(Ordering::Acquire) != generation {
        return;
    }
    {
        let mut pending = LATEST_PAYLOAD.lock();
        if let Some(payload) = pending.as_mut()
            && payload.generation == generation
        {
            payload.node = node.clone();
        }
    }
    let Ok(node_json) = serde_json::to_string(&node) else {
        return;
    };
    let app_handle = handle::Handle::app_handle();
    let dispatch_handle = app_handle.clone();
    let _ = app_handle.run_on_main_thread(move || {
        if TOAST_GENERATION.load(Ordering::Acquire) != generation {
            return;
        }
        if let Some(window) = dispatch_handle.get_webview_window(TOAST_LABEL)
            && WINDOW_READY.load(Ordering::Acquire)
        {
            let script = format!("window.__updateProxyToastNode?.({generation}, {node_json});");
            logging_error!(Type::Window, window.eval(&script));
        }
    });
}

pub(crate) async fn show_system_proxy_toast(enabled: bool) {
    if handle::Handle::global().is_exiting() {
        return;
    }

    let generation = TOAST_GENERATION.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    let verge = Config::verge().await.latest_arc();
    let zh = is_chinese_language(verge.language.as_deref());
    let status = match (zh, enabled) {
        (true, true) => "已开启",
        (true, false) => "已关闭",
        (false, true) => "Enabled",
        (false, false) => "Disabled",
    };

    let mode = Config::clash()
        .await
        .latest_arc()
        .0
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("rule")
        .to_owned();
    let is_direct = mode.eq_ignore_ascii_case("direct");

    let initial_node = if is_direct {
        Some("DIRECT".to_owned())
    } else {
        let cached = LAST_KNOWN_NODE.lock().clone();
        if cached.is_some() {
            cached
        } else {
            fallback_selected_node(&mode).await
        }
    };

    let payload = ProxyToastPayload {
        generation,
        enabled,
        status,
        node: initial_node.clone(),
        duration_ms: DISPLAY_DURATION_MS,
    };

    let app_handle = handle::Handle::app_handle();
    let dispatch_handle = app_handle.clone();
    let _ = app_handle.run_on_main_thread(move || {
        if TOAST_GENERATION.load(Ordering::Acquire) != generation {
            return;
        }
        show_or_create_window(&dispatch_handle, payload);
    });

    if !is_direct {
        AsyncHandler::spawn(move || async move {
            let fresh_node = fetch_current_node().await;
            if fresh_node.is_some() && fresh_node != initial_node {
                push_node_update(generation, fresh_node);
            }
        });
    }
}

pub(crate) fn close_toast() {
    TOAST_GENERATION.fetch_add(1, Ordering::AcqRel);
    WINDOW_READY.store(false, Ordering::Release);
    WINDOW_CREATING.store(false, Ordering::Release);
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
    use super::{resolve_current_node, resolve_node_from_selected};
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

    #[test]
    fn resolves_fallback_node_from_saved_profile_selection() {
        let selected = vec![("Select".to_owned(), "HK-IEPL-02".to_owned())];
        assert_eq!(
            resolve_node_from_selected("rule", None, &selected).as_deref(),
            Some("HK-IEPL-02")
        );
    }
}
