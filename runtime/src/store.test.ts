import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { kindsFrom } from "./records.ts";
import { checkStore, copyStore, exportStore, importStore, openStore } from "./store.ts";

const folder = mkdtempSync(join(tmpdir(), "mayfly-store-"));
let files = 0;
const newFile = () => join(folder, `${++files}.db`);
after(() => rmSync(folder, { recursive: true, force: true }));

const v1 = kindsFrom({ "task:": { title: "string", done: "boolean" }, "note:": { text: "string" } });
const v2 = kindsFrom({ "task:": { title: "string", done: "boolean", tags: "string[]?" }, "note:": { text: "string" } });

describe("an app's store", () => {
  it("keeps a record by its key, and has none for a key it never kept", () => {
    const store = openStore(newFile(), v1);

    store.set("task:1", { title: "Buy milk", done: false });

    assert.deepEqual(store.get("task:1"), { title: "Buy milk", done: false });
    assert.equal(store.get("task:2"), undefined);
  });

  it("keeps records across restarts", () => {
    const file = newFile();
    openStore(file, v1).set("note:1", { text: "hello" });

    assert.deepEqual(openStore(file, v1).get("note:1"), { text: "hello" });
  });

  it("lists the records under a prefix in key order, such as one person's", () => {
    const store = openStore(newFile(), v1);
    store.set("note:bo@example.com:1", { text: "b" });
    store.set("note:ana@example.com:2", { text: "a2" });
    store.set("note:ana@example.com:1", { text: "a1" });
    store.set("task:1", { title: "t", done: true });

    assert.deepEqual(store.list("note:ana@example.com:"), [
      { key: "note:ana@example.com:1", value: { text: "a1" } },
      { key: "note:ana@example.com:2", value: { text: "a2" } },
    ]);
    assert.equal(store.list("note:").length, 3);
  });

  it("deletes a record", () => {
    const store = openStore(newFile(), v1);
    store.set("task:1", { title: "t", done: true });

    store.delete("task:1");

    assert.equal(store.get("task:1"), undefined);
  });

  it("refuses a record that doesn't fit its kind, and keys of no declared kind", () => {
    const store = openStore(newFile(), v1);

    assert.throws(() => store.set("task:1", { title: "t" }), /`task:` records need `done` as boolean but this one has none/);
    assert.throws(() => store.set("event:1", { title: "t" }), /`event:1` belongs to no kind in `records` so declare its prefix there/);
    assert.throws(() => store.get("event:1"), /declare its prefix/);
    assert.throws(() => store.list("ev"), /List records by a prefix in `records` such as `task:`/);
  });

  it("says an app that declares no records has to before it keeps any", () => {
    const store = openStore(join(folder, "never", "opened.db"), []);

    assert.throws(() => store.get("task:1"), /`task:1` belongs to no kind in `records`/);
  });

  it("refuses a record over 1 MiB", () => {
    const store = openStore(newFile(), v1);

    assert.throws(() => store.set("note:1", { text: "x".repeat(1024 * 1024) }), /A record can be at most 1 MiB/);
  });

  it("waits for a copy that's reading the file rather than failing the app's write", async () => {
    const file = newFile();
    const store = openStore(file, v1);
    store.set("task:1", { title: "a", done: false });
    const copy = await holding(file, "BEGIN; SELECT * FROM records", 300);

    store.set("task:2", { title: "b", done: true });

    await copy.ended;
    assert.equal(store.list("task:").length, 2);
  });

  // After an undo, the older version writes records that a newer one gave more fields.
  it("keeps the fields a version doesn't declare when it changes a record, and shows it only the ones it does", () => {
    const file = newFile();
    openStore(file, v2).set("task:1", { title: "t", done: false, tags: ["home"] });
    const older = openStore(file, v1);

    assert.deepEqual(older.get("task:1"), { title: "t", done: false });
    older.set("task:1", { ...older.get("task:1"), done: true });

    assert.deepEqual(openStore(file, v2).get("task:1"), { title: "t", done: true, tags: ["home"] });
  });
});

describe("checking an app's stored records against a version", () => {
  it("counts the records of each declared kind that don't fit, by field, and leaves kinds it doesn't declare alone", () => {
    const file = newFile();
    const store = openStore(file, v1);
    store.set("task:1", { title: "a", done: false });
    store.set("task:2", { title: "b", done: true });
    store.set("note:1", { text: "n" });
    const next = kindsFrom({ "task:": { title: "string", done: "boolean", due: "string", priority: "number?" } });

    assert.deepEqual(checkStore(file, next), {
      kinds: ["task:"],
      misfits: [{ kind: "task:", field: "due", expected: "string", found: "missing", records: 2 }],
    });
  });

  it("finds nothing to check before the app keeps anything", () => {
    assert.deepEqual(checkStore(join(folder, "none.db"), v1), { kinds: ["task:", "note:"], misfits: [] });
  });
});

