// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//
// trmx-51: the Terminal settings page — the two rows the issue boxes out of vmark's screenshot:
// Cursor Style (Bar │ / Block █ / Underline ▁ — vmark's glyphed labels, Underline by default) and
// Cursor Blink (off by default since trmx-55). Writes go through the settings registry, which
// persists and broadcasts `settings:changed` so the live terminal in the main window applies the
// change immediately. Presentational + injected store: unit-tested headless (R8).
//
// trmx-80 (FR-13) adds the scrollback/font trio below them: Scrollback (a clamped commit-on-blur
// numeric field — shrinking truncates the existing buffer, xterm behavior), Font Family, and Font
// Size (a ± stepper bounded by the registry range). The fields clamp with SETTING_RANGES so the
// value shown is exactly the value persisted (the registry would clamp again anyway — same contract).
//
// trmx-204: Font Family is a dropdown over the unchanged string setting — the five bundled
// Nerd Font families (fontCatalog.ts) + "System default" ("" sentinel) + "Custom…" (reveals the
// trmx-80 free-text field; any unknown persisted value lands here so nobody's hand-typed font
// regresses). Selecting a bundled entry awaits ensureFontLoaded first so the live terminal
// re-measures with the face already available.
import { useEffect, useRef, useState } from "react";
import {
  NumberField,
  SegmentedControl,
  SettingRow,
  SettingsGroup,
  Select,
  TextField,
  Toggle,
} from "./components";
import { ITERM2_FONT_FAMILY } from "../terminal/iterm2Theme";
import { BUNDLED_FONTS, ensureFontLoaded, isBundledFamily } from "../terminal/fontCatalog";
import {
  PROMPT_CHOICES,
  SETTING_RANGES,
  SETTINGS_CHANGED_EVENT,
  type ClipboardWrite,
  type ConfirmClose,
  type CursorStyle,
  type SettingsStore,
  type TerminalRenderer,
} from "../store/settingsStore";
import { realInvoke, type InvokeFn } from "../ipc/backend";
import { realEventBus } from "../ipc/eventBus";
import { log } from "../ipc/logSink";

// trmx-204: dropdown sentinels — never valid font names, so they can share the value space with
// the persisted family string ("" is the real System-default sentinel in the registry).
const FONT_SYSTEM = "__system__";
const FONT_CUSTOM = "__custom__";

const FONT_FAMILY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  ...BUNDLED_FONTS.map((font) => ({ value: font.family, label: font.label })),
  { value: FONT_SYSTEM, label: "System default" },
  { value: FONT_CUSTOM, label: "Custom…" },
];

// trmx-205: shell dropdown sentinels (same pattern as the font sentinels above).
const SHELL_SYSTEM = "__system__";
const SHELL_CUSTOM = "__custom__";

/** One installed shell offered by the backend's shells_list (trmx-205). */
interface ShellEntry {
  id: string;
  label: string;
  path: string;
}

// trmx-207: the prompt dropdown options over the closed shell.prompt value set.
const PROMPT_OPTIONS: ReadonlyArray<{ value: (typeof PROMPT_CHOICES)[number]; label: string }> = [
  { value: "existing", label: "My existing prompt" },
  { value: "starship", label: "Starship" },
  { value: "powerlevel10k", label: "Powerlevel10k" },
  { value: "pure", label: "Pure" },
];
const PROMPT_ROW_DESCRIPTION = "Applies to new zsh sessions; your own prompt is never replaced unless you choose one";
const PROMPT_P10K_DESCRIPTION = "Powerlevel10k renders best with the bundled MesloLGS NF font (Font Family below)";

const FIRA_CODE_FAMILY = "FiraCode Nerd Font Mono";
const FONT_ROW_DESCRIPTION = "Bundled fonts work out of the box — no installation needed";
const FIRA_CODE_DESCRIPTION =
  "FiraCode's programming ligatures are not rendered by the terminal renderer";

const CURSOR_STYLE_OPTIONS: ReadonlyArray<{ value: CursorStyle; label: string }> = [
  { value: "bar", label: "Bar │" },
  { value: "block", label: "Block █" },
  { value: "underline", label: "Underline ▁" },
];

