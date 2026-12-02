import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { alertsShown, pushSupport } from "./alerts-view.ts";

const usual = { support: "yes", blocked: false, ready: true, on: false, wanted: undefined, failed: false } as const;

describe("the Pond's alerts on a device", () => {
  it("offer to turn on, or off where they are on, and wait for the Pond and the browser first", () => {
    assert.deepEqual(alertsShown(usual), { note: null, button: "on" });
    assert.deepEqual(alertsShown({ ...usual, on: true }), { note: null, button: "off" });
    assert.deepEqual(alertsShown({ ...usual, ready: false }), { note: null, button: null });
  });

  it("show what is under way until it's done", () => {
    assert.equal(alertsShown({ ...usual, wanted: true }).button, "turning-on");
    assert.equal(alertsShown({ ...usual, on: true, wanted: false }).button, "turning-off");
  });

  it("say why a device can't have them, with no button", () => {
    assert.deepEqual(alertsShown({ ...usual, support: "home-screen" }), { note: "Add Mayfly to the Home Screen to turn them on", button: null });
    assert.deepEqual(alertsShown({ ...usual, support: "no" }), { note: "This browser can't show alerts", button: null });
    assert.deepEqual(alertsShown({ ...usual, blocked: true }), { note: "Allow notifications for Mayfly in this device's settings", button: null });
    assert.deepEqual(alertsShown({ ...usual, failed: true }), { note: "This browser didn't turn alerts on", button: "on" });
  });

  it("need an iPhone or iPad to have Mayfly on the Home Screen, where Safari shows notifications", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
    const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

    assert.equal(pushSupport({ push: true, userAgent: iphone, touches: 5, standalone: true }), "yes");
    assert.equal(pushSupport({ push: false, userAgent: iphone, touches: 5, standalone: false }), "home-screen");
    assert.equal(pushSupport({ push: false, userAgent: ipad, touches: 5, standalone: false }), "home-screen");
    assert.equal(pushSupport({ push: false, userAgent: ipad, touches: 0, standalone: false }), "no");
    assert.equal(pushSupport({ push: false, userAgent: iphone, touches: 5, standalone: true }), "no");
  });
});
