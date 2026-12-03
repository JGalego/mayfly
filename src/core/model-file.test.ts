import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileName, fitsOn, isModelPath, memoryNeeded, modelVolumeName, parseModelFile } from "./model-file.ts";

const GB = 1e9;
const FILE = { repo: "ggml-org/SmolLM3-3B-GGUF", revision: "4965cb60b1".padEnd(40, "0"), path: "SmolLM3-Q4_K_M.gguf", size: 1.92 * GB, sha256: "ab".repeat(32) };

describe("a model's file", () => {
  it("is a repository, a revision by its commit, a path, a size and a checksum", () => {
    assert.deepEqual(parseModelFile({ ...FILE, extra: "dropped" }), FILE);
  });

  it("is refused with any part that could name something else", () => {
    const wrong = [
      { repo: "ggml-org" },
      { repo: "../x" },
      { repo: "a/b?c=d" },
      { revision: "main" },
      { path: "../model.gguf" },
      { path: "model.bin" },
      { path: "a b.gguf" },
      { size: 0 },
      { size: 1.5 },
      { sha256: "abc" },
    ];

    for (const part of wrong) assert.throws(() => parseModelFile({ ...FILE, ...part }), { name: "ContractViolation" }, JSON.stringify(part));
  });

  it("keeps its volume by its contents, under a prefix no app's name can make", () => {
    assert.equal(modelVolumeName(FILE), `mayfly.model-${"ab".repeat(8)}`);
  });
});

describe("which files in a repository Mayfly can run", () => {
  it("are whole models in one GGUF file", () => {
    assert.ok(isModelPath("SmolLM3-Q4_K_M.gguf"));
    assert.ok(isModelPath("Q4/model-Q4_K_M.gguf"));
    for (const path of ["mmproj-model-BF16.gguf", "mtp-model-Q8_0.gguf", "model-00001-of-00003.gguf", "model.safetensors", "README.md"]) assert.ok(!isModelPath(path), path);
  });
});

describe("the memory a model takes", () => {
  it("is its file's size, and room to think that grows with the model, to a limit", () => {
    assert.equal(memoryNeeded(0.2 * GB), 0.8 * GB);
    assert.equal(memoryNeeded(2 * GB), 3.5 * GB);
    assert.equal(memoryNeeded(10 * GB), 12 * GB);
  });

  it("must fit beside what the machine and the apps keep for themselves", () => {
    assert.ok(fitsOn(1.9 * GB, 8 * GB));
    assert.ok(!fitsOn(5 * GB, 8 * GB));
    assert.ok(fitsOn(5 * GB, 16 * GB));
    assert.ok(!fitsOn(1.9 * GB, 4 * GB));
  });
});

describe("what people call a model's file", () => {
  it("is its name, without its folder or its kind", () => {
    assert.equal(fileName("Q4/model-Q4_K_M.gguf"), "model-Q4_K_M");
  });
});
