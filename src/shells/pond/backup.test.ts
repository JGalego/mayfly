import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackupInput } from "../shared/pond-status.ts";
import { pondBackups, type BackupSecrets, type Restic } from "./backup.ts";

const SETTINGS: BackupInput = { endpoint: "https://s3.example.com", bucket: "my-pond", accessKey: "AKIAEXAMPLE", secretKey: "s3cr3t/key+value", password: "a long backup password" };
let data: string;

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "pond-backup-"));
  mkdirSync(join(data, "files", "ab"), { recursive: true });
  writeFileSync(join(data, "state.json"), '{"apps":[]}');
  writeFileSync(join(data, "settings.json"), '{"developer":true}');
  writeFileSync(join(data, "secrets.json"), JSON.stringify({ keys: { "https://api.openai.com/v1": "sk-model-key" }, backup: SETTINGS }));
  writeFileSync(join(data, "files", "ab", "abcdef"), "an attached file");
});
afterEach(() => rmSync(data, { recursive: true }));

/** A secrets store in memory, and a restic that remembers what it was asked and what the staged backup held at the time. */
function setUp({ configured = true, resticFails, repositoryExists = true }: { configured?: boolean; resticFails?: (args: readonly string[]) => string | undefined; repositoryExists?: boolean } = {}) {
  let kept: BackupInput | undefined = configured ? SETTINGS : undefined;
  const secrets: BackupSecrets = { get: async () => kept, save: async (settings) => void (kept = settings), remove: async () => void (kept = undefined) };
  const asked: { args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const staged: Record<string, string> = {};
  const restic: Restic = async (args, env) => {
    asked.push({ args, env });
    const failure = resticFails?.(args);
    if (failure !== undefined) throw new Error(failure);
    if (args[0] === "init" && repositoryExists) throw new Error(`Fatal: create key in repository at ${env.RESTIC_REPOSITORY} failed: repository master key and config already initialized`);
    if (args[0] === "backup") {
      const folder = args.at(-1) as string;
      for (const file of ["state.json", "settings.json", "secrets.json", "files/ab/abcdef", "records/lunch-split.json"]) staged[file] = readFileSync(join(folder, file), "utf8");
      staged.listing = readdirSync(join(folder, "records")).join(",");
    }
    return "";
  };
  const backups = pondBackups({
    sources: { data, apps: async () => [{ name: "lunch-split", keepsData: true }, { name: "no-data" }], records: async (app) => `{"visit:${app}":1}` },
    secrets,
    restic,
    now: () => 1_800_000_000_000,
  });
  return { backups, asked, staged, kept: () => kept };
}

describe("backing a Pond up", () => {
  it("backs up the state, the settings, the secrets and files, and each app's records that it keeps, then forgets what is old", async () => {
    const { backups, asked, staged } = setUp();

    assert.equal(await backups.now(), undefined);

    assert.deepEqual(asked.map(({ args }) => args[0]), ["init", "unlock", "backup", "forget"]);
    assert.equal(staged["state.json"], '{"apps":[]}');
    assert.equal(staged["settings.json"], '{"developer":true}');
    assert.equal(staged["files/ab/abcdef"], "an attached file");
    assert.equal(staged["records/lunch-split.json"], '{"visit:lunch-split":1}');
    assert.equal(staged.listing, "lunch-split.json");
    assert.deepEqual(asked[2]?.args.slice(0, -1), ["backup", "--host", "pond", "--tag", "mayfly", "--quiet"]);
    assert.deepEqual(asked[3]?.args, ["forget", "--host", "pond", "--tag", "mayfly", "--keep-daily", "7", "--keep-weekly", "4", "--keep-monthly", "6", "--prune", "--quiet"]);
  });

  it("keeps the secrets in the backup, but not where the backups go and the password to them", async () => {
    const { backups, staged } = setUp();
    await backups.now();

    const secrets = JSON.parse(staged["secrets.json"] ?? "{}") as Record<string, unknown>;
    assert.deepEqual(secrets, { keys: { "https://api.openai.com/v1": "sk-model-key" } });
    assert.ok(!JSON.stringify(staged).includes(SETTINGS.password));
  });

  it("gives restic the keys and the password in its environment, and never in what it is asked to do", async () => {
    const { backups, asked } = setUp();
    await backups.now();

    for (const { args, env } of asked) {
      assert.equal(env.RESTIC_REPOSITORY, "s3:https://s3.example.com/my-pond");
      assert.equal(env.RESTIC_PASSWORD, SETTINGS.password);
      assert.equal(env.AWS_ACCESS_KEY_ID, SETTINGS.accessKey);
      assert.equal(env.AWS_SECRET_ACCESS_KEY, SETTINGS.secretKey);
      assert.ok(!args.join(" ").includes(SETTINGS.secretKey) && !args.join(" ").includes(SETTINGS.password));
    }
  });

  it("makes the repository when there is none, once", async () => {
    const { backups, asked } = setUp({ repositoryExists: false });

    assert.equal(await backups.now(), undefined);
    assert.deepEqual(asked.map(({ args }) => args[0]), ["init", "backup", "forget"]);
  });

  it("goes no further when the repository can't be made for another reason, and says why, naming the storage and not its address", async () => {
    const refused = "Fatal: create repository at s3:https://s3.example.com/my-pond failed: client.BucketExists: The Access Key Id you provided does not exist";
    const { backups, asked } = setUp({ resticFails: (args) => (args[0] === "init" ? refused : undefined) });

    assert.equal(await backups.now(), "The backup did not finish");

    assert.deepEqual(asked.map(({ args }) => args[0]), ["init"]);
    assert.equal((await backups.status()).last?.problem, "Fatal: create repository at the storage failed: client.BucketExists: The Access Key Id you provided does not exist");
  });

  it("says why restic gave up, not where, when it says both", async () => {
    const { backups } = setUp({ resticFails: (args) => (args[0] === "unlock" ? "Load returned error, retrying\nFatal: unable to open config file: Stat: Access Denied.\ns3:https://s3.example.com/my-pond" : undefined) });

    await backups.now();

    assert.equal((await backups.status()).last?.problem, "Fatal: unable to open config file: Stat: Access Denied.");
  });

  it("leaves no copy of what it staged behind, when it works and when it doesn't", async () => {
    await setUp().backups.now();
    assert.ok(!readdirSync(data).includes("backup-staging"));

    await setUp({ resticFails: (args) => (args[0] === "backup" ? "no route to host" : undefined) }).backups.now();
    assert.ok(!readdirSync(data).includes("backup-staging"));
  });

  it("says when it ended and how, on the last line restic said, without a word of what unlocks the backups", async () => {
    const { backups } = setUp({ resticFails: (args) => (args[0] === "backup" ? `something first\nFatal: refused ${SETTINGS.accessKey} signed with ${SETTINGS.secretKey} and ${SETTINGS.password}` : undefined) });

    assert.equal(await backups.now(), "The backup did not finish");
    const { last, running } = await backups.status();

    assert.equal(running, false);
    assert.deepEqual(last, { at: 1_800_000_000_000, problem: "Fatal: refused … signed with … and …" });
    assert.ok(!readFileSync(join(data, "backup-status.json"), "utf8").includes(SETTINGS.secretKey));
  });

  it("is done once and then again, and says so while one is under way", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const secrets: BackupSecrets = { get: async () => SETTINGS, save: async () => undefined, remove: async () => undefined };
    const backups = pondBackups({ sources: { data, apps: async () => [], records: async () => "{}" }, secrets, restic: async (args) => (args[0] === "backup" ? held.then(() => "") : ""), now: () => 1 });

    const first = backups.now();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal((await backups.status()).running, true);
    assert.equal(await backups.now(), "A backup is already running");
    release();
    assert.equal(await first, undefined);
    assert.equal((await backups.status()).running, false);
  });
});

