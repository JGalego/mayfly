import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { endpointOf, fileOf, labelOf, needsKey, type ModelSetting } from "./settings.ts";

const HOSTED: ModelSetting = { id: "hf", provider: "huggingface", baseUrl: "https://elsewhere.example/v1", model: "Qwen/Qwen3.5-9B" };

describe("a model Hugging Face hosts", () => {
  it("is asked at Hugging Face's router whatever endpoint came with it, so its token goes nowhere else", () => {
    assert.equal(endpointOf(HOSTED), "https://router.huggingface.co/v1");
  });

  it("is called by Hugging Face and its repository", () => {
    assert.equal(labelOf(HOSTED), "Hugging Face · Qwen/Qwen3.5-9B");
  });
});

const HERE: ModelSetting = { id: "here", provider: "local", baseUrl: "", model: "owner/model", file: { revision: "a".repeat(40), path: "Q4/model-Q4_K_M.gguf", size: 2e9, sha256: "b".repeat(64) } };

describe("a model Mayfly runs itself", () => {
  it("is called by its file, and who provides it is this machine", () => {
    assert.equal(labelOf(HERE), "Local · model-Q4_K_M");
  });

  it("is one file of its repository", () => {
    assert.deepEqual(fileOf(HERE), { repo: "owner/model", ...HERE.file });
    assert.equal(fileOf(HOSTED), undefined);
  });

  it("needs no key, as the others from Hugging Face and OpenAI do", () => {
    assert.deepEqual([HERE, HOSTED].map(needsKey), [false, true]);
  });
});
