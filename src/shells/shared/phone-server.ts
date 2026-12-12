import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import type { ForAsker, FromUi, ToUi } from "./messages.ts";
import { forOwner } from "./owner-page.ts";
import type { Pages } from "./pages.ts";
import { forPhone, phoneMayAsk } from "./phone-page.ts";
import { MESSAGE_KEY } from "./phone/link.ts";

// Four 5 MB photos, the most a request takes, in base64, with room for the words.
const MAX_MESSAGE = 28 * 1024 * 1024;
const MAX_PAIRING = 1024;
// A phone page holds one stream, and a few more while a phone wakes up and connects again before the old one has ended.
const MAX_STREAMS = 3;
// Plenty for the owner's phones, and a bound on what anyone on the tailnet can hold open.
const MAX_CONNECTIONS = 64;
// The keys of a device's last messages, for one sent again when its answer went missing: far more than it has on the way at once.
const KEPT_KEYS = 32;
const KEY = /^[0-9a-f]{32}$/;
// What a pairing code may hold, as it goes into the page.
const CODE = /^[\w-]{1,64}$/;
const MANIFEST = "manifest.webmanifest";
const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

/** What a paired device may do: all the owner may, or only what a phone may. */
export type Device = "owner" | "phone";

/** The device whose request is being handled. Notices and errors of the computer's, or an owner's, can name people and the mail account. */
interface Asker {
  readonly token: string;
  readonly device: Device;
}

export interface PageFile {
  readonly type: string;
  readonly body: Uint8Array;
}

export interface PhoneServerPorts {
  /** Takes a message as the controller takes one from Mayfly's tab. */
  readonly handle: (message: unknown) => Promise<void>;
  readonly pages: Pick<Pages, "open">;
  readonly phones: {
    /** Pairs the phone that brought the code, and returns the token it keeps. Throws when the code doesn't work. */
    pair(code: string, name: string): Promise<string>;
    /** What the device with this token may do, or null for none, as when it's forgotten. */
    device(token: string): Promise<Device | null>;
    /** Pairs an owner's device with the recovery code, and returns its token. Throws when the code doesn't work. */
    recover?(code: string, name: string): Promise<string>;
    /** A code for the Home Screen icon of an owner's device. */
    homeScreen?(): Promise<string>;
  };
  /** One of the page's files, by name: the phone page's, or on a Pond, the owner's. */
  readonly file: (name: string) => Promise<PageFile | undefined>;
  /** The page is the owner's, as on a Pond, where the owner has no screen but their devices, each of them the owner's. */
  readonly ownerPage?: true;
}

// The page's own kinds of file, and nothing else, such as its sources.
const PAGE_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

/** The phone page's files, from the folder the build puts them in. */
export function pageFiles(folder: string): PhoneServerPorts["file"] {
  return async (name) => {
    const type = PAGE_TYPES[extname(name)];
    if (type === undefined) return undefined;
    try {
      return { type, body: await readFile(join(folder, name)) };
    } catch {
      return undefined;
    }
  };
}

export interface PhoneServer {
  readonly port: number;
  /** Tells the device whose request is being handled something for it alone. Says whether there was one to tell. */
  tell(message: ForAsker): boolean;
  /** The token of the device whose request is being handled, or undefined outside one. */
  asking(): string | undefined;
  close(): Promise<void>;
}

/**
 * Serves the phone page on loopback, for Tailscale Serve to put on the private network. Any request may come from anyone
 * who reaches the port, so everything but the page's files and pairing needs a paired phone's token.
 */
export async function startPhoneServer(ports: PhoneServerPorts, candidates: readonly number[]): Promise<PhoneServer> {
  const streams = new Map<string, ServerResponse[]>();
  const asking = new AsyncLocalStorage<Asker>();
  const taken = new Map<string, string[]>();
  const server = createServer((request, response) => {
    answer(request, response, ports, { streams, asking, taken }).catch(() => end(response, 500));
  });
  server.maxConnections = MAX_CONNECTIONS;
  const port = await listenOnFirstFree(server, candidates);
  return {
    port,
    tell(message) {
      const asker = asking.getStore();
      if (asker === undefined) return false;
      for (const response of streams.get(asker.token) ?? []) if (!response.writableEnded) response.write(`${JSON.stringify(message)}\n`);
      return true;
    },
    asking: () => asking.getStore()?.token,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        // The phones' event streams never end on their own.
        server.closeAllConnections();
      }),
  };
}

