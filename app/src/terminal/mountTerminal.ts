// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//
// B-4: the renderer-selection strategy for an xterm.js terminal.
//
// Rendering tiers (the "Canvas/DOM fallback" of the build plan): xterm.js v5 ships a built-in **DOM
// renderer** (always available, the universal fallback) and an accelerated **WebGL renderer** via
// `@xterm/addon-webgl`. We try WebGL first; if WebGL2 is unavailable or the addon fails to activate,
// or the GPU context is later lost, we drop the addon and xterm transparently reverts to the DOM
// renderer — so the terminal always renders. (The deprecated canvas addon is intentionally not used;
// DOM is the safe fallback.)
//
// This module is pure logic over small interfaces (no runtime xterm/React import), so the decision
// is unit-testable headless with fakes. `TerminalView` injects the real xterm-backed deps.

/** The slice of an xterm `Terminal` this strategy drives (incl. the C-2 PTY I/O surface). */
export interface TerminalLike {
  open(container: HTMLElement): void;
  loadAddon(addon: AddonLike | FitLike | SearchAddonLike): void;
  /** Write PTY output bytes into the terminal. The optional callback is xterm's own parse-
   *  completion signal (`write(data, cb)` — fires after the chunk is parsed), surfaced for the
   *  trmx-78 perf harness; production wiring keeps calling `write(bytes)` and fakes may ignore it. */
  write(data: Uint8Array, callback?: () => void): void;
  /** Subscribe to user keystrokes (xterm delivers them as a string). */
  onData(handler: (data: string) => void): void;
  /** Subscribe to terminal resizes (cell grid). */
  onResize(handler: (size: { rows: number; cols: number }) => void): void;
  dispose(): void;
}

/** The slice of the `@xterm/addon-webgl` `WebglAddon` this strategy drives. */
export interface AddonLike {
  /** Fires when the GPU drops the WebGL context (e.g. driver reset, tab backgrounding). */
  onContextLoss(handler: () => void): void;
  dispose(): void;
}

/**
 * The slice of the `@xterm/addon-fit` `FitAddon` this strategy drives. `fit()` resizes xterm's cell
 * grid to fill the host element's current size — the renderer-agnostic engine behind issues 1 & 2
 * (the terminal owns the whole window and its content scales as the window resizes).
 */
export interface FitLike {
  fit(): void;
  dispose(): void;
}

/**
 * trmx-98 (FR-1.5): the narrow `@xterm/addon-search` surface the app drives per pane (find bar). The
 * addon searches the whole buffer incl. scrollback; `decorations` need `allowProposedApi` (already on).
 */
export interface SearchLike {
  findNext(term: string, options?: unknown): boolean;
  findPrevious(term: string, options?: unknown): boolean;
  clearDecorations(): void;
  onDidChangeResults(
    handler: (e: { resultIndex: number; resultCount: number }) => void,
  ): { dispose(): void };
}

/** The LOADABLE search addon (ITerminalAddon lifecycle) — what `loadAddon` accepts; the handle exposes
 * only the narrower `SearchLike`. */
export interface SearchAddonLike extends SearchLike {
  dispose(): void;
}

/** Factories for the terminal and its WebGL + fit + search addons — real ones in the app, fakes in tests. */
export interface MountDeps {
  createTerminal(): TerminalLike;
  createWebglAddon(): AddonLike;
  createFitAddon(): FitLike;
  createSearchAddon(): SearchAddonLike;
  /** trmx-342: initial renderer preference ("webgl" default; "dom" skips WebGL entirely). */
  preferredRenderer?: RendererKind;
}

/** Which renderer is currently active. */
export type RendererKind = "webgl" | "dom";

