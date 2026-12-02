import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secretsFile } from "./secrets.ts";

const MAIL = { host: "smtp.example.com", port: 465, username: "me@example.com", password: "app-password", from: "me@example.com" };

async function fresh() {
  const path = join(await mkdtemp(join(tmpdir(), "mayfly-secrets-")), "secrets.json");
  return { path, secrets: secretsFile(path) };
}

describe("a Pond's secrets", () => {
  it("keep each key under its endpoint, and forget one without the others", async () => {
    const { secrets } = await fresh();

    await secrets.keys.save("https://api.openai.com/v1", "sk-one");
    await secrets.keys.save("http://ollama.home:11434/v1", "sk-two");
    await secrets.keys.delete("https://api.openai.com/v1");

    assert.equal(await secrets.keys.has("https://api.openai.com/v1"), false);
    assert.equal(await secrets.keys.get("http://ollama.home:11434/v1"), "sk-two");
  });

  it("keep the mail account beside the keys, until it's removed", async () => {
    const { secrets } = await fresh();
    await secrets.keys.save("https://api.openai.com/v1", "sk-one");

    await secrets.mail.save(MAIL);
    assert.deepEqual(await secrets.mail.account(), MAIL);
    await secrets.mail.remove();

    assert.equal(await secrets.mail.account(), undefined);
    assert.equal(await secrets.keys.get("https://api.openai.com/v1"), "sk-one");
  });

  it("keep every change made at once", async () => {
    const { secrets } = await fresh();

    await Promise.all([secrets.keys.save("a", "1"), secrets.keys.save("b", "2"), secrets.mail.save(MAIL)]);

    assert.deepEqual([await secrets.keys.get("a"), await secrets.keys.get("b"), (await secrets.mail.account())?.host], ["1", "2", "smtp.example.com"]);
  });

  it("are a file only Mayfly's user can read", async () => {
    const { path, secrets } = await fresh();

    await secrets.keys.save("a", "1");

    assert.equal((await stat(path)).mode & 0o777, 0o600);
  });
});

describe("secrets from a backup", () => {
  it("come back beside this Pond's own, which win where both have one", async () => {
    const { secrets } = await fresh();
    await secrets.keys.save("https://here", "new-key");

    await secrets.restore({ keys: { "https://here": "old-key", "https://there": "other-key" }, mail: MAIL, backup: { endpoint: "x" } });

    assert.equal(await secrets.keys.get("https://here"), "new-key");
    assert.equal(await secrets.keys.get("https://there"), "other-key");
    assert.deepEqual(await secrets.mail.account(), MAIL);
    assert.equal(await secrets.backup.get(), undefined);
  });
});
