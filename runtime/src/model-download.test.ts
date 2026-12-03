import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download } from "./model-download.ts";

const MODEL = Buffer.from("GGUF".repeat(1000));
const SHA256 = createHash("sha256").update(MODEL).digest("hex");

describe("downloading a model's file", () => {
  const ranges: (string | undefined)[] = [];
  let body = MODEL;
  let resumes = true;
  let status = 200;
  const server = createServer((request, response) => {
    ranges.push(request.headers.range);
    if (status !== 200) return void response.writeHead(status).end("no");
    const from = resumes ? Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0) : 0;
    response.writeHead(from > 0 ? 206 : 200).end(body.subarray(from));
  });
  const listening = new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/model.gguf`)));
  const folders: string[] = [];
  after(async () => {
    server.close();
    for (const folder of folders) await rm(folder, { recursive: true });
  });

  async function setUp(): Promise<{ folder: string; wanted: { url: string; folder: string; size: number; sha256: string } }> {
    const folder = await mkdtemp(join(tmpdir(), "model-"));
    folders.push(folder);
    [body, resumes, status] = [MODEL, true, 200];
    ranges.length = 0;
    return { folder, wanted: { url: await listening, folder, size: MODEL.length, sha256: SHA256 } };
  }

  it("puts the file in place once whole and as its checksum says, telling how far it is", async () => {
    const { folder, wanted } = await setUp();
    const told: number[] = [];

    await download(wanted, (received) => told.push(received));

    assert.deepEqual(await readdir(folder), ["model.gguf"]);
    assert.deepEqual(await readFile(join(folder, "model.gguf")), MODEL);
    assert.equal(told.at(-1), MODEL.length);
  });

  it("asks for nothing when the file is already there", async () => {
    const { wanted } = await setUp();
    await download(wanted);
    ranges.length = 0;

    await download(wanted);

    assert.deepEqual(ranges, []);
  });

  it("carries on from what a download cut short left", async () => {
    const { folder, wanted } = await setUp();
    await writeFile(join(folder, "model.gguf.part"), MODEL.subarray(0, 100));

    await download(wanted);

    assert.deepEqual(ranges, ["bytes=100-"]);
    assert.deepEqual(await readFile(join(folder, "model.gguf")), MODEL);
  });

  it("starts over when the server doesn't carry on", async () => {
    const { folder, wanted } = await setUp();
    await writeFile(join(folder, "model.gguf.part"), MODEL.subarray(0, 100));
    resumes = false;

    await download(wanted);

    assert.deepEqual(await readFile(join(folder, "model.gguf")), MODEL);
  });

  it("keeps nothing of a file that isn't the one asked for", async () => {
    const { folder, wanted } = await setUp();
    body = Buffer.from("XXXX".repeat(1000));

    await assert.rejects(download(wanted), { message: "The file doesn't match its checksum" });

    assert.deepEqual(await readdir(folder), []);
  });

  it("stops at more bytes than the file has", async () => {
    const { folder, wanted } = await setUp();
    body = Buffer.concat([MODEL, MODEL]);

    await assert.rejects(download(wanted), { message: "The file is longer than it should be" });

    assert.deepEqual(await readdir(folder), []);
  });

  it("keeps what arrived of a file that ended early, to carry on from", async () => {
    const { folder, wanted } = await setUp();
    body = MODEL.subarray(0, 300);

    await assert.rejects(download(wanted), { message: "The download ended early" });

    assert.deepEqual(await readdir(folder), ["model.gguf.part"]);
  });

  it("says what the server answered when it refuses", async () => {
    const { wanted } = await setUp();
    status = 404;

    await assert.rejects(download(wanted), { message: "The server answered 404" });
  });
});