describe("copying an app's store", () => {
  it("copies every record, as a trial, a rename or a backup needs", () => {
    const from = newFile();
    const to = newFile();
    openStore(from, v1).set("task:1", { title: "a", done: false });

    copyStore(from, to);

    assert.deepEqual(openStore(to, v1).list("task:"), [{ key: "task:1", value: { title: "a", done: false } }]);
  });

  it("waits for the app to finish writing rather than failing", async () => {
    const from = newFile();
    openStore(from, v1).set("task:1", { title: "a", done: false });
    const write = await holding(from, `BEGIN EXCLUSIVE; INSERT INTO records VALUES ('task:2', '{"title":"b","done":true}')`, 300);

    copyStore(from, newFile());

    await write.ended;
  });

  it("copies a store whose last write was cut short, once the app has opened it", () => {
    const from = newFile();
    openStore(from, v1).set("task:1", { title: "a", done: false });
    cutShort(from);

    openStore(from, v1);
    const to = newFile();
    copyStore(from, to);

    assert.equal(openStore(to, v1).list("task:").length, 1);
  });

  it("copies nothing from an app that never kept anything, leaving none of the records it replaces", () => {
    const to = newFile();
    openStore(to, v1).set("task:9", { title: "old", done: true });

    copyStore(join(folder, "none.db"), to);

    assert.equal(existsSync(to), false);
  });

  it("replaces every record of a store that has some, as a restore needs", () => {
    const from = newFile();
    const to = newFile();
    openStore(from, v1).set("task:1", { title: "a", done: false });
    openStore(to, v1).set("task:9", { title: "old", done: true });

    copyStore(from, to);

    assert.deepEqual(openStore(to, v1).list("task:"), [{ key: "task:1", value: { title: "a", done: false } }]);
  });

  it("leaves the store it would replace as it was when the copy fails", () => {
    const from = newFile();
    const to = newFile();
    writeFileSync(from, "not a store");
    openStore(to, v1).set("task:9", { title: "old", done: true });

    assert.throws(() => copyStore(from, to));

    assert.deepEqual(openStore(to, v1).list("task:"), [{ key: "task:9", value: { title: "old", done: true } }]);
  });

  it("keeps a write cut short in the store it replaces out of the copy", () => {
    const from = newFile();
    const to = newFile();
    openStore(from, v1).set("task:1", { title: "a", done: false });
    openStore(to, v1).set("task:9", { title: "old", done: true });
    cutShort(to);

    copyStore(from, to);

    assert.deepEqual(openStore(to, v1).list("task:"), [{ key: "task:1", value: { title: "a", done: false } }]);
    assert.equal(existsSync(`${to}-journal`), false);
  });
});

describe("exporting an app's store", () => {
  it("writes every record as JSON by key, with the fields no version declares now", () => {
    const file = newFile();
    openStore(file, v2).set("task:1", { title: "t", done: false, tags: ["home"] });
    openStore(file, v1).set("note:1", { text: "n" });
    let written = "";

    exportStore(file, (chunk) => (written += chunk));

    assert.deepEqual(JSON.parse(written), { "note:1": { text: "n" }, "task:1": { title: "t", done: false, tags: ["home"] } });
  });

  it("writes an empty object for an app that never kept anything", () => {
    let written = "";

    exportStore(join(folder, "none.db"), (chunk) => (written += chunk));

    assert.deepEqual(JSON.parse(written), {});
  });
});

describe("importing an app's records", () => {
  const exported = (file: string) => {
    let written = "";
    exportStore(file, (chunk) => (written += chunk));
    return written;
  };
  const lines = (text: string) => text.split("\n");

  it("puts back every record of an export, as the app that kept them reads them", async () => {
    const from = newFile();
    const store = openStore(from, v2);
    store.set("task:1", { title: "t, with a comma", done: false, tags: ["a\nb"] });
    store.set("note:ana@example.com:1", { text: "n" });
    const to = newFile();

    await importStore(to, lines(exported(from)));

    assert.deepEqual(JSON.parse(exported(to)), JSON.parse(exported(from)));
    assert.deepEqual(openStore(to, v2).get("task:1"), { title: "t, with a comma", done: false, tags: ["a\nb"] });
  });

  it("replaces what a store held, and keeps none for an export with none", async () => {
    const to = newFile();
    openStore(to, v1).set("note:old", { text: "old" });
    const from = newFile();
    openStore(from, v1).set("note:new", { text: "new" });

    await importStore(to, lines(exported(from)));
    assert.deepEqual(JSON.parse(exported(to)), { "note:new": { text: "new" } });

    await importStore(to, lines(exported(join(folder, "none.db"))));
    assert.equal(existsSync(to), false);
  });

  it("leaves a store as it was when the export is cut short or isn't one", async () => {
    const to = newFile();
    openStore(to, v1).set("note:old", { text: "old" });

    for (const broken of ['{\n  "note:1": {"text":"n"},', '{\n  "note:1": 3\n}\n', '{\n  "note:1": {"text":\n}\n', "", "[]\n"]) await assert.rejects(importStore(to, lines(broken)), /isn't a whole export/, broken);

    assert.deepEqual(JSON.parse(exported(to)), { "note:old": { text: "old" } });
    assert.equal(existsSync(`${to}.copy`), false);
  });
});

/** Has another connection run some SQL on the file and hold its lock for a while, as a copy or the app does. Resolves once it holds it. */
async function holding(file: string, sql: string, ms: number): Promise<{ readonly ended: Promise<void> }> {
  const code = `
    const { DatabaseSync } = require("node:sqlite");
    const { parentPort, workerData } = require("node:worker_threads");
    const db = new DatabaseSync(workerData.file);
    db.exec(workerData.sql);
    parentPort.postMessage("held");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.ms);
    db.exec("COMMIT");
  `;
  const worker = new Worker(code, { eval: true, workerData: { file, sql, ms } });
  const ended = new Promise<void>((resolve, reject) => worker.once("exit", () => resolve()).once("error", reject));
  await new Promise((resolve) => worker.once("message", resolve));
  return { ended };
}

/** Kills a process in the middle of a write too big for its cache, which leaves a journal only a writer can roll back. */
function cutShort(file: string): void {
  const code = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("PRAGMA cache_size = 1; BEGIN"); const put = db.prepare("INSERT INTO records VALUES (?, ?)"); for (let i = 0; i < 200; i++) put.run("task:x" + i, "x".repeat(4000)); process.kill(process.pid, "SIGKILL");`;
  assert.equal(spawnSync(process.execPath, ["--eval", code]).signal, "SIGKILL");
}
