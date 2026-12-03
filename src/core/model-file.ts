import { ContractViolation } from "./contract-violation.ts";
import { requireMatch, type Rule } from "./rules.ts";

/** A model Mayfly runs itself: one GGUF file in a Hugging Face repository, pinned to a commit and a checksum. */
export interface ModelFile {
  readonly repo: string;
  readonly revision: string;
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

const SEGMENT = "[A-Za-z0-9_][A-Za-z0-9._-]*";
// Each goes into an address, a volume's name or a command, so each is held to its own shape. No segment starts with a dot.
const REPO: Rule = { subject: "repository", pattern: new RegExp(`^(?=.{3,200}$)${SEGMENT}/${SEGMENT}$`), description: "an owner and a name, such as owner/model" };
const REVISION: Rule = { subject: "revision", pattern: /^[0-9a-f]{40}$/, description: "a commit's 40 hex digits" };
const PATH: Rule = { subject: "model file", pattern: new RegExp(`^(?=.{1,300}$)(${SEGMENT}/)*${SEGMENT}\\.gguf$`), description: "a .gguf file in the repository" };
const SHA256: Rule = { subject: "checksum", pattern: /^[0-9a-f]{64}$/, description: "64 hex digits" };

// A model split into parts, or a piece that goes beside one: neither runs on its own here.
const NOT_WHOLE = /-\d{5}-of-\d{5}\.gguf$|(^|\/)(mmproj|mtp)[-_]/i;

const GB = 1e9;
// Room for the conversation a model holds while it writes: half the model's own size, within these.
const LEAST_ROOM = 0.6 * GB;
const MOST_ROOM = 2 * GB;
// What the machine, sign-in, the apps and a trial keep for themselves.
const KEPT = 2 * GB;

export function parseModelFile(value: unknown): ModelFile {
  const { repo, revision, path, size, sha256 } = (value ?? {}) as Record<string, unknown>;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new ContractViolation(`size must be a whole number of bytes, got ${JSON.stringify(size)}`);
  return { repo: parseRepo(repo), revision: requireMatch(revision, REVISION), path: requireMatch(path, PATH), size, sha256: requireMatch(sha256, SHA256) };
}

export function parseRepo(value: unknown): string {
  return requireMatch(value, REPO);
}

export function isModelPath(path: string): boolean {
  return PATH.pattern.test(path) && !NOT_WHOLE.test(path);
}

/** What people call a file: its name, which says the model and how it was shrunk. */
export function fileName(path: string): string {
  return path.replace(/^.*\/|\.gguf$/g, "");
}

/** Named by what the file holds, with a dot after Mayfly's name, which no app's name has. */
export function modelVolumeName({ sha256 }: Pick<ModelFile, "sha256">): string {
  return `mayfly.model-${sha256.slice(0, 16)}`;
}

/** An estimate, as what a model takes beyond its file differs with its shape. */
export function memoryNeeded(size: number): number {
  return size + Math.min(Math.max(size / 2 + 0.5 * GB, LEAST_ROOM), MOST_ROOM);
}

/** The most a model may take on a machine with this much memory. */
export function memorySpare(total: number): number {
  return Math.max(total - KEPT, 0);
}

export function fitsOn(size: number, total: number): boolean {
  return memoryNeeded(size) <= memorySpare(total);
}