// trmx-144: the close-confirmation tri-state (pane close, tab close, quit alike).
const CONFIRM_CLOSE_OPTIONS: ReadonlyArray<{ value: ConfirmClose; label: string }> = [
  { value: "never", label: "Never" },
  { value: "when-busy", label: "When busy" },
  { value: "always", label: "Always" },
];

// trmx-252 (L11): the OSC 52 clipboard-write policy. "Allow" is the pre-trmx-252 behaviour, so
// this is opt-in hardening for users who do not want a remote program overwriting their clipboard.
const CLIPBOARD_WRITE_OPTIONS: ReadonlyArray<{ value: ClipboardWrite; label: string }> = [
  { value: "allow", label: "Allow" },
  { value: "deny", label: "Deny" },
];

// trmx-342: preferred terminal renderer ("webgl" default; "dom" escape hatch for WKWebView atlas issues).
const RENDERER_OPTIONS: ReadonlyArray<{ value: TerminalRenderer; label: string }> = [
  { value: "webgl", label: "WebGL" },
  { value: "dom", label: "DOM" },
];

const SCROLLBACK_RANGE = SETTING_RANGES["terminal.scrollbackLines"];
const FONT_SIZE_RANGE = SETTING_RANGES["terminal.fontSize"];

export interface TerminalSettingsProps {
  settings: SettingsStore;
  /** Injected for tests; the real edge writes + reveals the shell-integration snippets (trmx-99). */
  invoke?: InvokeFn;
  /** trmx-225: settings:changed observation (config-watcher / cross-window edits) so the
   * Focus Follows Mouse toggle reflects external changes live. Injected for tests. */
  observeChanges?: (onChange: (payload: unknown) => void) => () => void;
  /** trmx-238 (M18): `enhancements:status` observation, so a MOUNTED page reflects a recovery (or
   * a fresh failure) without polling. Injected for tests. */
  observeEnhancementsStatus?: (onChange: () => void) => () => void;
}

/** trmx-238 (M18): what the last real zsh spawn did with the enhancement layer. */
type EnhancementsStatus =
  | { state: "notObserved" }
  | { state: "active" }
  | { state: "unavailable"; reason: string };

/** The `enhancements:status` subscription, shaped like realObserveSettingsChanges above. */
const realObserveEnhancementsStatus = (onChange: () => void): (() => void) => {
  let live = true;
  let unlisten: (() => void) | undefined;
  realEventBus
    .listen("enhancements:status", () => {
      if (live) onChange();
    })
    .then((u) => {
      if (live) unlisten = u;
      else u();
    })
    .catch(() => {
      // No runtime — the status simply never refreshes live.
    });
  return () => {
    live = false;
    unlisten?.();
  };
};

// The teardown-before-resolve settings:changed subscription (the realObserveTabsAction shape).
const realObserveSettingsChanges = (onChange: (payload: unknown) => void): (() => void) => {
  let live = true;
  let unlisten: (() => void) | undefined;
  realEventBus
    .listen(SETTINGS_CHANGED_EVENT, (payload) => {
      if (live) onChange(payload);
    })
    .then((u) => {
      if (live) unlisten = u;
      else u();
    })
    .catch(() => {
      // No runtime — external edits can't arrive.
    });
  return () => {
    live = false;
    unlisten?.();
  };
};

