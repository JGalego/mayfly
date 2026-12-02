import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PondView } from "../shared/pond-status.ts";
import { appTroubles, pondTroubles } from "./troubles.ts";

const view: PondView = {
  checks: [
    { name: "Tailscale", light: "wait", text: "Key expires in 40 days." },
    { name: "Disk", light: "bad", text: "3% free." },
    { name: "Mayfly", light: "ok", text: "Answering." },
  ],
  shell: { keys: [], running: false, command: null },
  host: null,
  timezone: "UTC",
  stale: false,
};

describe("what a Pond alerts of", () => {
  it("is each part of it whose light says it isn't well, and not one that is only waiting", async () => {
    assert.deepEqual(await pondTroubles(async () => view), [{ id: "Disk", title: "Disk", text: "3% free." }]);
  });

  it("can't be told from a Pond that has said nothing, or nothing for a while", async () => {
    assert.equal(await pondTroubles(async () => null), null);
    assert.equal(await pondTroubles(async () => ({ ...view, stale: true })), null);
  });

  it("is each app that should be running and isn't", async () => {
    assert.deepEqual(await appTroubles({ stopped: async () => ["lunch-split"] }), [{ id: "lunch-split", title: "lunch-split", text: "This app isn't running." }]);
  });
});
