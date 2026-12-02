// Tells the owner's devices when the Pond needs them, through their browsers' push services. Nothing is sent, nor looked at, until a
// device turns alerts on, and what is sent only that device can read.
import { createHash } from "node:crypto";
import { readJson, writeJson } from "../../adapters/json-file/json-file.ts";
import { createPushKeys, type PushKeys, type PushSubscription } from "../../adapters/web-push/web-push.ts";
import type { AlertPorts } from "../shared/pond-status.ts";

/** Something that needs the owner, named so it is told once however its words change, as the days left on a key do. */
export interface Trouble {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

/** Where troubles are found, each by its name. One that can't tell says null, or throws, which neither starts nor ends a trouble. */
export type AlertSources = Readonly<Record<string, () => Promise<readonly Trouble[] | null>>>;

export interface AlertsPorts {
  /** Where the devices and the sender's keys are kept. Not in the backups: a new Pond's devices turn alerts on for themselves. */
  readonly file: string;
  readonly sources: AlertSources;
  /** The id of the paired device whose request is being handled. */
  readonly asker: () => Promise<string | undefined>;
  /** The ids of the devices still paired. */
  readonly phones: () => Promise<readonly string[]>;
  readonly send: (to: PushSubscription, words: string, keys: PushKeys) => Promise<"sent" | "gone">;
}

export interface Alerts extends AlertPorts {
  /** Looks once, and tells of each trouble that has lasted. */
  check(): Promise<void>;
}

// How many looks a trouble lasts before it's told, and is gone before it may be told again: apps are briefly down as they start.
const LOOKS = 5;
const MAX_ADDRESS = 2048;
// The push services of the browsers: Chrome's, Firefox's, Safari's and Edge's. The Pond sends to no other address a page gives it.
const SERVICES: readonly string[] = ["fcm.googleapis.com", ".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];
const UNKNOWN = "This browser's push service isn't one the Pond knows";
const NOT_TAKEN = "The push service didn't take it so try again";
const WELCOME = { title: "Alerts are on", body: "Your Pond will tell this device when it needs you.", tag: "alerts" };

interface Device extends PushSubscription {
  readonly phone: string;
}

interface Kept {
  readonly keys?: PushKeys;
  readonly devices: readonly Device[];
  /** The troubles already told, so a restart doesn't tell them again. */
  readonly told: readonly string[];
}

interface Message {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
}

export async function pondAlerts({ file, sources, asker, phones, send }: AlertsPorts): Promise<Alerts> {
  let kept: Kept = { devices: [], told: [], ...((await readJson(file)) as Partial<Kept> | undefined) };
  const keep = async (next: Partial<Kept>): Promise<void> => {
    kept = { ...kept, ...next };
    await writeJson(file, kept);
  };
  // One thing at a time, so a look and a device turning alerts on never overwrite each other's changes.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = last.then(work);
    last = done.catch(() => undefined);
    return done;
  };
  const keys = async (): Promise<PushKeys> => {
    if (kept.keys === undefined) await keep({ keys: createPushKeys() });
    return kept.keys as PushKeys;
  };
  const without = async (gone: (device: Device) => boolean): Promise<void> => {
    if (kept.devices.some(gone)) await keep({ devices: kept.devices.filter((device) => !gone(device)) });
  };
  const forgetUnpaired = async (): Promise<void> => {
    const paired = await phones();
    await without((device) => !paired.includes(device.phone));
  };
  /** Sends to every device, and says whether any push service was reached. */
  const tell = async (message: Message): Promise<boolean> => {
    const signing = await keys();
    const results = await Promise.all(kept.devices.map(async (device) => ({ device, result: await send(device, JSON.stringify(message), signing).catch(() => undefined) })));
    await without((device) => results.some((sent) => sent.result === "gone" && sent.device === device));
    return results.some((sent) => sent.result !== undefined);
  };

  const lasted = new Map<string, number>();
  const away = new Map<string, number>();
  const found = async (source: string, troubles: readonly Trouble[]): Promise<void> => {
    const now = new Set(troubles.map((trouble) => `${source}:${trouble.id}`));
    for (const { id, title, text } of troubles) {
      const tag = `${source}:${id}`;
      away.delete(tag);
      lasted.set(tag, (lasted.get(tag) ?? 0) + 1);
      if ((lasted.get(tag) ?? 0) < LOOKS || kept.told.includes(tag)) continue;
      if (await tell({ title, body: text.replaceAll("`", ""), tag })) await keep({ told: [...kept.told, tag] });
    }
    for (const tag of new Set([...lasted.keys(), ...kept.told])) {
      if (!tag.startsWith(`${source}:`) || now.has(tag)) continue;
      lasted.delete(tag);
      if (!kept.told.includes(tag)) continue;
      away.set(tag, (away.get(tag) ?? 0) + 1);
      if ((away.get(tag) ?? 0) >= LOOKS) await keep({ told: kept.told.filter((told) => told !== tag) });
    }
  };

  return {
    view: () => inTurn(async () => ({ key: (await keys()).publicKey, on: kept.devices.map((device) => subscriptionHash(device.endpoint)) })),
    async on(subscription) {
      if (!isOfAPushService(subscription)) return UNKNOWN;
      const phone = await asker();
      if (phone === undefined) return "Turn alerts on from a paired device";
      return inTurn(async () => {
        const result = await send(subscription, JSON.stringify(WELCOME), await keys()).catch(() => undefined);
        if (result !== "sent") return NOT_TAKEN;
        const others = kept.devices.filter((device) => device.phone !== phone && device.endpoint !== subscription.endpoint);
        await keep({ devices: [...others, { ...subscription, phone }] });
        return undefined;
      });
    },
    off: (endpoint) =>
      inTurn(async () => {
        await without((device) => device.endpoint === endpoint);
        return undefined;
      }),
    check: () =>
      inTurn(async () => {
        await forgetUnpaired();
        if (kept.devices.length === 0) {
          lasted.clear();
          if (kept.told.length > 0) await keep({ told: [] });
          return;
        }
        for (const [source, look] of Object.entries(sources)) {
          const troubles = await look().catch(() => null);
          if (troubles !== null) await found(source, troubles);
        }
      }),
  };
}

/** How a page finds its own subscription among those the Pond keeps, without the Pond showing any of their addresses. */
export function subscriptionHash(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex");
}

function isOfAPushService({ endpoint, p256dh, auth }: PushSubscription): boolean {
  if (endpoint.length > MAX_ADDRESS || !URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username, password } = new URL(endpoint);
  const known = SERVICES.some((service) => (service.startsWith(".") ? hostname.endsWith(service) : hostname === service));
  const point = Buffer.from(p256dh, "base64url");
  return known && protocol === "https:" && port === "" && username === "" && password === "" && point.length === 65 && point[0] === 4 && Buffer.from(auth, "base64url").length === 16;
}