interface Listening {
  /** Each device's open event streams, by its token. */
  readonly streams: Map<string, ServerResponse[]>;
  readonly asking: AsyncLocalStorage<Asker>;
  /** The keys of each device's last messages, by its token. */
  readonly taken: Map<string, string[]>;
}

async function answer(request: IncomingMessage, response: ServerResponse, ports: PhoneServerPorts, listening: Listening): Promise<void> {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
  const { pathname: path, searchParams } = new URL(request.url ?? "/", "http://phone");
  const route = `${request.method} ${path}`;
  if (route === "POST /pair") return pair(request, response, ports.phones.pair);
  if (route === "POST /recover" && ports.phones.recover !== undefined) return pair(request, response, ports.phones.recover);
  if (route === "POST /home-screen" && ports.phones.homeScreen !== undefined) return homeScreen(request, response, ports.phones);
  if (path === "/events" || path === "/messages") {
    const token = bearerToken(request);
    const device = token === undefined ? null : await ports.phones.device(token);
    if (token === undefined || device === null) return end(response, 401);
    if (route === "GET /events") return stream({ token, device }, response, ports, listening);
    if (route === "POST /messages") return take({ token, device }, request, response, ports, listening);
    return end(response, 405);
  }
  if (request.method !== "GET") return end(response, 405);
  // A Pond's first release served the owner's page at /owner/: its pairing links and Home Screen icons find it here, with their codes.
  if (ports.ownerPage && (path === "/owner" || path.startsWith("/owner/"))) return void response.writeHead(301, { location: path.slice("/owner".length) || "/" }).end();
  const code = ports.ownerPage ? searchParams.get("home") : null;
  if (code !== null && CODE.test(code) && (path === "/" || path === `/${MANIFEST}`)) return serveForHomeScreen(path, code, response, ports.file);
  return serveFile(path, response, ports.file);
}

async function homeScreen(request: IncomingMessage, response: ServerResponse, phones: PhoneServerPorts["phones"]): Promise<void> {
  const token = bearerToken(request);
  if (token === undefined || (await phones.device(token)) !== "owner") return end(response, 401);
  json(response, 200, { code: await phones.homeScreen!() });
}

// An iPhone's Home Screen app keeps its own storage, so it starts unpaired. The page it's added from names a manifest that
// starts it with a code, which it trades for a token of its own. Not a cookie: every app on this host would be sent it.
async function serveForHomeScreen(path: string, code: string, response: ServerResponse, file: PhoneServerPorts["file"]): Promise<void> {
  const found = await file(path === "/" ? "index.html" : MANIFEST);
  if (found === undefined) return end(response, 404);
  const text = Buffer.from(found.body).toString("utf8");
  const body =
    path === "/"
      ? text.replace(`href="${MANIFEST}"`, `href="${MANIFEST}?home=${code}"`)
      : JSON.stringify({ ...(JSON.parse(text) as object), start_url: `/?home=${code}` });
  response.writeHead(200, { "content-type": found.type, "cache-control": "no-store" }).end(body);
}

/** Trades a code for a new device's token: a pairing code, or the recovery code. */
async function pair(request: IncomingMessage, response: ServerResponse, trade: (code: string, name: string) => Promise<string>): Promise<void> {
  const { code } = ((await bodyOf(request, MAX_PAIRING, response)) ?? {}) as { code?: unknown };
  if (typeof code !== "string") return end(response, 400);
  try {
    json(response, 200, { token: await trade(code, phoneName(request.headers["user-agent"] ?? "")) });
  } catch {
    // Nothing more: the phone asks for a new code, and an error's text is the computer's business.
    end(response, 403);
  }
}

