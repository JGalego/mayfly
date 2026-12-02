// What a Pond tells the owner page of itself, and what the page may ask of it. The Pond's own software writes the status to a file
// that Mayfly reads, so it is read as any outside text is: each part is checked, and what doesn't fit is left out.

/** How a part of the Pond is doing, as the Pond's screen shows it: well, on its way, or not. */
export type PondLight = "ok" | "wait" | "bad";

export interface PondCheck {
  readonly name: string;
  readonly light: PondLight;
  readonly text: string;
}

/** The owner's shell: the keys it takes, by fingerprint, whether it runs, and the command that reaches it. */
export interface PondShell {
  readonly keys: readonly string[];
  readonly running: boolean;
  readonly command: string | null;
}

export interface PondView {
  /** What the Pond's parts are doing: Tailscale, Mayfly, this boot's health check, updates and the disk. */
  readonly checks: readonly PondCheck[];
  readonly shell: PondShell;
  /** The Pond's name on its tailnet. */
  readonly host: string | null;
  readonly timezone: string;
  /** Whether the Pond has stopped writing its status, which it does every ten seconds. */
  readonly stale: boolean;
}

/** What the page may ask a Pond to do. Each answers with what stood in the way, or nothing when it is done. */
export interface PondPorts {
  status(): Promise<PondView | null>;
  /** Turns the shell on with these public keys, one a line, or off with none. */
  shell(keys: string | null): Promise<string | undefined>;
  /** Looks for the next image and switches to it now, unless it is one that failed here before. */
  update(): Promise<string | undefined>;
  power(action: "restart" | "shutdown"): Promise<string | undefined>;
}

/** The Pond writes its status every ten seconds. */
export const STALE_MS = 60_000;
const MAX_CHECKS = 12;
const MAX_KEYS = 8;
const MAX_TEXT = 300;
const LIGHTS: ReadonlySet<unknown> = new Set(["ok", "wait", "bad"]);

const text = (value: unknown): string | undefined => (typeof value === "string" && value.length <= MAX_TEXT ? value : undefined);

/** The status in the Pond's file, or nothing when it isn't one. */
export function pondView(contents: string, now: number): PondView | null {
  let found: unknown;
  try {
    found = JSON.parse(contents);
  } catch {
    return null;
  }
  if (typeof found !== "object" || found === null) return null;
  const { at, host, checks, shell, timezone } = found as Record<string, unknown>;
  if (typeof at !== "number" || !Number.isFinite(at) || !Array.isArray(checks) || typeof shell !== "object" || shell === null) return null;
  const { keys, running, command } = shell as Record<string, unknown>;
  if (!Array.isArray(keys) || typeof running !== "boolean") return null;
  return {
    checks: checks.slice(0, MAX_CHECKS).flatMap((check): PondCheck[] => {
      const { name, light, text: words } = (check ?? {}) as Record<string, unknown>;
      return text(name) !== undefined && LIGHTS.has(light) && text(words) !== undefined ? [{ name: name as string, light: light as PondLight, text: words as string }] : [];
    }),
    shell: { keys: keys.slice(0, MAX_KEYS).flatMap((key) => (text(key) === undefined ? [] : [key as string])), running, command: text(command) ?? null },
    host: text(host) ?? null,
    timezone: text(timezone) ?? "",
    stale: now - at > STALE_MS,
  };
}
