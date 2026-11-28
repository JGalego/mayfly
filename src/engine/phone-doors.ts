import type { PhoneNetwork } from "./ports.ts";
import type { State } from "./state.ts";

/**
 * The phone's side of the apps, on a private network that can be quit, signed out or gone. The computer's side never waits on
 * it: a door it couldn't open or close is kept and tried again after the next piece of work, and what went wrong is said apart.
 */
export interface PhoneDoors {
  /** Serves a door, or keeps it to try again. */
  open(port: number, to: number): Promise<void>;
  /**
   * Tries the doors kept: those still wanted open, and those the state says to close. Returns the state with the ones still to
   * close. After work the network failed, it waits for the next, rather than waiting on the network twice.
   */
  tidy(state: State, wanted: ReadonlyMap<number, number>): Promise<State>;
  /** What the network last failed to do, until a tidy leaves nothing to do. */
  trouble(): string | null;
}

/** The state, with a door to close once the work is done, or once the network answers again. */
export function closing(state: State, port: number): State {
  const kept = state.stillServed ?? [];
  return kept.includes(port) ? state : { ...state, stillServed: [...kept, port] };
}

export function phoneDoors(network: Pick<PhoneNetwork, "serve" | "stop">): PhoneDoors {
  // In memory: a door that never opened opens again when its app next runs.
  const unopened = new Map<number, number>();
  let trouble: string | null = null;
  // Once the network fails, the rest of that piece of work leaves it alone rather than waiting on it for each door.
  let down = false;

  async function tried(call: () => Promise<void>): Promise<boolean> {
    if (down) return false;
    try {
      await call();
      return true;
    } catch (error) {
      down = true;
      trouble = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  async function open(port: number, to: number): Promise<void> {
    unopened.delete(port);
    if (!(await tried(() => network.serve(port, to)))) unopened.set(port, to);
  }

  return {
    open,
    async tidy(state, wanted) {
      const toClose = (state.stillServed ?? []).filter((port) => !wanted.has(port));
      let left = toClose;
      if (down) down = false;
      else {
        for (const [port, to] of [...unopened]) {
          unopened.delete(port);
          if (wanted.get(port) === to) await open(port, to);
        }
        left = [];
        for (const port of toClose) if (!(await tried(() => network.stop(port)))) left.push(port);
        down = false;
        if (unopened.size === 0 && left.length === 0) trouble = null;
      }
      const same = left.length === (state.stillServed ?? []).length;
      return same ? state : { ...state, stillServed: left };
    },
    trouble: () => trouble,
  };
}
