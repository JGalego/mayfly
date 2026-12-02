import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AlertPorts, BackupPorts } from "../shared/pond-status.ts";
import { helperFolders, pondHelper as helper } from "./helper.ts";

const QUICK = { timeoutMs: 600, everyMs: 10 };
const NO_BACKUPS: BackupPorts = { status: async () => ({ configured: false, endpoint: null, bucket: null, running: false, last: null }), save: async () => undefined, now: async () => undefined, remove: async () => undefined, restore: async () => undefined };
const NO_ALERTS: AlertPorts = { view: async () => ({ key: "", on: [] }), on: async () => undefined, off: async () => undefined };
const pondHelper = (folders: ReturnType<typeof helperFolders>, patience = QUICK) => helper({ backup: NO_BACKUPS, alerts: NO_ALERTS }, folders, patience);
let root: string;
let folders: ReturnType<typeof helperFolders>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pond-helper-"));
  folders = { ask: join(root, "ask"), run: join(root, "run") };
  for (const folder of [join(folders.ask, "staging"), join(folders.ask, "requests"), join(folders.run, "results")]) mkdirSync(folder, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true }));

/** Stands in for the Pond's root helper: takes what is in requests, removes it, and answers with what the test says. */
function helperAnswers(answer: (request: { id: string; action: string; keys?: unknown }) => object | undefined): { stop(): void; taken: object[] } {
  const taken: object[] = [];
  const timer = setInterval(() => {
    for (const file of readdirSync(join(folders.ask, "requests"))) {
      const path = join(folders.ask, "requests", file);
      const request = JSON.parse(readFileSync(path, "utf8")) as { id: string; action: string };
      rmSync(path);
      taken.push({ file, ...request });
      const said = answer(request);
      if (said !== undefined) writeFileSync(join(folders.run, "results", file), JSON.stringify({ ...said, id: request.id, at: Date.now() }));
    }
  }, 5);
  return { stop: () => clearInterval(timer), taken };
}

describe("what Mayfly asks of a Pond's root helper", () => {
  it("leaves a request in its own file, and is done when the helper says so", async () => {
    const helper = helperAnswers(() => ({ ok: true }));
    const pond = pondHelper(folders, QUICK);

    assert.equal(await pond.shell("ssh-ed25519 AAAA me"), undefined);
    assert.equal(await pond.shell(null), undefined);
    assert.equal(await pond.update(), undefined);
    assert.equal(await pond.power("restart"), undefined);
    assert.equal(await pond.power("shutdown"), undefined);
    helper.stop();

    assert.deepEqual(
      helper.taken.map(({ file, action, keys }: { file?: string; action?: string; keys?: string }) => [file, action, keys]),
      [["shell.json", "enable", "ssh-ed25519 AAAA me"], ["shell.json", "disable", undefined], ["update.json", "now", undefined], ["power.json", "restart", undefined], ["power.json", "shutdown", undefined]],
    );
    assert.deepEqual(readdirSync(join(folders.ask, "staging")), []);
  });

  it("says what stood in the way, in the helper's words", async () => {
    const helper = helperAnswers(() => ({ ok: false, problem: "That is not a public key" }));

    assert.equal(await pondHelper(folders, QUICK).shell("hello"), "That is not a public key");
    helper.stop();
  });

  it("says so when the helper does not answer, or an answer is for another request", async () => {
    writeFileSync(join(folders.run, "results", "update.json"), JSON.stringify({ id: "an-earlier-request", ok: true, at: 1 }));

    assert.equal(await pondHelper(folders, QUICK).update(), "The Pond did not answer");
  });

  it("says a Pond of an older image can't do it yet, when its folders are not there", async () => {
    const pond = pondHelper({ ask: join(root, "no-ask"), run: join(root, "no-run") }, QUICK);

    assert.equal(await pond.shell(null), "This Pond can't do that yet");
    assert.equal(await pond.status(), null);
  });

  it("reads the Pond's status, and nothing when there is none", async () => {
    const pond = pondHelper(folders, QUICK);
    assert.equal(await pond.status(), null);

    writeFileSync(join(folders.run, "status.json"), JSON.stringify({ at: Date.now(), host: null, checks: [], shell: { keys: [], running: false, command: null }, timezone: "UTC" }));
    assert.deepEqual(await pond.status(), { checks: [], shell: { keys: [], running: false, command: null }, host: null, timezone: "UTC", stale: false });
  });
});
