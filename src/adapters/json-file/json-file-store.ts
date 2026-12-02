import type { StateStore } from "../../engine/ports.ts";
import { upgradeState } from "../../engine/saved-state.ts";
import { EMPTY_STATE, type State } from "../../engine/state.ts";
import { readJson, writeJson } from "./json-file.ts";

/**
 * The version of the state file this Mayfly writes. Raise it when a change to the state would make an older Mayfly misread what
 * this one saved. A state saved before versions were kept has none, and counts as 0.
 */
export const STATE_VERSION = 1;

/** A saved state without the version that says which Mayfly wrote it, if this one can read it. */
export function readableState(saved: unknown): unknown {
  if (versionOf(saved) > STATE_VERSION) throw new Error("That was saved by a newer Mayfly so update this Pond first");
  return withoutVersion(saved);
}

/** The state in one JSON file, and a copy of it a Pond keeps before an update. */
export interface JsonFileStore extends StateStore {
  /** Keeps the state as it is now beside the file, for an older Mayfly to put back if a rollback gives it a state from a newer one. */
  keepCopy(): Promise<void>;
}

const copyOf = (path: string): string => `${path}.before-update`;
const newerOf = (path: string): string => `${path}.newer`;

function versionOf(saved: unknown): number {
  const version = (saved as { version?: unknown } | null)?.version;
  return typeof version === "number" && Number.isFinite(version) ? version : 0;
}

function withoutVersion(saved: unknown): unknown {
  const { version: _kept, ...rest } = saved as Record<string, unknown>;
  return rest;
}

/**
 * Keeps the state in one JSON file that only its owner can read, since it holds secrets. Mayfly alone writes it, so it's read
 * once and kept in memory from then on.
 *
 * Each save says which version of Mayfly wrote it. A Pond that rolls back to an older image meets the state its newer Mayfly saved:
 * the older one doesn't read that, which could lose what it can't see. It puts back the copy kept before the update, the changes
 * made since are lost and kept aside, or, with no such copy, it refuses to start rather than guess.
 */
export function jsonFileStore(path: string): JsonFileStore {
  let kept: State | undefined;
  const store: JsonFileStore = {
    async load() {
      if (kept !== undefined) return kept;
      const saved = await readJson(path);
      if (saved === undefined) return (kept = EMPTY_STATE);
      const readable = versionOf(saved) > STATE_VERSION ? await putBackCopy(path, saved) : saved;
      return (kept = upgradeState(withoutVersion(readable)));
    },

    async save(state) {
      await writeJson(path, { ...state, version: STATE_VERSION });
      kept = state;
    },

    async keepCopy() {
      await writeJson(copyOf(path), { ...(await store.load()), version: STATE_VERSION });
    },
  };
  return store;
}

async function putBackCopy(path: string, newer: unknown): Promise<unknown> {
  const before = await readJson(copyOf(path));
  if (before === undefined || versionOf(before) > STATE_VERSION) {
    throw new Error(`This state was saved by a newer Mayfly, version ${versionOf(newer)}, and this is version ${STATE_VERSION}: no copy from before the update is kept to put back`);
  }
  await writeJson(newerOf(path), newer);
  await writeJson(path, before);
  return before;
}
