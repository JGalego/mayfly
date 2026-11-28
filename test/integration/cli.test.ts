import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { podman } from "../../src/adapters/podman/cli.ts";
import { RUNTIME_IMAGE } from "./support.ts";

describe("running Podman", () => {
  // Three bytes each, so the 64 KiB chunks of a pipe split some of them.
  it("reads what it prints whole, though characters span the chunks it comes in", async () => {
    const printed = await podman(["run", "--rm", "--entrypoint", "/usr/bin/node", RUNTIME_IMAGE, "--eval", 'process.stdout.write("€".repeat(100000))']);

    assert.equal(printed, "€".repeat(100000));
  });
});
