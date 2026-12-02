import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pondView, type AlertPorts, type BackupPorts, type PondPorts } from "../shared/pond-status.ts";

/** Where the Pond's own software leaves its status and answers, and where Mayfly leaves what it asks of it. */
export interface HelperFolders {
  /** Mayfly's requests: a file written in `staging` and renamed into `requests`, which the Pond's root helper takes, checks and removes. */
  readonly ask: string;
  /** What the Pond writes for Mayfly to read: its status, and the helper's answers in `results`. */
  readonly run: string;
}

export function helperFolders(env: NodeJS.ProcessEnv = process.env): HelperFolders {
  return { ask: env.POND_ASK ?? "/var/lib/pond/ask", run: env.POND_RUN ?? "/run/pond" };
}

/** How long the helper has to answer, and how often to look for the answer. */
export interface Patience {
  readonly timeoutMs: number;
  readonly everyMs: number;
}

const PATIENT: Patience = { timeoutMs: 20_000, everyMs: 200 };
const NO_HELPER = "This Pond can't do that yet";

/**
 * What Mayfly may ask of the Pond that only root can do, through the helper the Pond's image runs as root: the owner's shell,
 * updating now, and the power. The helper takes only these, checks each, and says in a file what came of it. Mayfly runs the owner's
 * apps, so it has no more of the box than it needs.
 */
export function pondHelper({ backup, alerts }: { readonly backup: BackupPorts; readonly alerts: AlertPorts }, folders: HelperFolders = helperFolders(), { timeoutMs, everyMs }: Patience = PATIENT): PondPorts {
  const answered = async (file: string, id: string): Promise<{ readonly ok: boolean; readonly problem?: string } | undefined> => {
    try {
      const answer = JSON.parse(await readFile(join(folders.run, "results", file), "utf8")) as { id?: unknown; ok?: unknown; problem?: unknown };
      if (answer.id !== id || typeof answer.ok !== "boolean") return undefined;
      return typeof answer.problem === "string" ? { ok: answer.ok, problem: answer.problem } : { ok: answer.ok };
    } catch {
      return undefined;
    }
  };
  const ask = async (file: string, request: object): Promise<string | undefined> => {
    const id = randomUUID();
    try {
      await writeFile(join(folders.ask, "staging", file), JSON.stringify({ id, ...request }), { mode: 0o600 });
      await rename(join(folders.ask, "staging", file), join(folders.ask, "requests", file));
    } catch {
      return NO_HELPER;
    }
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; ) {
      const answer = await answered(file, id);
      if (answer !== undefined) return answer.ok ? undefined : (answer.problem ?? "The Pond could not do that");
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
    return "The Pond did not answer";
  };
  return {
    status: async () => pondView(await readFile(join(folders.run, "status.json"), "utf8").catch(() => ""), Date.now()),
    shell: (keys) => ask("shell.json", keys === null ? { action: "disable" } : { action: "enable", keys }),
    update: () => ask("update.json", { action: "now" }),
    power: (action) => ask("power.json", { action }),
    backup,
    alerts,
  };
}
