import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * What a JSON file holds, or undefined when there is no file yet. When it's gone or doesn't parse, as a crash or a full disk can
 * leave it, what it held before the last save.
 */
export async function readJson(path: string): Promise<unknown> {
  try {
    return await parsed(path);
  } catch (error) {
    const before = await parsed(previous(path)).catch(() => undefined);
    if (before !== undefined) return before;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function parsed(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

function previous(path: string): string {
  return `${path}.previous`;
}

// Saves of one file, each after the last, so two never write the same half-written file at once.
const saving = new Map<string, Promise<void>>();

/** Writes a JSON file that only its owner can read. Of two saves at once, the one asked for last is kept. */
export function writeJson(path: string, value: unknown): Promise<void> {
  const saved = (saving.get(path) ?? Promise.resolve()).catch(() => {}).then(() => write(path, value));
  saving.set(path, saved);
  return saved;
}

async function write(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Written aside, on the disk itself, and renamed into place, so a crash never leaves half a file. The one it replaces stays
  // as the one before.
  const partial = `${path}.partial`;
  const file = await open(partial, "w", 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(path, previous(path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await rename(partial, path);
}
