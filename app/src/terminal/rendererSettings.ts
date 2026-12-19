// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//
// trmx-342: pure settings glue for `terminal.renderer` ("webgl" | "dom") — reads the persisted
// preference at mount time and parses live `settings:changed` broadcasts without touching xterm.
import {
  TERMINAL_RENDERER_VALUES,
  type SettingsStore,
  type TerminalRenderer,
} from "../store/settingsStore";

/** Current persisted renderer preference ("webgl" default, "dom" escape hatch). */
export function rendererSetting(settings: SettingsStore): TerminalRenderer {
  return settings.get("terminal.renderer");
}

/**
 * Interpret a `settings:changed` payload: returns the new renderer when it targets
 * `terminal.renderer` with a valid enum value, or `null` for unrelated / malformed payloads.
 */
export function rendererSettingChange(payload: unknown): TerminalRenderer | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { key, value } = payload as { key?: unknown; value?: unknown };
  if (key !== "terminal.renderer" || typeof value !== "string") return null;
  return (TERMINAL_RENDERER_VALUES as readonly string[]).includes(value)
    ? (value as TerminalRenderer)
    : null;
}
