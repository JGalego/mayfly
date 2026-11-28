import type { StateStore } from "../../engine/ports.ts";
import { upgradeState } from "../../engine/saved-state.ts";
import { EMPTY_STATE, type State } from "../../engine/state.ts";
import { readJson, writeJson } from "./json-file.ts";

/**
 * Keeps the state in one JSON file that only its owner can read, since it holds secrets. Mayfly alone writes it, so it's read
 * once and kept in memory from then on.
 */
export function jsonFileStore(path: string): StateStore {
  let kept: State | undefined;
  return {
    async load() {
      if (kept !== undefined) return kept;
      const saved = await readJson(path);
      return (kept = saved === undefined ? EMPTY_STATE : upgradeState(saved));
    },

    async save(state) {
      await writeJson(path, state);
      kept = state;
    },
  };
}
