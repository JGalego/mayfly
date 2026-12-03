import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { brandOf } from "./brands.ts";

const compatible = (baseUrl: string) => brandOf({ provider: "openai-compatible", baseUrl });

describe("whose logo a model's card shows", () => {
  it("is its provider's own, a model run here being Hugging Face's", () => {
    assert.deepEqual(
      (["openai", "huggingface", "local"] as const).map((provider) => brandOf({ provider, baseUrl: "" })),
      ["openai", "huggingface", "huggingface"],
    );
  });

  it("for an OpenAI-compatible one, is read off the endpoint's address", () => {
    assert.deepEqual(
      [
        "https://api.groq.com/openai/v1",
        "https://api.anthropic.com/v1/",
        "https://openrouter.ai/api/v1",
        "https://API.Mistral.AI/v1",
        "https://api.together.xyz/v1",
        "https://generativelanguage.googleapis.com/v1beta/openai/",
        "https://mine.openai.azure.com/openai/v1",
        "https://x.endpoints.huggingface.cloud/v1",
        "https://api.openai.com/v1",
        "https://ollama.com/v1",
      ].map(compatible),
      ["groq", "anthropic", "openrouter", "mistral", "together", "gemini", "azure", "huggingface", "openai", "ollama"],
    );
  });

  it("knows Ollama and LM Studio at home by the port each takes", () => {
    assert.deepEqual(["http://localhost:11434/v1", "http://192.168.1.20:11434/v1", "http://127.0.0.1:1234/v1"].map(compatible), ["ollama", "ollama", "lmstudio"]);
  });

  it("is nobody's in particular for an address it doesn't know, however much it looks like one it does", () => {
    for (const url of ["https://models.example.com/v1", "https://api.notgroq.com/v1", "https://groq.com.example.net/v1", "https://example.com/api.anthropic.com", "https://box.ai/v1", "http://localhost:8080/v1", "not an address", ""]) {
      assert.equal(compatible(url), "other", url);
    }
  });
});