// Each device has its own stream, so the controller's one broadcast reaches it as it reaches Mayfly's tab.
async function stream({ token, device }: Asker, response: ServerResponse, ports: PhoneServerPorts, { streams, asking }: Listening): Promise<void> {
  response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
  const open = [...(streams.get(token) ?? []), response];
  for (const oldest of open.splice(0, open.length - MAX_STREAMS)) oldest.end();
  streams.set(token, open);
  // One message after another, as a state waits to check the phone and what follows it mustn't overtake it.
  let last = Promise.resolve();
  const close = ports.pages.open((message) => {
    if (device === "phone" && (message.type === "notice" || message.type === "error") && asking.getStore()?.device !== "phone") return last;
    last = last
      .then(async () => {
        // The controller shows the state after every change, forgetting a phone included, so this is where a forgotten phone stops.
        if (message.type === "state" && (await ports.phones.device(token)) === null) return void response.end();
        write(response, device === "owner" ? forOwner(message) : forPhone(message));
      })
      // A phone that can't be checked hears no more, and the phone connects again. What follows for the others carries on.
      .catch(() => void response.end());
    return last;
  });
  response.on("close", () => {
    close();
    const left = (streams.get(token) ?? []).filter((kept) => kept !== response);
    if (left.length === 0) streams.delete(token);
    else streams.set(token, left);
  });
  // The state first, so a phone back from sleep catches up by connecting again.
  await ports.handle({ type: "ready" });
}

function write(response: ServerResponse, heard: ToUi | object | null): void {
  if (heard !== null && !response.writableEnded) response.write(`${JSON.stringify(heard)}\n`);
}

async function take(asker: Asker, request: IncomingMessage, response: ServerResponse, ports: PhoneServerPorts, { asking, taken }: Listening): Promise<void> {
  const key = request.headers[MESSAGE_KEY];
  if (key !== undefined && (typeof key !== "string" || !KEY.test(key))) return end(response, 400);
  const message = await bodyOf(request, MAX_MESSAGE, response);
  if (message === undefined) return;
  if (!isMessage(message)) return end(response, 400);
  if (asker.device === "phone" && !phoneMayAsk(message)) return end(response, 403);
  // Sent again for want of an answer: taken already, and acted on once.
  if (key !== undefined && !firstTime(taken, asker.token, key)) return end(response, 202);
  end(response, 202);
  // The work can take minutes: the device follows it on its event stream.
  void asking.run(asker, () => ports.handle(message));
}

/** Whether a device's message key is new, keeping it with the device's last few. */
function firstTime(taken: Map<string, string[]>, token: string, key: string): boolean {
  const keys = taken.get(token) ?? [];
  if (keys.includes(key)) return false;
  taken.set(token, [...keys, key].slice(-KEPT_KEYS));
  return true;
}

async function serveFile(path: string, response: ServerResponse, file: PhoneServerPorts["file"]): Promise<void> {
  const name = path === "/" ? "index.html" : path.slice(1);
  // A plain file name, never a path out of the page's folder.
  const found = /^\w[\w.-]*$/.test(name) ? await file(name) : undefined;
  if (found === undefined) return end(response, 404);
  response.writeHead(200, { "content-type": found.type, "cache-control": "no-cache" }).end(found.body);
}

function bearerToken(request: IncomingMessage): string | undefined {
  return /^Bearer ([\w-]+)$/.exec(request.headers.authorization ?? "")?.[1];
}

/** The body as JSON, or undefined once it has answered that the body is too big or not JSON. */
async function bodyOf(request: IncomingMessage, limit: number, response: ServerResponse): Promise<unknown> {
  // Refused from its declared length, unread. One that grows past the limit stops being read. Node's request timeout ends a body that never does.
  if (Number(request.headers["content-length"] ?? 0) > limit) return tooBig(response);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) return tooBig(response);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    end(response, 400);
    return undefined;
  }
}

function tooBig(response: ServerResponse): undefined {
  // The connection closes after the answer, so what's left of the body is never read.
  response.setHeader("connection", "close");
  end(response, 413);
  return undefined;
}

function isMessage(value: unknown): value is FromUi {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

/** What kind of phone it is, as its browser says, to tell paired phones apart in Settings. */
function phoneName(userAgent: string): string {
  if (userAgent.includes("iPhone")) return "iPhone";
  if (userAgent.includes("iPad")) return "iPad";
  if (userAgent.includes("Android")) return "Android phone";
  return "Phone";
}

function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
}

function end(response: ServerResponse, status: number): void {
  if (!response.headersSent) response.writeHead(status);
  response.end();
}

async function listenOnFirstFree(server: Server, candidates: readonly number[]): Promise<number> {
  for (const port of candidates) {
    const listening = await new Promise<boolean>((resolve) => {
      const taken = () => resolve(false);
      server.once("error", taken);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", taken);
        resolve(true);
      });
    });
    if (listening) return (server.address() as { port: number }).port;
  }
  throw new Error(`Free one of ports \`${candidates.at(-1)}\` to \`${candidates[0]}\` so the phone page can start`);
}