/** A mounted terminal plus the active renderer, a re-fit hook, and a teardown. */
export interface TerminalHandle {
  terminal: TerminalLike;
  /** `"webgl"` while the addon is active; flips to `"dom"` on fallback / context loss. */
  renderer: RendererKind;
  /** trmx-98: the per-pane search surface (find bar) — findNext/findPrevious/clearDecorations/count. */
  search: SearchLike;
  /** Re-fit the cell grid to the host element's current size — called on container/window resize. */
  fit(): void;
  /** trmx-342: live-switch the preferred renderer ("webgl" | "dom") without restarting the PTY. */
  setRenderer?: (kind: RendererKind) => void;
  /** trmx-342: tear down and recreate the WebGL addon (fresh TextureAtlas) when WebGL is preferred. */
  resetRenderer?: () => void;
  dispose(): void;
}

/**
 * Mount a terminal into `container`, preferring the WebGL renderer and falling back to the DOM
 * renderer on any failure. Never throws for a missing/failed WebGL path — the terminal still opens.
 */
export function mountTerminal(
  container: HTMLElement,
  deps: MountDeps,
): TerminalHandle {
  const terminal = deps.createTerminal();
  terminal.open(container);

  // The fit addon is renderer-agnostic and always available, so it is loaded unconditionally (unlike
  // WebGL, which may be missing). It sizes xterm's grid to the host element so the terminal fills the
  // whole window and its content re-flows as the window resizes.
  const fit = deps.createFitAddon();
  terminal.loadAddon(fit);

  // trmx-98: the search addon is renderer-agnostic and always available (like fit), so it loads
  // unconditionally. It powers the per-pane find bar; its decorations use the already-on allowProposedApi.
  const search = deps.createSearchAddon();
  terminal.loadAddon(search);

  // Declared outside the try so dispose/catch/setRenderer/resetRenderer can tear down a WebGL addon
  // that was created (and possibly already registered with the terminal by loadAddon) before
  // activation threw.
  let webgl: AddonLike | undefined;
  let preferred: RendererKind = deps.preferredRenderer ?? "webgl";
  let disposed = false;

  const deactivateWebgl = () => {
    const active = webgl;
    webgl = undefined;
    active?.dispose();
    handle.renderer = "dom";
  };

  const activateWebgl = () => {
    if (disposed || webgl) return;
    let candidate: AddonLike | undefined;
    try {
      candidate = deps.createWebglAddon();
      webgl = candidate;
      terminal.loadAddon(candidate); // throws if WebGL2 is unavailable / activation fails
      candidate.onContextLoss(() => {
        // Ignore stale callbacks from an already-replaced addon.
        if (webgl !== candidate) return;
        // Disposing the addon reverts xterm to its DOM renderer — the terminal keeps rendering.
        deactivateWebgl();
      });
      handle.renderer = "webgl";
    } catch {
      // WebGL unavailable / activation failed — dispose the half-registered addon (idempotent) so it
      // doesn't linger attached, then stay on the DOM renderer (already the default above).
      if (webgl === candidate) webgl = undefined;
      candidate?.dispose();
      handle.renderer = "dom";
    }
  };

  // Default to the DOM renderer; upgrade to WebGL only if preferred and the addon actually activates.
  // dispose() always tears down the fit addon + terminal, plus the WebGL addon if one was created.
  const handle: TerminalHandle = {
    terminal,
    renderer: "dom",
    search,
    fit: () => fit.fit(),
    setRenderer: (kind) => {
      if (disposed) return;
      preferred = kind;
      if (kind === "dom") {
        deactivateWebgl();
      } else {
        activateWebgl();
      }
    },
    resetRenderer: () => {
      if (disposed) return;
      if (preferred === "dom") {
        deactivateWebgl();
        return;
      }
      deactivateWebgl();
      activateWebgl();
    },
    dispose: () => {
      disposed = true;
      deactivateWebgl();
      search.dispose();
      fit.dispose();
      terminal.dispose();
    },
  };

  if (preferred === "webgl") {
    activateWebgl();
  }

  // Initial fit: size the grid to the host now that the terminal is open and its addons are loaded,
  // so it fills the window from the first frame regardless of which renderer won above.
  fit.fit();

  return handle;
}
