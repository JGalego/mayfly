import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ModelFile } from "../../core/model-file.ts";
import type { ModelHost } from "../../engine/ports.ts";
import { localModels, type Hub } from "./local-models.ts";

const SMALL: ModelFile = { repo: "owner/model", revision: "a".repeat(40), path: "Q4/model-Q4.gguf", size: 2e9, sha256: "b".repeat(64) };
const LARGE: ModelFile = { ...SMALL, path: "model-Q8.gguf", size: 9e9, sha256: "c".repeat(64) };

/** A host whose downloads end when the test says. */
function setUp({ memory = 8e9 } = {}) {
  const asked: string[] = [];
  let tell = (_received: number): void => {};
  let end = (_error?: Error): void => {};
  const host: ModelHost = {
    fetch: (file, url, told, signal) => {
      asked.push(`fetch ${file.path} from ${url}`);
      tell = told;
      return new Promise((resolve, reject) => {
        end = (error) => (error === undefined ? resolve() : reject(error));
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    },
    serve: async (file) => {
      asked.push(`serve ${file.path}`);
      return { baseUrl: "http://127.0.0.1:18090/v1", apiKey: "k" };
    },
    forget: async (file) => void asked.push(`forget ${file.path}`),
    memory: async () => memory,
  };
  const hub: Hub = { models: async () => ({ license: "apache-2.0", files: [SMALL, LARGE] }), address: (file) => `https://hub/${file.path}` };
  const models = localModels(host, hub);
  let changes = 0;
  models.watch(() => changes++);
  return { models, asked, tell: (received: number) => tell(received), end: (error?: Error) => end(error), changes: () => changes };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the models Mayfly runs itself", () => {
  it("offers a repository's files, saying which fit this machine's memory", async () => {
    const { models } = setUp();

    assert.deepEqual(await models.offer("owner/model"), { repo: "owner/model", license: "apache-2.0", files: [{ path: SMALL.path, size: SMALL.size, fits: true }, { path: LARGE.path, size: LARGE.size, fits: false }] });
  });

  it("pins the file chosen, and refuses one too big or not there", async () => {
    const { models } = setUp();

    assert.deepEqual(await models.pin("owner/model", SMALL.path), SMALL);
    await assert.rejects(models.pin("owner/model", LARGE.path), { message: "`model-Q8.gguf` is too big for this machine's memory" });
    await assert.rejects(models.pin("owner/model", "other.gguf"), { message: "`owner/model` has no file `other.gguf`" });
  });

  it("says how far a download is, once however often it is asked for, until the model is here", async () => {
    const { models, asked, tell, end, changes } = setUp();

    const first = models.download(SMALL);
    void models.download(SMALL);
    tell(5e8);
    const during = models.downloading(SMALL);
    end();
    await first;

    assert.deepEqual(asked, ["fetch Q4/model-Q4.gguf from https://hub/Q4/model-Q4.gguf"]);
    assert.deepEqual(during, { received: 5e8, total: 2e9 });
    assert.equal(models.downloading(SMALL), undefined);
    assert.ok(changes() >= 2);
  });

  it("keeps why a download failed, until it's tried again", async () => {
    const { models, end } = setUp();

    const download = models.download(SMALL);
    end(new Error("The download ended early"));
    await download;

    assert.deepEqual(models.downloading(SMALL), { problem: "The download ended early" });
    void models.download(SMALL);
    assert.deepEqual(models.downloading(SMALL), { received: 0, total: 2e9 });
  });

  it("makes sure a model is here before running it", async () => {
    const { models, asked, end } = setUp();

    const served = models.serve(SMALL);
    await settled();
    end();

    assert.equal((await served).apiKey, "k");
    assert.deepEqual(asked.map((line) => line.split(" ")[0]), ["fetch", "serve"]);
  });

  it("doesn't keep a request waiting on a download well under way", async () => {
    const { models, tell } = setUp();
    void models.download(SMALL);
    tell(5e8);

    await assert.rejects(models.serve(SMALL), { message: "`model-Q4.gguf` is still downloading" });
  });

  it("says why when the model can't be had", async () => {
    const { models, end } = setUp();

    const served = models.serve(SMALL);
    await settled();
    end(new Error("The server answered 404"));

    await assert.rejects(served, { message: "`model-Q4.gguf` didn't download: The server answered 404" });
  });

  it("stops waiting for a model when the request is stopped, and carries on downloading", async () => {
    const { models } = setUp();
    const stop = new AbortController();

    const served = models.serve(SMALL, stop.signal);
    await settled();
    stop.abort(new Error("Stopped"));

    await assert.rejects(served, { message: "Stopped" });
    assert.deepEqual(models.downloading(SMALL), { received: 0, total: 2e9 });
  });

  it("stops a model's download when it's forgotten, and removes what came", async () => {
    const { models, asked } = setUp();
    void models.download(SMALL);

    await models.forget(SMALL);

    assert.equal(models.downloading(SMALL), undefined);
    assert.equal(asked.at(-1), "forget Q4/model-Q4.gguf");
  });
});
