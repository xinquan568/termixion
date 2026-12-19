// SPDX-License-Identifier: ISC
// Copyright (c) 2026 Eric Y. Liu
//
// trmx-342 (test-first): pure settings glue for `terminal.renderer` ("webgl" | "dom").
import { describe, it, expect } from "vitest";
import { freshSettingsStore } from "../test/settingsRuntime";
import { rendererSetting, rendererSettingChange } from "./rendererSettings";

describe("rendererSettings (trmx-342)", () => {
  it("reads the persisted terminal.renderer (defaults to webgl)", () => {
    const store = freshSettingsStore();
    expect(rendererSetting(store)).toBe("webgl");
    store.set("terminal.renderer", "dom");
    expect(rendererSetting(store)).toBe("dom");
  });

  it("extracts valid terminal.renderer changes and ignores unrelated or invalid payloads", () => {
    expect(rendererSettingChange({ key: "terminal.renderer", value: "dom" })).toBe("dom");
    expect(rendererSettingChange({ key: "terminal.renderer", value: "webgl" })).toBe("webgl");
    expect(rendererSettingChange({ key: "terminal.renderer", value: "canvas" })).toBeNull();
    expect(rendererSettingChange({ key: "terminal.renderer", value: 123 })).toBeNull();
    expect(rendererSettingChange({ key: "terminal.cursorStyle", value: "dom" })).toBeNull();
    expect(rendererSettingChange(null)).toBeNull();
    expect(rendererSettingChange("dom")).toBeNull();
  });
});
