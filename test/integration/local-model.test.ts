import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileAddress } from "../../src/adapters/huggingface/repositories.ts";
import { openAiCompatibleModel } from "../../src/adapters/openai-compatible/openai-compatible-model.ts";
import { podmanModels } from "../../src/adapters/podman/podman-models.ts";
import { modelVolumeName, type ModelFile } from "../../src/core/model-file.ts";
import type { Served } from "../../src/engine/ports.ts";
import { RUNTIME_IMAGE } from "./support.ts";

// The smallest model with a chat template that Hugging Face has, pinned, as Mayfly pins any: 105 MB.
const TINY: ModelFile = {
  repo: "bartowski/SmolLM2-135M-Instruct-GGUF",
  revision: "09816acd5d99df7be770d85ea30822623dab342c",
  path: "SmolLM2-135M-Instruct-Q4_K_M.gguf",
  size: 105454432,
  sha256: "2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d",
};

const host = podmanModels(RUNTIME_IMAGE);
after(() => host.forget(TINY));

describe("a model Mayfly runs itself, on Podman, from Hugging Face", () => {
  const received: number[] = [];
  let started: Served | undefined;
  // So a model that didn't start fails the tests after it, instead of letting them ask somewhere else.
  const running = (): Served => started ?? assert.fail("the model didn't start");

  it("is downloaded onto its volume, saying how far it is", async () => {
    await host.fetch(TINY, fileAddress(TINY), (bytes) => received.push(bytes), new AbortController().signal);

    assert.equal(received.at(-1), TINY.size);
    assert.equal(spawnSync("podman", ["volume", "exists", modelVolumeName(TINY)]).status, 0);
  });

  it("is there to run without being downloaded again", async () => {
    const again: number[] = [];

    await host.fetch(TINY, "http://nowhere.invalid/model.gguf", (bytes) => again.push(bytes), new AbortController().signal);

    assert.deepEqual(again, [TINY.size]);
  });

  it("runs, and answers only to whoever has its key", async () => {
    started = await host.serve(TINY);

    assert.equal((await ask(started.baseUrl, "wrong", 1)).status, 401);
    assert.equal((await ask(started.baseUrl, started.apiKey, 1)).status, 200);
  });

  it("keeps a reply to the length Mayfly asks for, and says what it cost", async () => {
    const reply = (await (await ask(running().baseUrl, running().apiKey, 5)).json()) as { usage: { completion_tokens: number; prompt_tokens: number } };

    assert.ok(reply.usage.completion_tokens <= 5, JSON.stringify(reply.usage));
    assert.ok(reply.usage.prompt_tokens > 0);
  });

  it("streams a reply to Mayfly as it writes it", async () => {
    const stop = new AbortController();
    const pieces: string[] = [];
    // Stopped at the first piece: a model this small may go on for as long as it is let.
    const listener = { text: (piece: string) => void (pieces.push(piece), stop.abort()) };

    await openAiCompatibleModel({ ...running(), model: TINY.repo })
      .complete("Be brief.", [{ role: "user", content: "Say hello." }], listener, stop.signal)
      .catch((error: unknown) => assert.ok(stop.signal.aborted, String(error)));

    assert.ok(pieces.length > 0);
  });

  it("keeps running when asked for again", async () => {
    assert.deepEqual(await host.serve(TINY), running());
  });

  it("is hardened like everything else Mayfly runs, apart from the apps' network", () => {
    const inspected = spawnSync("podman", ["inspect", "--format", "{{.Config.User}} {{.HostConfig.ReadonlyRootfs}} {{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}", "mayfly.model-llama"], { encoding: "utf8" }).stdout.trim();

    assert.match(inspected, /^65534:65534 true/);
    assert.doesNotMatch(inspected, / mayfly( |$)/);
  });

  it("goes with its file when forgotten", async () => {
    await host.forget(TINY);

    assert.notEqual(spawnSync("podman", ["volume", "exists", modelVolumeName(TINY)]).status, 0);
    assert.notEqual(spawnSync("podman", ["pod", "exists", "mayfly.model"]).status, 0);
  });
});

function ask(baseUrl: string, key: string, tokens: number): Promise<Response> {
  const body = { model: TINY.repo, max_completion_tokens: tokens, messages: [{ role: "user", content: "Say hello." }] };
  return fetch(`${baseUrl}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
}
