import type { FromUi } from "../messages.ts";
import type { ToPhone } from "../phone-page.ts";

// In this page's own storage, which no app can read: its origin's port is the page's alone.
const TOKEN = "mayfly.phone";
const FIRST_WAIT_MS = 1000;
const MOST_WAIT_MS = 15_000;
// Tries at sending a message that finds no way to the computer: half a minute of waiting, as a phone's VPN comes up.
const SEND_TRIES = 6;
// What the computer answers while it's on its way back: Tailscale Serve with Mayfly not yet behind it.
const ON_ITS_WAY = new Set([502, 503, 504]);

/** Whether the phone hears the computer: trying to, yes, not for now, or never again until it pairs. */
export type LinkStatus = "connecting" | "online" | "offline" | "unpaired";

export interface LinkPorts {
  readonly fetch: typeof fetch;
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

export interface Link {
  /**
   * Sends a message to the computer, after the ones before it, trying again for a while when it finds no way there. Throws, saying
   * why in Mayfly's words, never the browser's, when the computer doesn't take it.
   */
  send(message: FromUi): Promise<void>;
  /** Connects again now, as when the phone wakes: a stream that slept may be dead without saying so. */
  wake(): void;
}

/** Trades the code from the computer's QR code for this phone's token, and keeps the token. The owner's recovery code goes to /recover. */
export async function pair(code: string, { fetch, storage }: LinkPorts, at: "/pair" | "/recover" = "/pair"): Promise<void> {
  const response = await fetch(at, { method: "POST", body: JSON.stringify({ code }) });
  const { token } = (await response.json().catch(() => ({}))) as { token?: string };
  if (!response.ok || token === undefined) throw new Error("Show a new code on the computer and scan it again");
  storage.setItem(TOKEN, token);
}

/** The token this device proves itself with, or an empty one for none. */
export function tokenOf({ storage }: LinkPorts): string {
  return storage.getItem(TOKEN) ?? "";
}

export function isPaired({ storage }: LinkPorts): boolean {
  return storage.getItem(TOKEN) !== null;
}

/** Hears the computer's messages for as long as the page is open, connecting again whenever the stream drops. */
export function openLink(ports: LinkPorts, hear: (message: ToPhone) => void, status: (status: LinkStatus) => void): Link {
  let stop = new AbortController();
  let wakeUp = (): void => stop.abort();
  const authorization = (): string => `Bearer ${ports.storage.getItem(TOKEN) ?? ""}`;

  const listen = async (): Promise<void> => {
    status("connecting");
    for (let attempt = 0; ; attempt++) {
      stop = new AbortController();
      const ended = await follow(stop.signal);
      if (ended === "unpaired") {
        ports.storage.removeItem(TOKEN);
        return status("unpaired");
      }
      if (ended === "heard") attempt = 0;
      if (!stop.signal.aborted) status("offline");
      if (!stop.signal.aborted) await pause(waitBefore(attempt), (wake) => (wakeUp = wake));
      wakeUp = () => stop.abort();
    }
  };

  const follow = async (signal: AbortSignal): Promise<"unpaired" | "heard" | "unheard"> => {
    try {
      const response = await ports.fetch("/events", { headers: { authorization: authorization() }, cache: "no-store", signal });
      if (response.status === 401) return "unpaired";
      if (!response.ok || response.body === null) return "unheard";
      status("online");
      const split = lineSplitter((line) => hear(JSON.parse(line) as ToPhone));
      // A reader, not for await: Safari can't iterate a stream.
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (let read = await reader.read(); !read.done; read = await reader.read()) split(read.value);
      return "heard";
    } catch {
      return "unheard";
    }
  };

  // The same key each time a message is sent again, so the computer acts on it once though an answer went missing.
  const deliver = async (message: FromUi): Promise<void> => {
    const key = messageKey();
    for (let attempt = 0; ; attempt++) {
      const headers = { authorization: authorization(), "content-type": "application/json", [MESSAGE_KEY]: key };
      const response = await ports.fetch("/messages", { method: "POST", headers, body: JSON.stringify(message) }).catch(() => undefined);
      if (response !== undefined && !ON_ITS_WAY.has(response.status)) {
        if (!response.ok) throw new Error(REFUSALS[response.status] ?? "Mayfly didn't get that so send it again");
        return;
      }
      if (attempt + 1 >= SEND_TRIES) throw new Error("Mayfly isn't answering so do that again once it's back");
      await pause(waitBefore(attempt), () => {});
    }
  };
  let sending: Promise<unknown> = Promise.resolve();

  void listen();
  return {
    send(message) {
      const sent = sending.then(() => deliver(message));
      sending = sent.catch(() => undefined);
      return sent;
    },
    wake: () => wakeUp(),
  };
}

/** The header a message's key travels in. */
export const MESSAGE_KEY = "idempotency-key";

// From getRandomValues, which a page has on any address, where randomUUID needs HTTPS.
function messageKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const REFUSALS: Readonly<Record<number, string>> = {
  401: "Pair this phone again from Settings on the computer",
  403: "Do that in Mayfly on the computer",
  413: "Send fewer photos and files at a time",
};

/** Splits text that arrives in pieces into whole lines, keeping the start of a line until the rest arrives. */
export function lineSplitter(onLine: (line: string) => void): (text: string) => void {
  let partial = "";
  return (text) => {
    const lines = (partial + text).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) if (line !== "") onLine(line);
  };
}

/** How long to wait before connecting again, doubling with each attempt that didn't reach the computer. */
export function waitBefore(attempt: number): number {
  return Math.min(FIRST_WAIT_MS * 2 ** attempt, MOST_WAIT_MS);
}

function pause(ms: number, onWake: (wake: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    onWake(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
