import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { readJson, writeJson } from "../../adapters/json-file/json-file.ts";
import { readableState } from "../../adapters/json-file/json-file-store.ts";
import { parseAppName } from "../../core/manifest.ts";
import { parseBackupInput, type BackupInput, type BackupPorts, type BackupView } from "../shared/pond-status.ts";

const exec = promisify(execFile);

/** Runs restic with these arguments and this environment, and gives what it printed. */
export type Restic = (args: readonly string[], env: Readonly<Record<string, string>>) => Promise<string>;

/** Where backups go and what unlocks them, kept where only Mayfly reads. */
export interface BackupSecrets {
  get(): Promise<BackupInput | undefined>;
  save(settings: BackupInput): Promise<void>;
  remove(): Promise<void>;
}

/** What a backup is made of, besides Mayfly's own files: each app's records, as JSON. */
export interface BackupSources {
  /** Mayfly's own folder: its state, its settings, its secrets and the files people attached. */
  readonly data: string;
  readonly apps: () => Promise<readonly { readonly name: string; readonly keepsData?: boolean }[]>;
  readonly records: (app: string) => Promise<string>;
}

// A backup of a few apps is small, and a first one over a slow line is not.
const SIX_HOURS = 6 * 60 * 60 * 1000;
const KEPT = ["--keep-daily", "7", "--keep-weekly", "4", "--keep-monthly", "6"] as const;
// Every backup is from this host with this tag, so what is forgotten is only what Mayfly made.
const MARK = ["--host", "pond", "--tag", "mayfly"] as const;
const LONGEST_PROBLEM = 200;
// What `restic init` says of a repository that is there already, which is every time but the first.
const ALREADY_MADE = /already initialized/;

