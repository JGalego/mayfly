import { chmod, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const MAX_BODY = 1024;

export interface ControlPorts {
  /** Whether Mayfly is well: it answers, and can read its state. */
  healthy(): Promise<boolean>;
  /** A link that pairs an owner's device, for setup to show, or what stands in the way, said for the owner. */
  ownerPairing(): Promise<{ readonly url: string; readonly expires: number } | { readonly problem: string }>;
  /** Whether a code is the owner's recovery code, for setup to let them join the box to their tailnet again. */
  recoveryWorks(code: string): Promise<boolean>;
  /** Whether a device of the owner's is paired, which ends setup. */
  ownerPaired(): Promise<boolean>;
  /** Keeps the state as it is, for the update that is about to switch the Pond to another image: see the state file. */
  saveState(): Promise<void>;
  /** Backs the Pond up, as it does each night before the update: what stood in the way, if anything. */
  backUp(): Promise<string | undefined>;
}

export interface Control {
  close(): Promise<void>;
}

/** Answers setup and the health check on a socket that only Mayfly's user and root can reach: nothing on any network does. */
export async function startControl(path: string, ports: ControlPorts): Promise<Control> {
  // One left by a Mayfly that stopped would hold the path.
  await rm(path, { force: true });
  const server = createServer((request, response) => void answer(request, response, ports).catch(() => send(response, 500, {})));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  await chmod(path, 0o600);
  return { close: () => new Promise((resolve) => server.close(() => resolve())) };
}

async function answer(request: IncomingMessage, response: ServerResponse, ports: ControlPorts): Promise<void> {
  const route = `${request.method} ${request.url}`;
  if (route === "GET /healthz") return (await ports.healthy()) ? send(response, 200, { ok: true }) : send(response, 503, { ok: false });
  if (route === "POST /owner-pairing") {
    const pairing = await ports.ownerPairing();
    return send(response, "problem" in pairing ? 409 : 200, pairing);
  }
  if (route === "GET /owner-paired") return send(response, 200, { paired: await ports.ownerPaired() });
  if (route === "POST /backup") {
    const problem = await ports.backUp();
    return send(response, problem === undefined ? 200 : 409, problem === undefined ? { backedUp: true } : { problem });
  }
  if (route === "POST /save-state") {
    await ports.saveState();
    return send(response, 200, { saved: true });
  }
  if (route === "POST /recovery-works") {
    const { code } = ((await bodyOf(request)) ?? {}) as { code?: unknown };
    if (typeof code !== "string") return send(response, 400, {});
    return send(response, 200, { works: await ports.recoveryWorks(code) });
  }
  send(response, 404, {});
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of request as AsyncIterable<Buffer>) {
    text += chunk.toString("utf8");
    if (text.length > MAX_BODY) return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function send(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}
