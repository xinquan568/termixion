// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//! `termixion-core` — the platform-agnostic core (authority §6).
//!
//! Defines the PTY/session **seam** ([`PtyBackend`], [`PtyFactory`]) that `termixion-platform`
//! implements (macOS via portable-pty in B-2), the single-session domain model ([`Session`]), and
//! an in-memory [`fake`] backend so the whole core is testable headless on Linux CI.
//!
//! Invariants enforced by `scripts/check-core-seam.sh` (D-1): no platform crates, no
//! `cfg(target_os | …)` / bare `cfg(unix)` / `cfg(windows)`, and no `std::os::` in this crate.
//!
//! trmx-239 (L8): R3 — "no panics in core" — is now MACHINE-CHECKED by the lint below rather than
//! by review alone. It was already true (zero non-test `unwrap`/`expect` when the deny was added),
//! so this costs nothing today and stops the next one. `cfg_attr(not(test), …)` leaves the test
//! modules free, which they need: core's tests use `expect()` heavily to assert on fixtures.
#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]

pub mod config;
pub mod control;
pub mod fake;
pub mod flow;
pub mod pty;
pub mod pump;
pub mod registry;
pub mod scripts;
pub mod session;
pub mod shells;
pub mod theme;
pub mod zdotdir;

pub use config::{
    CheckFrequency, ClipboardWrite, Config, ConfigWarning, CursorStyle, DEFAULT_TEMPLATE,
    FileApplication, LabelOrientation, RegistryValue, ScriptsConfig, TabBarPosition, TabsConfig,
    TerminalRenderer, apply_file_text, diff_configs, parse_config, parse_registry_pairs, text_hash,
    toml_path_for,
};
pub use pty::{PtyBackend, PtyError, PtyFactory, PtyReader, PtySize, SessionSpec};
pub use pump::pump;
pub use registry::SessionRegistry;
pub use scripts::{ScriptEntry, shape_scripts, shell_single_quote, source_command};
pub use session::{Session, SessionId};
pub use theme::{
    AccentSpec, AnsiSpec, BgSpec, ColorSpec, PaneSpec, ScrollbarSpec, SemanticSpec, TerminalSpec,
    TextSpec, ThemeSpec, ThemeWarning, parse_theme, user_theme_id,
};

/// Crate version, surfaced for the shell/CLI to report.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_set() {
        assert!(!VERSION.is_empty());
    }
}
