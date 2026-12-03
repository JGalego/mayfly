import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { downloadText, fileChoices, sizeText } from "./model-files.ts";

const FILES = [
  { path: "model-Q2_K.gguf", size: 0.8e9, fits: true },
  { path: "Q4/model-Q4_K_M.gguf", size: 1.92e9, fits: true },
  { path: "model-Q8_0.gguf", size: 3.28e9, fits: true },
  { path: "model-f16.gguf", size: 12.4e9, fits: false },
];

describe("the files a model's repository offers", () => {
  it("each say their size, and which are too big, and the usual shrinking is chosen", () => {
    const { choices, chosen } = fileChoices(FILES);

    assert.deepEqual(choices.map((choice) => [choice.words, choice.off]), [
      ["model-Q2_K · 800 MB", false],
      ["model-Q4_K_M · 1.9 GB", false],
      ["model-Q8_0 · 3.3 GB", false],
      ["model-f16 · 12.4 GB · too big", true],
    ]);
    assert.equal(chosen, "Q4/model-Q4_K_M.gguf");
  });

  it("keep the file the model has chosen", () => {
    assert.equal(fileChoices(FILES, "model-Q8_0.gguf").chosen, "model-Q8_0.gguf");
  });

  it("choose the largest that fits without the usual one, or none when nothing does", () => {
    assert.equal(fileChoices(FILES.filter((file) => !file.path.includes("Q4"))).chosen, "model-Q8_0.gguf");
    assert.equal(fileChoices(FILES.map((file) => ({ ...file, fits: false }))).chosen, "");
  });
});

describe("a model on its way", () => {
  it("says how far it is, never all of it until it is here", () => {
    assert.equal(downloadText({ received: 0, total: 2e9 }), "Downloading 0%");
    assert.equal(downloadText({ received: 999_999_999, total: 2e9 }), "Downloading 49%");
    assert.equal(downloadText({ received: 2e9, total: 2e9 }), "Downloading 99%");
  });

  it("or that it failed", () => {
    assert.equal(downloadText({ problem: "The download ended early" }), "Download failed");
  });

  it("is sized in megabytes below a gigabyte", () => {
    assert.deepEqual([sizeText(110e6), sizeText(5.03e9)], ["110 MB", "5.0 GB"]);
  });
});
