// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//! trmx-51: create-or-focus the **singleton Settings window** (vmark's `window_manager` pattern).
//! The menu's About/Settings items land here instead of emitting an overlay event: if the window
//! labeled `settings` exists it is unminimized/shown/focused (and told to navigate); otherwise it
//! is built at `index.html?window=settings[&section=…]`, which the frontend's `resolveSurface`
//! routes to the settings surface. The pure pieces (URL building, the PTY-disposal label
//! predicate) are unit-tested; the window creation itself is thin runtime glue like `build_menu`,
//! exercised by `cargo tauri dev` and the packaged smoke.

use crate::ipc_error::IpcError;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

/// The label of the singleton settings window.
pub const SETTINGS_WINDOW_LABEL: &str = "settings";
/// The label Tauri gives the first configured window (tauri.conf.json declares no explicit label).
pub const MAIN_WINDOW_LABEL: &str = "main";
/// Emitted (broadcast) so an already-open settings window switches page, e.g. to "about".
pub const SETTINGS_NAVIGATE_EVENT: &str = "settings:navigate";

// vmark's settings-window geometry: 760×540, floor 600×400.
const SETTINGS_WIDTH: f64 = 760.0;
const SETTINGS_HEIGHT: f64 = 540.0;
const SETTINGS_MIN_WIDTH: f64 = 600.0;
const SETTINGS_MIN_HEIGHT: f64 = 400.0;

/// The webview URL for the settings surface. Pure so the routing contract with the frontend's
/// `resolveSurface` stays unit-tested from both sides.
pub fn settings_url(section: Option<&str>) -> String {
    match section {
        Some(s) => format!("index.html?window=settings&section={s}"),
        None => "index.html?window=settings".to_string(),
    }
}

/// Only the main window owns the PTY session; closing the settings window must never dispose it.
pub fn disposes_pty_for(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL
}

/// macOS Tauri window chrome only: `title_bar_style`/`hidden_title` are macOS-gated builder APIs
/// (the traffic lights float over the webview, which renders its own centered "Settings" title and
/// `data-tauri-drag-region` strips). Nothing domain-level lives behind this cfg — the R1/R2 seam
/// (termixion-core/-platform) is untouched.
#[cfg(target_os = "macos")]
fn apply_macos_titlebar<'a, R: Runtime>(
    builder: WebviewWindowBuilder<'a, R, AppHandle<R>>,
) -> WebviewWindowBuilder<'a, R, AppHandle<R>> {
    builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
}

#[cfg(not(target_os = "macos"))]
fn apply_macos_titlebar<'a, R: Runtime>(
    builder: WebviewWindowBuilder<'a, R, AppHandle<R>>,
) -> WebviewWindowBuilder<'a, R, AppHandle<R>> {
    builder
}

/// trmx-94 (FR-9): open the settings window from the FRONTEND — the command palette's `app.settings`
/// (no section) and `app.check-updates` (`section = "about"`, where the update controls live). Same
/// effect as the menu's ShowSettings path, reached through the command dispatch spine.
#[tauri::command]
pub fn open_settings_window(app: AppHandle, section: Option<String>) -> Result<(), IpcError> {
    // trmx-249: a window that will not open is our invariant, not the caller's input.
    show_settings_window(&app, section.as_deref())
        .map_err(|error| IpcError::internal(error.to_string()))
}

#[derive(Debug, PartialEq, Eq)]
enum SettingsAction<'a> {
    Center,
    Unminimize,
    Show,
    Focus,
    Navigate(&'a str),
}

// MockRuntime always reports is_minimized() == false and its focus methods are no-ops.
// Keep the decisions observable independently of the native window implementation.
fn present_settings<'a, W>(
    existing: Option<W>,
    section: Option<&'a str>,
    create: impl FnOnce() -> tauri::Result<W>,
    is_minimized: impl FnOnce(&W) -> bool,
    mut perform: impl FnMut(&W, SettingsAction<'a>),
) -> tauri::Result<()> {
    let Some(window) = existing else {
        let window = create()?;
        perform(&window, SettingsAction::Center);
        perform(&window, SettingsAction::Show);
        return Ok(());
    };
    if is_minimized(&window) {
        perform(&window, SettingsAction::Unminimize);
    }
    perform(&window, SettingsAction::Show);
    perform(&window, SettingsAction::Focus);
    if let Some(section) = section {
        perform(&window, SettingsAction::Navigate(section));
    }
    Ok(())
}

/// Create or focus the singleton settings window; with `section`, land on (or navigate an already
/// open window to) that page.
pub fn show_settings_window<R: Runtime>(
    app: &AppHandle<R>,
    section: Option<&str>,
) -> tauri::Result<()> {
    present_settings(
        app.get_webview_window(SETTINGS_WINDOW_LABEL),
        section,
        || create_settings_window(app, section),
        |window| window.is_minimized().unwrap_or(false),
        |window, action| {
            let _ = match action {
                SettingsAction::Center => window.center(),
                SettingsAction::Unminimize => window.unminimize(),
                SettingsAction::Show => window.show(),
                SettingsAction::Focus => window.set_focus(),
                SettingsAction::Navigate(section) => app.emit(SETTINGS_NAVIGATE_EVENT, section),
            };
        },
    )
}

