import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileAddress, modelsIn } from "./repositories.ts";

const COMMIT = "4965cb60b1".padEnd(40, "0");
const SHA = "ab".repeat(32);
const lfs = (path: string, size: number, oid = SHA) => ({ type: "file", path, size: 135, lfs: { oid, size } });

const REPOSITORIES: Record<string, unknown> = {
  "/api/models/ggml-org/SmolLM3-3B-GGUF": { sha: COMMIT, gated: false, cardData: { license: "apache-2.0" } },
  [`/api/models/ggml-org/SmolLM3-3B-GGUF/tree/${COMMIT}?recursive=true`]: [
    { type: "file", path: "README.md", size: 10 },
    lfs("SmolLM3-Q8_0.gguf", 3_280_000_000),
    lfs("SmolLM3-Q4_K_M.gguf", 1_920_000_000),
    lfs("mmproj-SmolLM3-BF16.gguf", 990_000_000),
    lfs("big-00001-of-00002.gguf", 990_000_000),
    { type: "file", path: "tiny.gguf", size: 10 },
    { type: "directory", path: "Q4" },
  ],
  "/api/models/owner/gated": { sha: COMMIT, gated: "manual" },
  "/api/models/owner/empty": { sha: COMMIT, gated: false },
  [`/api/models/owner/empty/tree/${COMMIT}?recursive=true`]: [],
};

describe("a model's repository on Hugging Face", () => {
  const server = createServer((request, response) => {
    const found = REPOSITORIES[request.url ?? ""];
    // As Hugging Face answers for one that isn't there, to someone not signed in.
    response.writeHead(found === undefined ? 401 : 200, { "content-type": "application/json" }).end(JSON.stringify(found ?? { error: "Invalid username or password." }));
  });
  const listening = new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  after(() => server.close());

  it("offers its whole GGUF files, smallest first, each pinned to the commit and checksum, with the licence", async () => {
    const { license, files } = await modelsIn("ggml-org/SmolLM3-3B-GGUF", await listening);

    assert.equal(license, "apache-2.0");
    assert.deepEqual(files, [
      { repo: "ggml-org/SmolLM3-3B-GGUF", revision: COMMIT, path: "SmolLM3-Q4_K_M.gguf", size: 1_920_000_000, sha256: SHA },
      { repo: "ggml-org/SmolLM3-3B-GGUF", revision: COMMIT, path: "SmolLM3-Q8_0.gguf", size: 3_280_000_000, sha256: SHA },
    ]);
  });

  it("that asks people to agree to terms first is left alone", async () => {
    await assert.rejects(modelsIn("owner/gated", await listening), { message: "Mayfly downloads only models open to everyone" });
  });

  it("that isn't there is said to be missing", async () => {
    await assert.rejects(modelsIn("owner/nothing", await listening), { message: "Hugging Face has no open model called `owner/nothing`" });
  });

  it("with no model Mayfly can run says so", async () => {
    await assert.rejects(modelsIn("owner/empty", await listening), { message: "`owner/empty` has no GGUF file Mayfly can run" });
  });

  it("is never asked for by a name that could lead elsewhere", async () => {
    await assert.rejects(modelsIn("../api/whoami-v2", await listening), { name: "ContractViolation" });
  });

  it("gives each file an address at its commit", () => {
    assert.equal(fileAddress({ repo: "owner/model", revision: COMMIT, path: "Q4/model.gguf", size: 1, sha256: SHA }), `https://huggingface.co/owner/model/resolve/${COMMIT}/Q4/model.gguf`);
  });
});
