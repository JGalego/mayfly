import { randomInt } from "node:crypto";
import { hashOf } from "./phones.ts";
import type { State } from "./state.ts";

// Crockford's letters and digits: no I, L, O or U, so the owner can't misread what they wrote down.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
// 125 bits, beyond guessing, and short enough to write on paper.
const GROUPS = 5;
const GROUP = 5;

export const RECOVERY_REFUSED = "This recovery code doesn't work";

/** A new recovery code, for the owner to keep, and the state with its hash in place of any code before it. */
export function newRecoveryCode(state: State): { readonly code: string; readonly state: State } {
  const groups = Array.from({ length: GROUPS }, () => Array.from({ length: GROUP }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""));
  const code = groups.join("-");
  return { code, state: { ...state, recoveryHash: hashOf(normal(code)) } };
}

/** Whether a code is the owner's recovery code, however they typed it. */
export function recoveryWorks(state: State, code: string): boolean {
  return state.recoveryHash !== undefined && hashOf(normal(code)) === state.recoveryHash;
}

/** The state without a recovery code, once one is spent. */
export function withoutRecovery({ recoveryHash: _spent, ...state }: State): State {
  return state;
}

function normal(code: string): string {
  return code.toUpperCase().replaceAll(/[\s-]/g, "");
}
