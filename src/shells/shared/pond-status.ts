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

/** Where the Pond's backups go: a bucket on S3-compatible storage the owner picks, and what unlocks it. Never shown back. */
export interface BackupInput {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
  /** What restic encrypts the backups with. Without it nobody can read them, Mayfly included. */
  readonly password: string;
}

/** How the backups are doing, as the page shows them: where they go, and how the last one ended. */
export interface BackupView {
  readonly configured: boolean;
  readonly endpoint: string | null;
  readonly bucket: string | null;
  readonly running: boolean;
  /** The last one that ended: when, and what went wrong, if anything. */
  readonly last: { readonly at: number; readonly problem: string | null } | null;
}

export interface BackupPorts {
  status(): Promise<BackupView>;
  /** Keeps where to back up to, and what unlocks it, or what stands in the way. */
  save(settings: BackupInput): Promise<string | undefined>;
  /** Backs up now, and says what stood in the way, if anything. */
  now(): Promise<string | undefined>;
  /** Forgets where the backups go. What is already there stays. */
  remove(): Promise<string | undefined>;
  /** Brings the latest backup there onto a Pond with no apps, and goes on backing up there, or says what stood in the way. */
  restore(settings: BackupInput): Promise<string | undefined>;
}

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const TOKEN = /^[\x21-\x7e]{1,200}$/;
/** Long enough that it is a password, and short enough to type. */
export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;

/**
 * What the owner typed, checked: an address of the storage, a bucket's name, the two keys, and a password for the backups. The
 * address may be a computer at home, so `http` is taken as well as `https`, but nothing with a login or a path of its own.
 */
export function parseBackupInput(given: unknown): BackupInput | { readonly problem: string } {
  const { endpoint, bucket, accessKey, secretKey, password } = (given ?? {}) as Record<string, unknown>;
  if (![endpoint, bucket, accessKey, secretKey, password].every((part) => typeof part === "string")) return { problem: "Fill in every field" };
  let address: URL;
  try {
    address = new URL((endpoint as string).trim());
  } catch {
    return { problem: "That is not an address" };
  }
  if ((address.protocol !== "https:" && address.protocol !== "http:") || address.username !== "" || address.password !== "" || (address.pathname !== "/" && address.pathname !== "") || address.search !== "" || address.hash !== "") {
    return { problem: "Use the storage's address alone such as https://s3.example.com" };
  }
  const name = (bucket as string).trim();
  if (!BUCKET.test(name)) return { problem: "That is not a bucket's name" };
  const keys = [(accessKey as string).trim(), (secretKey as string).trim()];
  if (!keys.every((key) => TOKEN.test(key))) return { problem: "A key has no spaces" };
  if ((password as string).length < MIN_PASSWORD || (password as string).length > MAX_PASSWORD) return { problem: `Use a password of at least ${MIN_PASSWORD} characters` };
  return { endpoint: address.origin, bucket: name, accessKey: keys[0] as string, secretKey: keys[1] as string, password: password as string };
}

/** Where a browser takes notifications, and the keys it reads them with, as its PushSubscription gives them. */
export interface AlertSubscription {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

/** The key a page subscribes to the Pond's alerts with, and the SHA-256 of each address the Pond sends them to, in hex. */
export interface AlertsView {
  readonly key: string;
  readonly on: readonly string[];
}

export interface AlertPorts {
  view(): Promise<AlertsView>;
  /** Sends alerts to the asking device from now on, beginning with one that says so, or says what stood in the way. */
  on(subscription: AlertSubscription): Promise<string | undefined>;
  off(endpoint: string): Promise<string | undefined>;
}

/** What the page may ask a Pond to do. Each answers with what stood in the way, or nothing when it is done. */
export interface PondPorts {
  status(): Promise<PondView | null>;
  /** Turns the shell on with these public keys, one a line, or off with none. */
  shell(keys: string | null): Promise<string | undefined>;
  /** Looks for the next image and switches to it now, unless it is one that failed here before. */
  update(): Promise<string | undefined>;
  power(action: "restart" | "shutdown"): Promise<string | undefined>;
  /** Where the Pond's backups go, and backing up. */
  readonly backup: BackupPorts;
  /** Notifications to the owner's devices when the Pond needs them. */
  readonly alerts: AlertPorts;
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
