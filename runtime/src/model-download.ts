import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** The file wanted: where it is, the folder it goes in, and what it must be. */
export interface Wanted {
  readonly url: string;
  readonly folder: string;
  readonly size: number;
  readonly sha256: string;
}

// A download that goes this long without a byte has stopped.
const QUIET_MS = 60_000;

/**
 * Puts a model's file in a folder as model.gguf, only once it is whole and matches its checksum. Until then what has arrived is
 * kept beside it, for the next try to carry on from. A file already there is the one asked for, as each has a folder of its own.
 */
export async function download({ url, folder, size, sha256 }: Wanted, tell: (received: number) => void = () => {}): Promise<void> {
  const done = join(folder, "model.gguf");
  if ((await sizeOf(done)) === size) return tell(size);
  const part = `${done}.part`;
  const had = await sizeOf(part);
  if (had < size) await receive(url, part, had > 0 ? had : 0, size, tell);
  if ((await checksum(part)) !== sha256) await discard(part, "The file doesn't match its checksum");
  await rename(part, done);
  tell(size);
}

async function receive(url: string, part: string, had: number, size: number, tell: (received: number) => void): Promise<void> {
  const quiet = new AbortController();
  let timer = setTimeout(() => quiet.abort(), QUIET_MS);
  try {
    const response = await fetch(url, { headers: had > 0 ? { range: `bytes=${had}-` } : {}, signal: quiet.signal });
    if (!response.ok || response.body === null) throw new Error(`The server answered ${response.status}`);
    // Anything but a partial reply is the file from its start.
    let received = response.status === 206 ? had : 0;
    const file = await open(part, received > 0 ? "a" : "w");
    try {
      for await (const chunk of response.body) {
        clearTimeout(timer);
        timer = setTimeout(() => quiet.abort(), QUIET_MS);
        received += chunk.length;
        if (received > size) await discard(part, "The file is longer than it should be");
        await file.write(chunk);
        tell(received);
      }
    } finally {
      await file.close();
    }
    if (received < size) throw new Error("The download ended early");
  } finally {
    clearTimeout(timer);
  }
}

async function checksum(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function discard(path: string, why: string): Promise<never> {
  await rm(path, { force: true });
  throw new Error(why);
}

async function sizeOf(path: string): Promise<number> {
  return stat(path).then((found) => found.size, () => -1);
}
