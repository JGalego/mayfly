import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { carries } from "./home-screen.ts";

const NOW = 1_800_000_000_000;
const kept = (at: number) => JSON.stringify({ code: "abc", at });

describe("the Home Screen code in the page's address", () => {
  it("is good while it's the one last taken and fresh", () => {
    assert.equal(carries("abc", kept(NOW - 60_000), NOW), true);
  });

  it("is taken again once stale, or when the address has none or another", () => {
    assert.equal(carries("abc", kept(NOW - 31 * 60_000), NOW), false);
    assert.equal(carries(null, kept(NOW), NOW), false);
    assert.equal(carries("old", kept(NOW), NOW), false);
    assert.equal(carries("abc", null, NOW), false);
  });
});
