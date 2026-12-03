import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { imagesFile, PINNED_IMAGES } from "./images.ts";

describe("the images a Pond pulls before it switches to this Mayfly", () => {
  it("are each pinned by digest, to a registry and a name, and listed once", () => {
    assert.equal(PINNED_IMAGES.length, 4);
    for (const image of PINNED_IMAGES) assert.match(image, /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)+(?::[\w.-]+)?@sha256:[0-9a-f]{64}$/, image);
    assert.equal(new Set(PINNED_IMAGES).size, PINNED_IMAGES.length);
  });

  it("are written as a JSON list a line each", () => {
    const text = imagesFile(["a.io/x@sha256:" + "0".repeat(64), "b.io/y:1@sha256:" + "1".repeat(64)]);

    assert.deepEqual(JSON.parse(text), ["a.io/x@sha256:" + "0".repeat(64), "b.io/y:1@sha256:" + "1".repeat(64)]);
    assert.equal(text.split("\n").length, 5);
    assert.ok(text.endsWith("]\n"));
  });
});