fn create_settings_window<R: Runtime>(
    app: &AppHandle<R>,
    section: Option<&str>,
) -> tauri::Result<tauri::WebviewWindow<R>> {
    let builder = WebviewWindowBuilder::new(
        app,
        SETTINGS_WINDOW_LABEL,
        WebviewUrl::App(settings_url(section).into()),
    )
    .title("Settings")
    .inner_size(SETTINGS_WIDTH, SETTINGS_HEIGHT)
    .min_inner_size(SETTINGS_MIN_WIDTH, SETTINGS_MIN_HEIGHT)
    .resizable(true)
    // Built hidden, then centered and shown, to avoid a position flash (vmark's recipe).
    .visible(false)
    .focused(true);
    apply_macos_titlebar(builder).build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_is_created_once_and_navigates_only_on_reuse() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen(SETTINGS_NAVIGATE_EVENT, move |event| {
            tx.send(serde_json::from_str::<String>(event.payload()).unwrap())
                .unwrap();
        });
        show_settings_window(app.handle(), Some("general")).unwrap();
        let window = app.get_webview_window(SETTINGS_WINDOW_LABEL).unwrap();
        assert!(window.is_visible().unwrap());
        assert!(rx.try_recv().is_err());

        show_settings_window(app.handle(), Some("about")).unwrap();
        assert_eq!(app.webview_windows().len(), 1);
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), ["about"]);
    }

    #[test]
    fn settings_centers_on_creation_and_restores_before_focus_on_reuse() {
        use SettingsAction::*;
        let mut actions = Vec::new();
        let mut existing = None;
        present_settings(
            existing,
            Some("general"),
            || {
                existing = Some(1);
                Ok(1)
            },
            |_| panic!("new window should not be minimized"),
            |_, action| actions.push(action),
        )
        .unwrap();
        assert_eq!(actions, [Center, Show]);

        actions.clear();
        present_settings(
            existing,
            Some("about"),
            || panic!("must reuse the singleton"),
            |_| true,
            |_, action| actions.push(action),
        )
        .unwrap();
        assert_eq!(actions, [Unminimize, Show, Focus, Navigate("about")]);

        actions.clear();
        present_settings(
            existing,
            None,
            || panic!("must reuse the singleton"),
            |_| false,
            |_, action| actions.push(action),
        )
        .unwrap();
        assert_eq!(actions, [Show, Focus]);
    }

    #[test]
    fn settings_url_routes_the_frontend_surface() {
        assert_eq!(settings_url(None), "index.html?window=settings");
        assert_eq!(
            settings_url(Some("about")),
            "index.html?window=settings&section=about"
        );
    }

    #[test]
    fn only_the_main_window_disposes_the_pty() {
        assert!(disposes_pty_for("main"));
        assert!(!disposes_pty_for("settings"));
        assert!(!disposes_pty_for(""));
        assert!(!disposes_pty_for("mainsettings"));
    }

    #[test]
    fn the_singleton_label_is_stable() {
        // The capability file and the close-with-main wiring reference this label literally.
        assert_eq!(SETTINGS_WINDOW_LABEL, "settings");
        assert_eq!(MAIN_WINDOW_LABEL, "main");
    }

    #[test]
    fn the_main_window_declares_overlay_titlebar() {
        // trmx-188: the main window's chrome is app-drawn. The main window is auto-built from
        // tauri.conf.json BEFORE `setup` runs, so (unlike the settings window) the Overlay style
        // cannot come from apply_macos_titlebar — it must be pinned in the window CONFIG. Tauri
        // silently ignores unknown config fields, so this test is what catches a typo'd key.
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses as JSON");
        let window = &config["app"]["windows"][0];
        assert_eq!(
            window["titleBarStyle"], "Overlay",
            "the main window must declare the macOS Overlay title-bar style"
        );
        assert_eq!(
            window["hiddenTitle"], true,
            "the native title must be hidden under the overlay (the webview draws its own)"
        );
    }

    #[test]
    fn the_settings_window_capability_grants_start_dragging() {
        // trmx-54: the Overlay-titlebar settings window has no native titlebar, so dragging only
        // works when the webview's `data-tauri-drag-region` chrome may invoke `start_dragging` —
        // a permission that is NOT part of core:window:default and must stay explicitly granted.
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json"))
                .expect("capabilities/default.json parses as JSON");
        let strings = |key: &str| -> Vec<String> {
            capability[key]
                .as_array()
                .unwrap_or_else(|| panic!("capability declares `{key}`"))
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        };
        assert!(
            strings("windows").contains(&SETTINGS_WINDOW_LABEL.to_owned()),
            "the capability must target the settings window"
        );
        assert!(
            strings("permissions").contains(&"core:window:allow-start-dragging".to_owned()),
            "the settings window drag regions need core:window:allow-start-dragging"
        );
    }
}