/** restic as the Pond's image has it. Its answer is all text, and a failure says why on a line that starts with Fatal. */
export const resticOnPath: Restic = async (args, env) => {
  try {
    return (await exec("restic", [...args], { env: { PATH: process.env.PATH ?? "/usr/bin", ...env }, timeout: SIX_HOURS, maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (error) {
    const { stderr, message } = error as { stderr?: string; message: string };
    throw new Error((stderr ?? "").trim() === "" ? message : (stderr ?? "").trim());
  }
};

/** What a backup brings back, besides the attached files, which are put in place before the rest. */
export interface Restored {
  readonly state: unknown;
  readonly settings: unknown;
  readonly secrets: unknown;
  /** An app's records, as they were exported. */
  readonly records: (app: string) => Promise<string>;
}

/** Brings what a backup holds into Mayfly, and says which apps didn't start. */
export type Restore = (backup: Restored) => Promise<{ readonly down: readonly string[] }>;

interface Last {
  readonly at: number;
  readonly problem: string | null;
}

/**
 * Backs the Pond up to storage the owner picks, and restores a new one from it: Mayfly's state, secrets, settings and attached files, and each app's records, in one
 * restic repository, every night and when asked. restic encrypts all of it with the owner's password, secrets included, and the keys
 * reach it in its environment, never on a command line. What a restore needs is the password.
 */
export function pondBackups({ sources, secrets, restore, restic = resticOnPath, now = Date.now }: { readonly sources: BackupSources; readonly secrets: BackupSecrets; readonly restore: Restore; readonly restic?: Restic; readonly now?: () => number }): BackupPorts {
  const statusFile = join(sources.data, "backup-status.json");
  let running = false;

  const environment = (config: BackupInput): Record<string, string> => ({
    RESTIC_REPOSITORY: `s3:${config.endpoint}/${config.bucket}`,
    RESTIC_PASSWORD: config.password,
    AWS_ACCESS_KEY_ID: config.accessKey,
    AWS_SECRET_ACCESS_KEY: config.secretKey,
    RESTIC_CACHE_DIR: join(sources.data, "restic-cache"),
    HOME: sources.data,
  });

  /** What was meant to be shown, and none of what unlocks the backups. */
  const said = (error: unknown, config: BackupInput): string => {
    const lines = (error instanceof Error ? error.message : String(error)).split("\n").map((line) => line.trim()).filter((line) => line !== "");
    // restic may follow why with where, on a line of its own, and the address would crowd why out of what is shown.
    const why = (lines.findLast((line) => line.startsWith("Fatal")) ?? lines.at(-1) ?? "It did not say why").replaceAll(environment(config).RESTIC_REPOSITORY ?? "", "the storage");
    return [config.secretKey, config.accessKey, config.password].reduce((text, secret) => text.replaceAll(secret, "…"), why).slice(0, LONGEST_PROBLEM);
  };

  const record = (last: Last): Promise<void> => writeJson(statusFile, last);

  async function stage(folder: string): Promise<void> {
    await rm(folder, { recursive: true, force: true });
    await mkdir(join(folder, "records"), { recursive: true, mode: 0o700 });
    for (const file of ["state.json", "settings.json"]) await cp(join(sources.data, file), join(folder, file)).catch(missing);
    // The secrets, but not where the backups go: restic holds the password to the repository that holds them.
    const kept = (await readJson(join(sources.data, "secrets.json"))) as { backup?: unknown } | undefined;
    if (kept !== undefined) {
      const { backup: _elsewhere, ...rest } = kept;
      await writeFile(join(folder, "secrets.json"), JSON.stringify(rest), { mode: 0o600 });
    }
    await cp(join(sources.data, "files"), join(folder, "files"), { recursive: true }).catch(missing);
    for (const app of await sources.apps()) if (app.keepsData === true) await writeFile(join(folder, "records", `${app.name}.json`), await sources.records(app.name), { mode: 0o600 });
  }

  /**
   * Makes the repository if there is none, and if there is one, clears the lock a backup cut short may have left, which would stop
   * every one after it: restic removes only a lock whose backup is gone. `init` is what asks first because, given a bucket that
   * isn't there or keys the storage refuses, it makes the one or says the other at once, where opening a repository that way
   * retries for a quarter of an hour.
   */
  async function prepare(env: Readonly<Record<string, string>>): Promise<void> {
    try {
      await restic(["init"], env);
    } catch (error) {
      if (!ALREADY_MADE.test((error as Error).message)) throw error;
      await restic(["unlock"], env);
    }
  }

  async function backUp(config: BackupInput): Promise<void> {
    const staging = join(sources.data, "backup-staging");
    const env = environment(config);
    await stage(staging);
    try {
      await prepare(env);
      await restic(["backup", ...MARK, "--quiet", staging], env);
      await restic(["forget", ...MARK, ...KEPT, "--prune", "--quiet"], env);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Brings back the latest backup in the repository, and says which apps didn't start, or null where there is no repository. */
  async function bringBack(config: BackupInput): Promise<readonly string[] | null> {
    const env = environment(config);
    // Asked as a backup asks, since opening what isn't there retries for a quarter of an hour. One made by the asking is empty.
    try {
      await restic(["init"], env);
      return null;
    } catch (error) {
      if (!ALREADY_MADE.test((error as Error).message)) throw error;
    }
    await restic(["unlock"], env);
    const target = join(sources.data, "restore-staging");
    await rm(target, { recursive: true, force: true });
    try {
      await restic(["restore", "latest", ...MARK, "--target", target, "--quiet"], env);
      // restic puts back the whole path it backed up, which on every Pond is Mayfly's folder.
      const folder = join(target, sources.data, "backup-staging");
      const saved = await readJson(join(folder, "state.json"));
      if (saved === undefined) throw new Error("That backup holds no apps");
      const state = readableState(saved);
      await cp(join(folder, "files"), join(sources.data, "files"), { recursive: true }).catch(missing);
      const { down } = await restore({
        state,
        settings: await readJson(join(folder, "settings.json")),
        secrets: await readJson(join(folder, "secrets.json")),
        records: (app) => readFile(join(folder, "records", `${parseAppName(app)}.json`), "utf8"),
      });
      return down;
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  }

  return {
    async restore(given) {
      const settings = parseBackupInput(given);
      if ("problem" in settings) return settings.problem;
      if (running) return "A backup is already running";
      running = true;
      try {
        const down = await bringBack(settings);
        if (down === null) return "There's no backup there";
        await secrets.save(settings);
        return down.length === 0 ? undefined : `Restored but ${down.map((app) => `\`${app}\``).join(" and ")} didn't start`;
      } catch (error) {
        const problem = said(error, settings);
        console.error(`restore: ${problem}`);
        return problem;
      } finally {
        running = false;
      }
    },

    async status() {
      const config = await secrets.get();
      const last = (await readJson(statusFile).catch(() => undefined)) as Last | undefined;
      return { configured: config !== undefined, endpoint: config?.endpoint ?? null, bucket: config?.bucket ?? null, running, last: last ?? null } satisfies BackupView;
    },

    async save(given) {
      const settings = parseBackupInput(given);
      if ("problem" in settings) return settings.problem;
      await secrets.save(settings);
      // The first look at what was typed is a backup: the storage, the keys and the password are tried at once, and not found wrong tonight.
      return this.now();
    },

    async now() {
      const config = await secrets.get();
      if (config === undefined) return "Set up backups first";
      if (running) return "A backup is already running";
      running = true;
      try {
        await backUp(config);
        await record({ at: now(), problem: null });
        return undefined;
      } catch (error) {
        const problem = said(error, config);
        console.error(`backup: ${problem}`);
        await record({ at: now(), problem }).catch(() => undefined);
        return "The backup did not finish";
      } finally {
        running = false;
      }
    },

    async remove() {
      await secrets.remove();
      await rm(statusFile, { force: true });
      return undefined;
    },
  };
}

// A file or a folder Mayfly hasn't made yet is nothing to back up.
function missing(error: unknown): void {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
