// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu

use crate::{PtyState, config_io, control};
use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;

pub struct Fixture {
    pub app: tauri::App<MockRuntime>,
    window: tauri::WebviewWindow<MockRuntime>,
    pub dir: tempfile::TempDir,
}

impl Fixture {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let app = mock_builder()
            .manage(PtyState::default())
            .manage(config_io::ConfigState::new(
                dir.path().join("termixion.toml"),
            ))
            // Deterministic mode runs apply_remote_control but never binds the user's socket.
            .manage(control::ControlState::new(true))
            .invoke_handler(tauri::generate_handler![
                crate::core_version,
                crate::pty_io::pty_write,
                config_io::config_read,
                config_io::config_write,
                config_io::config_reset_all,
                config_io::keys_read,
                control::control_response,
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        Self { app, window, dir }
    }

    pub fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        get_ipc_response(
            &self.window,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize().unwrap())
    }
}

#[test]
fn version_and_missing_session_cross_ipc() {
    let ipc = Fixture::new();
    assert_eq!(
        ipc.invoke("core_version", json!({})).unwrap(),
        termixion_platform::CORE_VERSION
    );
    let error = ipc
        .invoke("pty_write", json!({"sessionId":42,"data":[65]}))
        .unwrap_err();
    assert_eq!(error["kind"], "not_found");
}
