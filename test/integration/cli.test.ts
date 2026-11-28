import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { podman } from "../../src/adapters/podman/cli.ts";
import { RUNTIME_IMAGE } from "./support.ts";

describe("running Podman", () => {
  // Three bytes each, so the 64 KiB chunks of a pipe split some of them.
  it("reads what it prints whole, though characters span the chunks it comes in", async () => {
    const printed = await podman(["run", "--rm", "--entrypoint", "/usr/bin/node", RUNTIME_IMAGE, "--eval", 'process.stdout.write("€".repeat(100000))']);

    assert.equal(printed, "€".repeat(100000));
  });

  it("stops waiting for a command that takes too long, and says so", async () => {
    const container = "mayfly-too-long";
    await assert.rejects(podman(["run", "--rm", "--name", container, "--entrypoint", "/usr/bin/node", RUNTIME_IMAGE, "--eval", "setTimeout(() => {}, 60000)"], "", 2000), /Podman stopped answering/);
    spawnSync("podman", ["rm", "--force", "--time", "0", container]);
  });
});