export function TerminalSettings({
  settings,
  invoke = realInvoke,
  observeChanges = realObserveSettingsChanges,
  observeEnhancementsStatus = realObserveEnhancementsStatus,
}: TerminalSettingsProps) {
  // trmx-238 (M18): the toggles below say what the user ASKED for; this says what the last real
  // zsh spawn actually did. Before this they could disagree indefinitely and silently.
  const [enhancementsStatus, setEnhancementsStatus] = useState<EnhancementsStatus>({
    state: "notObserved",
  });
  const [cursorStyle, setCursorStyle] = useState<CursorStyle>(() =>
    settings.get("terminal.cursorStyle"),
  );
  const [cursorBlink, setCursorBlink] = useState<boolean>(() =>
    settings.get("terminal.cursorBlink"),
  );
  // trmx-91: the FR-7a activity indicator on/off (default on) — App shows/hides the per-pane green
  // line live when this broadcasts settings:changed.
  const [copyOnSelect, setCopyOnSelect] = useState<boolean>(() =>
    settings.get("terminal.copyOnSelect"),
  );
  // trmx-225: opt-in focus-follows-mouse (default off — iTerm2/kitty/wezterm parity).
  const [focusFollowsMouse, setFocusFollowsMouse] = useState<boolean>(() =>
    settings.get("terminal.focusFollowsMouse"),
  );
  // trmx-225: reflect EXTERNAL changes (the config watcher, another window) live. Payloads
  // are untrusted — boolean-guarded; same-window echoes just re-apply identical values.
  useEffect(() => {
    return observeChanges((payload) => {
      if (typeof payload !== "object" || payload === null) return;
      const { key, value } = payload as { key?: unknown; value?: unknown };
      if (key === "terminal.focusFollowsMouse" && typeof value === "boolean") {
        setFocusFollowsMouse(value);
      }
    });
  }, [observeChanges]);
  const [activityIndicator, setActivityIndicator] = useState<boolean>(() =>
    settings.get("terminal.activityIndicator"),
  );
  // trmx-190: the title-bar AI-session counter gate — a peer of the activity indicator (the
  // counter's numerator IS the lit-activity-bar count, so the two toggles sit together).
  const [aiCounter, setAiCounter] = useState<boolean>(() => settings.get("titleBar.aiCounter"));
  // trmx-144: confirm-before-closing tri-state (default "when-busy").
  const [confirmClose, setConfirmClose] = useState<ConfirmClose>(() =>
    settings.get("terminal.confirmClose"),
  );
  // trmx-252: the OSC 52 clipboard-write policy (default "allow" — current behaviour).
  const [clipboardWrite, setClipboardWrite] = useState<ClipboardWrite>(() =>
    settings.get("terminal.clipboardWrite"),
  );
  // trmx-342: preferred renderer ("webgl" default; "dom" escape hatch).
  const [renderer, setRenderer] = useState<TerminalRenderer>(() =>
    settings.get("terminal.renderer"),
  );
  // trmx-205: the shell selector — installed shells fetched once via the injected invoke seam;
  // a rejected invoke (plain-browser dev server, no backend) degrades the options to
  // System default + Custom path…, which stays fully functional.
  const [shells, setShells] = useState<ReadonlyArray<ShellEntry>>([]);
  const [shellValue, setShellValue] = useState<string>(() => settings.get("terminal.shell"));
  const [shellCustomMode, setShellCustomMode] = useState<boolean>(false);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(invoke("shells_list"))
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setShells(list as ShellEntry[]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [invoke]);

  const isListedShell = (value: string) => shells.some((shell) => shell.path === value);
  const shellSelection = shellCustomMode
    ? SHELL_CUSTOM
    : shellValue === ""
      ? SHELL_SYSTEM
      : isListedShell(shellValue)
        ? shellValue
        : SHELL_CUSTOM;

  function onShellSelect(value: string) {
    if (value === SHELL_CUSTOM) {
      setShellCustomMode(true);
      return; // nothing persists until a custom path is committed
    }
    setShellCustomMode(false);
    const next = value === SHELL_SYSTEM ? "" : value;
    setShellValue(next);
    settings.set("terminal.shell", next);
    setShellRevision((revision) => revision + 1);
  }

  // trmx-206: the zsh enhancement toggles — gated on the effective shell (the backend resolves
  // the SAME chain the spawn uses). A rejected query (plain-browser dev server) degrades
  // VISIBLE so the surface stays testable; a resolved non-zsh kind hides the rows.
  const [effectiveShellKind, setEffectiveShellKind] = useState<string | null>(null);
  // Bumped on every terminal.shell write so the gate re-queries — switching zsh↔fish in the
  // same mounted view shows/hides the rows live (step-8 finding 4).
  const [shellRevision, setShellRevision] = useState(0);
  const [enhancements, setEnhancements] = useState<boolean>(() =>
    settings.get("shell.enhancements"),
  );
  const [autosuggest, setAutosuggest] = useState<boolean>(() =>
    settings.get("shell.autosuggestions"),
  );
  const [highlight, setHighlight] = useState<boolean>(() =>
    settings.get("shell.syntaxHighlighting"),
  );
  const [promptChoice, setPromptChoice] = useState<string>(() => settings.get("shell.prompt"));
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(invoke("effective_shell"))
      .then((result) => {
        const kind = (result as { kind?: unknown } | null)?.kind;
        if (!cancelled && typeof kind === "string") setEffectiveShellKind(kind);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [invoke, shellRevision]);

  // trmx-238 (M18): fetch on mount, and re-fetch on every committed status transition so an
  // Unavailable → Active recovery reaches a page that is already open.
  useEffect(() => {
    let live = true;
    const refresh = () => {
      void Promise.resolve(invoke("enhancements_status"))
        .then((value) => {
          if (live && value && typeof value === "object") {
            setEnhancementsStatus(value as EnhancementsStatus);
          }
        })
        .catch(() => {
          // No backend (plain dev server): the status row simply stays absent.
        });
    };
    refresh();
    const stop = observeEnhancementsStatus(refresh);
    return () => {
      live = false;
      stop();
    };
  }, [invoke, observeEnhancementsStatus]);
  const showEnhancements = effectiveShellKind === null || effectiveShellKind === "zsh";

  const [scrollback, setScrollback] = useState<number>(() =>
    settings.get("terminal.scrollbackLines"),
  );
  const [fontFamily, setFontFamily] = useState<string>(() =>
    settings.get("terminal.fontFamily"),
  );
  // trmx-204: sticky Custom… mode — choosing Custom… keeps the text field visible while the
  // persisted value still names a bundled family (until the user commits their own stack).
  const [fontCustomMode, setFontCustomMode] = useState<boolean>(
    () => fontFamily !== "" && !isBundledFamily(settings.get("terminal.fontFamily")),
  );
  const [fontSize, setFontSize] = useState<number>(() => settings.get("terminal.fontSize"));

  const fontSelection = fontCustomMode
    ? FONT_CUSTOM
    : fontFamily === ""
      ? FONT_SYSTEM
      : isBundledFamily(fontFamily)
        ? fontFamily
        : FONT_CUSTOM;

  // Step-8 finding 1 (race guard): a bundled selection persists only after its (async) face load,
  // so EVERY selection bumps the request id and a stale load's completion is ignored — the newest
  // user choice always wins, regardless of load latency.
  const fontRequestRef = useRef(0);

  function onFontSelect(value: string) {
    const request = ++fontRequestRef.current;
    if (value === FONT_CUSTOM) {
      setFontCustomMode(true);
      return; // nothing persists until the user commits a custom value
    }
    setFontCustomMode(false);
    if (value === FONT_SYSTEM) {
      setFontFamily("");
      settings.set("terminal.fontFamily", "");
      return;
    }
    // A bundled family: make the face available BEFORE the live terminal re-measures on the
    // broadcast (ensureFontLoaded never throws and never hangs — bounded timeout).
    void ensureFontLoaded(value).then(() => {
      if (fontRequestRef.current !== request) return; // a newer selection superseded this load
      setFontFamily(value);
      settings.set("terminal.fontFamily", value);
    });
  }

  return (
    <div className="tx-terminal-settings">
      <SettingsGroup>
        <SettingRow label="Cursor Style" description="Shape of the terminal cursor">
          <Select
            value={cursorStyle}
            options={CURSOR_STYLE_OPTIONS}
            label="Cursor Style"
            onChange={(value) => {
              setCursorStyle(value);
              settings.set("terminal.cursorStyle", value);
            }}
          />
        </SettingRow>
        <SettingRow label="Cursor Blink" description="Whether the terminal cursor blinks">
          <Toggle
            checked={cursorBlink}
            label="Cursor Blink"
            onChange={(value) => {
              setCursorBlink(value);
              settings.set("terminal.cursorBlink", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Copy on Select"
          description="Automatically copy the mouse selection to the clipboard (iTerm2-style)"
          keywords={["clipboard"]}
        >
          <Toggle
            checked={copyOnSelect}
            label="Copy on Select"
            onChange={(value) => {
              setCopyOnSelect(value);
              settings.set("terminal.copyOnSelect", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Focus Follows Mouse"
          description="Focus the pane under the pointer without a click (like iTerm2/kitty)"
        >
          <Toggle
            checked={focusFollowsMouse}
            label="Focus Follows Mouse"
            onChange={(value) => {
              setFocusFollowsMouse(value);
              settings.set("terminal.focusFollowsMouse", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Program clipboard writes"
          description="Whether a program running in the terminal may set the system clipboard (OSC 52). Denying still consumes the request; the pane shows a notice when one is accepted"
          keywords={["clipboard", "osc52", "osc 52", "security", "paste"]}
        >
          <SegmentedControl
            value={clipboardWrite}
            options={CLIPBOARD_WRITE_OPTIONS}
            label="Program clipboard writes"
            onChange={(value) => {
              setClipboardWrite(value);
              settings.set("terminal.clipboardWrite", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Renderer"
          description="WebGL uses GPU acceleration; switch to DOM if characters appear garbled on macOS"
          keywords={["webgl", "dom", "gpu", "glyph", "atlas", "garbled"]}
        >
          <SegmentedControl
            value={renderer}
            options={RENDERER_OPTIONS}
            label="Renderer"
            onChange={(value) => {
              setRenderer(value);
              settings.set("terminal.renderer", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Activity Indicator"
          description="Show a green line while a command is running"
        >
          <Toggle
            checked={activityIndicator}
            label="Activity Indicator"
            onChange={(value) => {
              setActivityIndicator(value);
              settings.set("terminal.activityIndicator", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="AI Session Counter"
          description="Show live AI session counts in the title bar"
        >
          <Toggle
            checked={aiCounter}
            label="AI Session Counter"
            onChange={(value) => {
              setAiCounter(value);
              settings.set("titleBar.aiCounter", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Confirm before closing"
          description='Applies when closing a pane, a tab, or quitting; "When busy" prompts only when a program is still running'
          keywords={["quit", "warning"]}
        >
          <SegmentedControl
            value={confirmClose}
            options={CONFIRM_CLOSE_OPTIONS}
            label="Confirm before closing"
            onChange={(value) => {
              setConfirmClose(value);
              settings.set("terminal.confirmClose", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Shell"
          description="Applies to new sessions; System default follows $SHELL"
        >
          <Select
            value={shellSelection}
            options={[
              { value: SHELL_SYSTEM, label: "System default" },
              ...shells.map((shell) => ({ value: shell.path, label: shell.label })),
              { value: SHELL_CUSTOM, label: "Custom path…" },
            ]}
            label="Shell"
            onChange={onShellSelect}
          />
          {shellSelection === SHELL_CUSTOM ? (
            <TextField
              value={isListedShell(shellValue) ? "" : shellValue}
              placeholder="/bin/zsh"
              label="Shell"
              onCommit={(value) => {
                setShellValue(value);
                setShellCustomMode(value.trim() !== "" && !isListedShell(value));
                settings.set("terminal.shell", value);
                setShellRevision((revision) => revision + 1);
              }}
            />
          ) : null}
        </SettingRow>
        {showEnhancements ? (
          <>
            <SettingRow
              label="Shell Enhancements"
              description="Bundled zsh plugins for new sessions — never edits your rc files"
            >
              <Toggle
                checked={enhancements}
                label="Shell Enhancements"
                onChange={(value) => {
                  setEnhancements(value);
                  settings.set("shell.enhancements", value);
                }}
              />
            </SettingRow>
            {/* trmx-238 (M18): what the last real zsh spawn DID. `notObserved` renders nothing —
                it covers every bypass path (non-zsh, kill switch, nothing-to-layer) plus "no
                session yet", none of which is a degraded mode worth alarming the user about. */}
            {enhancementsStatus.state !== "notObserved" ? (
              <p
                className={
                  enhancementsStatus.state === "unavailable"
                    ? "enhancements-status enhancements-status--unavailable"
                    : "enhancements-status"
                }
                data-testid="enhancements-status"
              >
                {enhancementsStatus.state === "unavailable"
                  ? `Not applied to your last session: ${enhancementsStatus.reason}`
                  : "Active in your last session"}
              </p>
            ) : null}
            <SettingRow
              label="Autosuggestions"
              description="Fish-style inline suggestions (zsh-autosuggestions)"
            >
              <Toggle
                checked={autosuggest}
                disabled={!enhancements}
                label="Autosuggestions"
                onChange={(value) => {
                  setAutosuggest(value);
                  settings.set("shell.autosuggestions", value);
                }}
              />
            </SettingRow>
            <SettingRow
              label="Syntax Highlighting"
              description="Command colorization (zsh-syntax-highlighting)"
            >
              <Toggle
                checked={highlight}
                disabled={!enhancements}
                label="Syntax Highlighting"
                onChange={(value) => {
                  setHighlight(value);
                  settings.set("shell.syntaxHighlighting", value);
                }}
              />
            </SettingRow>
            <SettingRow
              label="Prompt"
              description={
                promptChoice === "powerlevel10k" ? PROMPT_P10K_DESCRIPTION : PROMPT_ROW_DESCRIPTION
              }
            >
              <Select
                value={promptChoice}
                options={PROMPT_OPTIONS as ReadonlyArray<{ value: string; label: string }>}
                label="Prompt"
                disabled={!enhancements}
                onChange={(value) => {
                  setPromptChoice(value);
                  settings.set("shell.prompt", value);
                }}
              />
            </SettingRow>
          </>
        ) : null}
        <SettingRow
          label="Scrollback"
          description="Lines of history kept per terminal"
          keywords={["history", "buffer"]}
        >
          <NumberField
            value={scrollback}
            min={SCROLLBACK_RANGE.min}
            max={SCROLLBACK_RANGE.max}
            label="Scrollback"
            onCommit={(value) => {
              setScrollback(value);
              settings.set("terminal.scrollbackLines", value);
            }}
          />
        </SettingRow>
        <SettingRow
          label="Font Family"
          description={
            fontSelection === FIRA_CODE_FAMILY ? FIRA_CODE_DESCRIPTION : FONT_ROW_DESCRIPTION
          }
          keywords={["text", "size"]}
        >
          <Select
            value={fontSelection}
            options={FONT_FAMILY_OPTIONS}
            label="Font Family"
            onChange={onFontSelect}
          />
          {fontSelection === FONT_CUSTOM ? (
            <TextField
              value={isBundledFamily(fontFamily) ? "" : fontFamily}
              placeholder={ITERM2_FONT_FAMILY}
              label="Font Family"
              onCommit={(value) => {
                fontRequestRef.current++; // a custom commit also supersedes any pending load
                setFontFamily(value);
                setFontCustomMode(value.trim() !== "" && !isBundledFamily(value));
                settings.set("terminal.fontFamily", value);
              }}
            />
          ) : null}
        </SettingRow>
        <SettingRow
          label="Font Size"
          description="Terminal font size in points"
          keywords={["text", "size"]}
        >
          <NumberField
            value={fontSize}
            min={FONT_SIZE_RANGE.min}
            max={FONT_SIZE_RANGE.max}
            label="Font Size"
            stepper
            onCommit={(value) => {
              setFontSize(value);
              settings.set("terminal.fontSize", value);
            }}
          />
        </SettingRow>
      </SettingsGroup>

      {/* trmx-99 (FR-7b): shell integration — a manual, documented install (we never edit rc files).
          trmx-232: the group has NO SettingRow, so its searchText mirrors the static content. */}
      <SettingsGroup
        title="Shell integration"
        searchText="shell integration osc 133 snippet reveal snippets rc file source zsh bash activity indicator exit code"
      >
        <div className="tx-shell-integration">
          <p className="tx-shell-integration__hint">
            Install the OSC 133 snippet for an accurate activity indicator (exact command windows +
            an exit-code failure flash). Reveal the snippets, then add one line to your shell rc file:
          </p>
          <code className="tx-shell-integration__line">
            source ~/.config/termixion/shell-integration/termixion.zsh
          </code>
          <code className="tx-shell-integration__line">
            source ~/.config/termixion/shell-integration/termixion.bash
          </code>
          <button
            type="button"
            className="tx-btn"
            onClick={() => {
              invoke("shell_integration_reveal").catch((err: unknown) =>
                log.error("reveal shell integration failed", err),
              );
            }}
          >
            Reveal snippets
          </button>
        </div>
      </SettingsGroup>
    </div>
  );
}
