import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { endpointOf, labelOf, type ModelSetting } from "./settings.ts";

const HOSTED: ModelSetting = { id: "hf", provider: "huggingface", baseUrl: "https://elsewhere.example/v1", model: "Qwen/Qwen3.5-9B" };

describe("a model Hugging Face hosts", () => {
  it("is asked at Hugging Face's router whatever endpoint came with it, so its token goes nowhere else", () => {
    assert.equal(endpointOf(HOSTED), "https://router.huggingface.co/v1");
  });

  it("is called by Hugging Face and its repository", () => {
    assert.equal(labelOf(HOSTED), "Hugging Face · Qwen/Qwen3.5-9B");
  });
});
