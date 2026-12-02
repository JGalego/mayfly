import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pondView, STALE_MS } from "./pond-status.ts";

const NOW = 1_800_000_000_000;
const status = {
  at: NOW - 3000,
  host: "pond.tail1a2b.ts.net",
  checks: [
    { name: "Tailscale", light: "ok", text: "on your tailnet as pond.tail1a2b.ts.net" },
    { name: "Updates", light: "wait", text: "stable, built 2026-12-02 · an update waits for 03:00 UTC" },
  ],
  shell: { keys: ["SHA256:abc me@laptop"], running: true, command: "ssh root@pond.tail1a2b.ts.net" },
  timezone: "Europe/Lisbon",
};

describe("what a Pond says of itself", () => {
  it("is read as the Pond writes it, fresh while it keeps writing", () => {
    const { at: _written, ...shown } = status;
    assert.deepEqual(pondView(JSON.stringify(status), NOW), { ...shown, stale: false });
  });

  it("is stale once the Pond has gone quiet for more than a minute", () => {
    assert.equal(pondView(JSON.stringify({ ...status, at: NOW - STALE_MS }), NOW)?.stale, false);
    assert.equal(pondView(JSON.stringify({ ...status, at: NOW - STALE_MS - 1 }), NOW)?.stale, true);
  });

  it("is nothing when the file is not a status", () => {
    for (const bad of ["", "not json", "null", "[]", "7", "{}", JSON.stringify({ ...status, at: "now" }), JSON.stringify({ ...status, checks: "none" }), JSON.stringify({ ...status, shell: null }), JSON.stringify({ ...status, shell: { keys: [], running: "yes" } })]) {
      assert.equal(pondView(bad, NOW), null, bad.slice(0, 40));
    }
  });

  it("leaves out each part that doesn't fit, and keeps the rest", () => {
    const mixed = {
      ...status,
      checks: [...status.checks, { name: "Odd", light: "purple", text: "no such light" }, { name: 7, light: "ok", text: "x" }, null, { name: "Long", light: "ok", text: "x".repeat(301) }],
      shell: { keys: ["SHA256:abc", 7, "x".repeat(301)], running: false, command: 7 },
      host: 7,
      timezone: ["UTC"],
    };

    assert.deepEqual(pondView(JSON.stringify(mixed), NOW), { checks: status.checks, shell: { keys: ["SHA256:abc"], running: false, command: null }, host: null, timezone: "", stale: false });
  });

  it("takes no more than a few checks and keys", () => {
    const many = { ...status, checks: Array.from({ length: 40 }, (_, n) => ({ name: `Check ${n}`, light: "ok", text: "fine" })), shell: { keys: Array.from({ length: 40 }, (_, n) => `SHA256:${n}`), running: true, command: null } };
    const view = pondView(JSON.stringify(many), NOW);

    assert.equal(view?.checks.length, 12);
    assert.equal(view?.shell.keys.length, 8);
  });
});
