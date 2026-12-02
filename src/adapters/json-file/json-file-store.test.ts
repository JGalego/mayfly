import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMPTY_STATE } from "../../engine/state.ts";
import { jsonFileStore, STATE_VERSION } from "./json-file-store.ts";

const owner = { email: "owner@mayfly.local", username: "owner", password: "s3cret-pass" };
let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mayfly-state-"));
  path = join(folder, "state.json");
});
afterEach(() => rm(folder, { recursive: true }));

const json = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;

describe("the state file", () => {
  it("says which version of Mayfly wrote it, and gives the engine a state without that", async () => {
    const store = jsonFileStore(path);
    await store.save({ ...EMPTY_STATE, owner });

    assert.equal((await json(path)).version, STATE_VERSION);
    assert.deepEqual(await jsonFileStore(path).load(), { ...EMPTY_STATE, owner });
  });

  it("reads one saved before versions were kept", async () => {
    await writeFile(path, JSON.stringify({ owner, apps: [] }));

    assert.deepEqual(await jsonFileStore(path).load(), { ...EMPTY_STATE, owner });
  });

  it("starts empty with no file", async () => {
    assert.deepEqual(await jsonFileStore(path).load(), EMPTY_STATE);
  });
});

describe("what a Pond does when a rollback gives it a state from a newer Mayfly", () => {
  const sees = (newer: number, copy: number | undefined) =>
    async () => {
      await writeFile(path, JSON.stringify({ ...EMPTY_STATE, owner: { ...owner, email: "newer@mayfly.local" }, version: newer }));
      if (copy !== undefined) await writeFile(`${path}.before-update`, JSON.stringify({ ...EMPTY_STATE, owner, version: copy }));
      return jsonFileStore(path).load();
    };

  it("puts back the copy kept before the update, and keeps what the newer one saved aside", async () => {
    const state = await sees(STATE_VERSION + 1, STATE_VERSION)();

    assert.deepEqual(state, { ...EMPTY_STATE, owner });
    assert.equal((await json(path)).version, STATE_VERSION);
    assert.equal(((await json(path)).owner as { email: string }).email, "owner@mayfly.local");
    assert.equal(((await json(`${path}.newer`)).owner as { email: string }).email, "newer@mayfly.local");
  });

  it("puts back a copy from a Mayfly before versions were kept", async () => {
    await writeFile(path, JSON.stringify({ ...EMPTY_STATE, version: STATE_VERSION + 1 }));
    await writeFile(`${path}.before-update`, JSON.stringify({ owner, apps: [] }));

    assert.deepEqual(await jsonFileStore(path).load(), { ...EMPTY_STATE, owner });
  });

  it("refuses to start, and changes nothing, with no copy or one that is from a newer Mayfly too", async () => {
    await assert.rejects(sees(STATE_VERSION + 1, undefined), /no copy from before the update is kept/);
    await assert.rejects(sees(STATE_VERSION + 2, STATE_VERSION + 1), /no copy from before the update is kept/);

    assert.equal((await json(path)).version, STATE_VERSION + 2);
  });
});

describe("the copy a Pond keeps before an update", () => {
  it("is the state as it is now, which a later Mayfly's changes don't touch", async () => {
    const store = jsonFileStore(path);
    await store.save({ ...EMPTY_STATE, owner });
    await store.keepCopy();
    await store.save({ ...EMPTY_STATE, owner: { ...owner, email: "changed@mayfly.local" } });

    const copy = await json(`${path}.before-update`);
    assert.equal(copy.version, STATE_VERSION);
    assert.equal((copy.owner as { email: string }).email, "owner@mayfly.local");
  });

  it("is of an empty state when there is none yet", async () => {
    await jsonFileStore(path).keepCopy();

    assert.deepEqual(await json(`${path}.before-update`), { ...EMPTY_STATE, version: STATE_VERSION });
  });
});
