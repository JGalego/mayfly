import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startControl, type Control, type ControlPorts } from "./control.ts";

const controls: Control[] = [];
after(() => Promise.all(controls.map((control) => control.close())));

const PORTS: ControlPorts = {
  healthy: async () => true,
  ownerPairing: async () => ({ url: "https://pond.tail1a2b.ts.net:38099/#pair=code", expires: 1234 }),
  recoveryWorks: async (code) => code === "RECOV-ERYCO",
  ownerPaired: async () => false,
  saveState: async () => undefined,
  backUp: async () => undefined,
};

async function start(ports: Partial<ControlPorts> = {}) {
  const path = join(await mkdtemp(join(tmpdir(), "mayfly-control-")), "control.sock");
  controls.push(await startControl(path, { ...PORTS, ...ports }));
  return path;
}

function ask(socketPath: string, method: string, path: string, body?: object): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const asked = request({ socketPath, method, path }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }));
    });
    asked.on("error", reject);
    asked.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe("Mayfly's control socket on a Pond", () => {
  it("keeps the state when the update asks, and says so only once it has", async () => {
    let kept = 0;
    const socket = await start({ saveState: async () => void (kept += 1) });

    assert.deepEqual(await ask(socket, "POST", "/save-state"), { status: 200, body: { saved: true } });
    assert.equal(kept, 1);
    assert.equal((await ask(await start({ saveState: async () => Promise.reject(new Error("disk full")) }), "POST", "/save-state")).status, 500);
  });

  it("backs the Pond up when the night's timer asks, and says what stood in the way", async () => {
    assert.deepEqual(await ask(await start(), "POST", "/backup"), { status: 200, body: { backedUp: true } });
    assert.deepEqual(await ask(await start({ backUp: async () => "Set up backups first" }), "POST", "/backup"), { status: 409, body: { problem: "Set up backups first" } });
  });

  it("says whether Mayfly is well, for the health check", async () => {
    const well = await start();
    const unwell = await start({ healthy: async () => false });

    assert.deepEqual(await ask(well, "GET", "/healthz"), { status: 200, body: { ok: true } });
    assert.equal((await ask(unwell, "GET", "/healthz")).status, 503);
  });

  it("gives setup a link that pairs the owner's device, or what stands in the way", async () => {
    const ready = await start();
    const notYet = await start({ ownerPairing: async () => ({ problem: "Turn on HTTPS in Tailscale's DNS settings" }) });

    assert.deepEqual(await ask(ready, "POST", "/owner-pairing"), { status: 200, body: { url: "https://pond.tail1a2b.ts.net:38099/#pair=code", expires: 1234 } });
    assert.deepEqual(await ask(notYet, "POST", "/owner-pairing"), { status: 409, body: { problem: "Turn on HTTPS in Tailscale's DNS settings" } });
  });

  it("tells setup whether a device of the owner's has paired, which ends it", async () => {
    const before = await start();
    const after = await start({ ownerPaired: async () => true });

    assert.deepEqual((await ask(before, "GET", "/owner-paired")).body, { paired: false });
    assert.deepEqual((await ask(after, "GET", "/owner-paired")).body, { paired: true });
  });

  it("checks the recovery code for setup", async () => {
    const path = await start();

    assert.deepEqual((await ask(path, "POST", "/recovery-works", { code: "RECOV-ERYCO" })).body, { works: true });
    assert.deepEqual((await ask(path, "POST", "/recovery-works", { code: "WRONG" })).body, { works: false });
    assert.equal((await ask(path, "POST", "/recovery-works", {})).status, 400);
  });

  it("is a socket only its user can reach, and takes the place of one a stopped Mayfly left", async () => {
    const folder = await mkdtemp(join(tmpdir(), "mayfly-control-"));
    const path = join(folder, "control.sock");
    await writeFile(path, "left behind");

    controls.push(await startControl(path, PORTS));

    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await ask(path, "GET", "/healthz")).status, 200);
  });
});
