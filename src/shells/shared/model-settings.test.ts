import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { modelViews, readModel, removeModel, saveModel, type ModelPorts } from "./model-settings.ts";
import { FIRST_MODELS, type Models, type ModelSetting } from "./settings.ts";

const GROQ: ModelSetting = { id: "groq", provider: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b" };

function ports(models: Models = { ...FIRST_MODELS, models: [...FIRST_MODELS.models, GROQ] }): ModelPorts & { saved(): Models; deleted: string[]; asked: string[] } {
  let current = models;
  const deleted: string[] = [];
  const asked: string[] = [];
  return {
    local: {
      pin: async (repo, path) => {
        asked.push(`pin ${repo} ${path}`);
        if (path === "huge.gguf") throw new Error("`huge.gguf` is too big for this machine's memory");
        return { repo, path, revision: "a".repeat(40), size: 2e9, sha256: path === "other.gguf" ? "c".repeat(64) : "b".repeat(64) };
      },
      download: async (file) => void asked.push(`download ${file.path}`),
      downloading: () => undefined,
      forget: async (file) => void asked.push(`forget ${file.path}`),
    },
    asked,
    settings: { models: () => current, saveModels: async (next) => void (current = next) },
    keys: { has: async () => true, save: async () => {}, delete: async (endpoint) => void deleted.push(endpoint) },
    saved: () => current,
    deleted,
  };
}

describe("a model's key", () => {
  it("is refused with a character no key has, as a copy can bring along, and kept as it was", async () => {
    for (const key of ["sk-\u200bproj", "“sk-proj”", "sk proj"]) {
      const store = ports();

      assert.match((await saveModel(GROQ, key, store)) ?? "", /Paste the key again/, key);
    }
  });

  it("goes once no model uses its endpoint, so a model added there later doesn't use it unasked", async () => {
    const store = ports({ ...FIRST_MODELS, models: [...FIRST_MODELS.models, GROQ, { ...GROQ, id: "groq-2", model: "llama" }] });

    await removeModel("groq", store);
    const kept = [...store.deleted];
    await removeModel("groq-2", store);

    assert.deepEqual([kept, store.deleted], [[], [GROQ.baseUrl]]);
  });

  it("goes when its model moves to another endpoint and none is left on the old one", async () => {
    const store = ports();

    await saveModel({ ...GROQ, baseUrl: "https://api.example.com/v1" }, "", store);

    assert.deepEqual(store.deleted, [GROQ.baseUrl]);
  });
});

describe("a model's name", () => {
  it("is what the page calls the model, and without one the page calls it by its provider and model", async () => {
    const store = ports();

    assert.equal(await saveModel({ ...GROQ, name: "  Groq  " }, "", store), undefined);

    assert.deepEqual((await modelViews(store)).map((model) => model.label), ["OpenAI · gpt-6.2-sol", "Groq"]);
  });

  it("goes when it's cleared, so the model is called by its provider and model again", async () => {
    const store = ports({ ...FIRST_MODELS, models: [...FIRST_MODELS.models, { ...GROQ, name: "Groq" }] });

    await saveModel({ ...GROQ, name: " " }, "", store);

    assert.deepEqual(store.saved().models.find((model) => model.id === "groq"), GROQ);
  });

  it("can't be another model's, whatever its case, so /model always finds the one meant", async () => {
    const store = ports();

    assert.equal(await saveModel({ ...GROQ, name: "openai · GPT-6.2-sol" }, "", store), "Another model is already called `OpenAI · gpt-6.2-sol`");
    assert.deepEqual(store.saved().models.find((model) => model.id === "groq"), GROQ);
  });

  it("can be the model's own, when the model keeps it", async () => {
    const store = ports({ ...FIRST_MODELS, models: [...FIRST_MODELS.models, { ...GROQ, name: "Groq" }] });

    assert.equal(await saveModel({ ...GROQ, name: "Groq", model: "llama-4" }, "", store), undefined);
  });

  it("is short", async () => {
    assert.equal(await saveModel({ ...GROQ, name: "x".repeat(41) }, "", ports()), "Keep the name under 40 characters");
  });

  it("comes from the page as text, or not at all", () => {
    assert.deepEqual(readModel({ ...GROQ, name: "Groq" }), { ...GROQ, name: "Groq" });
    assert.deepEqual(readModel(GROQ), GROQ);
    assert.equal(readModel({ ...GROQ, name: 7 }), undefined);
  });
});

const HERE: ModelSetting = { id: "", provider: "local", baseUrl: "", model: "owner/model" };

describe("a model Mayfly runs itself", () => {
  it("is saved with the file chosen as Mayfly pins it, and starts downloading", async () => {
    const store = ports();

    assert.equal(await saveModel(HERE, "", store, "model.gguf"), undefined);

    assert.deepEqual(store.saved().models.at(-1)?.file, { path: "model.gguf", revision: "a".repeat(40), size: 2e9, sha256: "b".repeat(64) });
    assert.deepEqual(store.asked, ["pin owner/model model.gguf", "download model.gguf"]);
  });

  it("keeps its pin when saved again with the same file, as to rename it", async () => {
    const store = ports();
    await saveModel(HERE, "", store, "model.gguf");
    const id = store.saved().models.at(-1)?.id ?? "";
    store.asked.length = 0;

    await saveModel({ ...HERE, id, name: "Home" }, "", store, "model.gguf");

    assert.deepEqual(store.asked, ["download model.gguf"]);
    assert.equal(store.saved().models.at(-1)?.name, "Home");
  });

  it("removes the file it leaves behind when another is chosen, and its own when removed", async () => {
    const store = ports();
    await saveModel(HERE, "", store, "model.gguf");
    const id = store.saved().models.at(-1)?.id ?? "";
    store.asked.length = 0;

    await saveModel({ ...HERE, id }, "", store, "other.gguf");
    await removeModel(id, store);

    assert.deepEqual(store.asked, ["pin owner/model other.gguf", "forget model.gguf", "download other.gguf", "forget other.gguf"]);
  });

  it("keeps a file two models share until both are gone", async () => {
    const store = ports();
    await saveModel(HERE, "", store, "model.gguf");
    await saveModel({ ...HERE, name: "Again" }, "", store, "model.gguf");
    const [first, second] = store.saved().models.slice(-2);
    store.asked.length = 0;

    await removeModel(first?.id ?? "", store);
    await removeModel(second?.id ?? "", store);

    assert.deepEqual(store.asked, ["forget model.gguf"]);
  });

  it("isn't saved without a file, or with one the machine can't run", async () => {
    const store = ports();

    assert.equal(await saveModel(HERE, "", store), "Choose a file to download");
    assert.equal(await saveModel(HERE, "", store, "huge.gguf"), "`huge.gguf` is too big for this machine's memory");
    assert.equal(store.saved().models.length, 2);
  });

  it("takes no file from the page, which only says which one", () => {
    const sent = { ...HERE, file: { path: "model.gguf", revision: "x", size: 1, sha256: "y" } };

    assert.deepEqual(readModel(sent), HERE);
  });

  it("keeps no key", async () => {
    const store = ports();
    const saved: string[] = [];

    await saveModel(HERE, "hf_secret", { ...store, keys: { ...store.keys, save: async (endpoint) => void saved.push(endpoint) } }, "model.gguf");

    assert.deepEqual(saved, []);
  });
});