describe("setting the backups up", () => {
  it("keeps what was typed, and tries it at once with a backup", async () => {
    const { backups, asked, kept } = setUp({ configured: false });

    assert.equal(await backups.save({ ...SETTINGS, endpoint: " https://s3.example.com/ ", bucket: " my-pond " }), undefined);

    assert.deepEqual(kept(), SETTINGS);
    assert.deepEqual(asked.map(({ args }) => args[0]), ["init", "unlock", "backup", "forget"]);
  });

  it("says what is wrong with what was typed, and keeps none of it", async () => {
    const { backups, asked, kept } = setUp({ configured: false });

    assert.equal(await backups.save({ ...SETTINGS, password: "short" }), "Use a password of at least 12 characters");
    assert.equal(await backups.save({ ...SETTINGS, endpoint: "ftp://s3.example.com" }), "Use the storage's address alone such as https://s3.example.com");
    assert.equal(await backups.save({ ...SETTINGS, bucket: "Bad Bucket" }), "That is not a bucket's name");

    assert.equal(kept(), undefined);
    assert.deepEqual(asked, []);
  });

  it("has nothing to back up to until it is set up, and shows where the backups go once it is, never the keys", async () => {
    const without = setUp({ configured: false });
    assert.equal(await without.backups.now(), "Set up backups first");
    assert.deepEqual(await without.backups.status(), { configured: false, endpoint: null, bucket: null, running: false, last: null });

    const view = await setUp().backups.status();
    assert.deepEqual(view, { configured: true, endpoint: "https://s3.example.com", bucket: "my-pond", running: false, last: null });
    assert.ok(!JSON.stringify(view).includes(SETTINGS.secretKey));
  });

  it("forgets where the backups go, and when the last ended", async () => {
    const { backups, kept } = setUp();
    await backups.now();

    assert.equal(await backups.remove(), undefined);

    assert.equal(kept(), undefined);
    assert.deepEqual(await backups.status(), { configured: false, endpoint: null, bucket: null, running: false, last: null });
  });
});
