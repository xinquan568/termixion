// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//
// trmx-41 / trmx-279: end-to-end regression guard against REAL xterm.js 6 (in Chromium) for the
// Kitty-style scrollbar overlay.
//
// Under xterm 6, `.xterm-scrollable-element` replaces the natively-scrollable `.xterm-viewport`,
// and `Viewport.onRequestScrollLines` calls `super.scrollLines(e, false)` so public `onScroll`
// fires on user scrolls too. This test drives a real Terminal + `attachScrollbar` and asserts:
//   1. The overlay is hidden at the live bottom and xterm 6's built-in `.scrollbar` is suppressed.
//   2. Scrolling back (`scrollLines`) fires `onScroll` and surfaces the overlay.
//   3. Returning to the live bottom (`scrollToBottom`) hides the overlay again.
//   4. Entering the alternate screen hides the overlay (Kitty `has_scrollbar` policy).
import { test, expect } from "@playwright/test";

test("the Kitty-style scrollbar tracks real xterm 6 scrollback and hides on alt-buffer (trmx-279)", async ({
  page,
}) => {
  await page.goto("/");

  const result = await page.evaluate(async () => {
    const xtermNs = (await import(/* @vite-ignore */ "/@id/@xterm/xterm")) as Record<
      string,
      unknown
    > & { default?: Record<string, unknown> };
    const Terminal = (xtermNs.Terminal ?? xtermNs.default?.Terminal) as new (
      opts: object,
    ) => XtermLike;
    const { attachScrollbar } = await import(/* @vite-ignore */ "/src/terminal/scrollbar.ts");

    // `.terminal-host` applies app/src/index.css rules (incl. hiding xterm 6's built-in scrollbar).
    const host = document.createElement("div");
    host.className = "terminal-host";
    host.style.cssText = "position:relative;width:400px;height:200px;";
    document.body.appendChild(host);

    const term = new Terminal({ rows: 6, cols: 40, scrollback: 1000 });
    term.open(host);
    attachScrollbar(host, term as unknown as Parameters<typeof attachScrollbar>[1]);

    const write = (data: string) =>
      new Promise<void>((resolve) => {
        term.write(data, resolve);
      });

    // Fill far past the 6 visible rows so real scrollback exists.
    let s = "";
    for (let i = 0; i < 100; i++) s += `line ${i}\r\n`;
    await write(s);

    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    await frame();
    await frame();

    const overlay = host.querySelector(".termixion-scrollbar") as HTMLElement;
    const scrollable = host.querySelector(".xterm-scrollable-element") as HTMLElement | null;
    const builtinScrollbar = host.querySelector(
      ".xterm-scrollable-element > .scrollbar",
    ) as HTMLElement | null;
    const builtinHidden =
      builtinScrollbar === null || getComputedStyle(builtinScrollbar).display === "none";

    const hiddenAtBottom = overlay.style.display === "none";

    let onScrollFires = 0;
    term.onScroll(() => onScrollFires++);

    const ydispBefore = term.buffer.active.viewportY;
    term.scrollLines(-20);
    await frame();

    const ydispAfter = term.buffer.active.viewportY;
    const visibleAfterScroll = overlay.style.display !== "none";

    // Alt-screen enter must hide the scrollbar even while normal buffer was scrolled back.
    await write("\x1b[?1049h");
    await frame();
    const hiddenOnAltBuffer =
      term.buffer.active.type === "alternate" && overlay.style.display === "none";

    // Leaving alt-screen restores normal buffer; scrolling back to bottom hides the overlay.
    await write("\x1b[?1049l");
    await frame();
    term.scrollToBottom();
    await frame();
    const hiddenAfterReturnToBottom = overlay.style.display === "none";

    term.dispose();
    host.remove();

    return {
      hasScrollableElement: scrollable !== null,
      builtinHidden,
      hiddenAtBottom,
      scrolledBack: ydispAfter < ydispBefore,
      onScrollFires,
      visibleAfterScroll,
      hiddenOnAltBuffer,
      hiddenAfterReturnToBottom,
    };

    interface XtermLike {
      open(el: HTMLElement): void;
      write(data: string, cb?: () => void): void;
      scrollLines(amount: number): void;
      scrollToBottom(): void;
      onScroll(cb: (y: number) => void): { dispose(): void };
      dispose(): void;
      buffer: { active: { viewportY: number; type: string } };
    }
  });

  expect(result.hasScrollableElement).toBe(true);
  expect(result.builtinHidden).toBe(true);
  expect(result.hiddenAtBottom).toBe(true);
  expect(result.scrolledBack).toBe(true);
  expect(result.onScrollFires).toBeGreaterThan(0);
  expect(result.visibleAfterScroll).toBe(true);
  expect(result.hiddenOnAltBuffer).toBe(true);
  expect(result.hiddenAfterReturnToBottom).toBe(true);
});
