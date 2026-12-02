import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PushSubscription } from "../../adapters/web-push/web-push.ts";
import { pondAlerts, subscriptionHash, type AlertSources, type Trouble } from "./alerts.ts";

const phone = subscription("https://web.push.apple.com/phone");
const tablet = subscription("https://fcm.googleapis.com/fcm/send/tablet");
const disk: Trouble = { id: "Disk", title: "Disk", text: "Only `3%` free." };

describe("a Pond's alerts", () => {
  it("send nothing, and look at nothing, until a device turns them on", async () => {
    const { alerts, sent, looked } = await setUp({ pond: [disk] });

    await times(10, alerts.check);

    assert.deepEqual(sent, []);
    assert.equal(looked(), 0);
  });

  it("say they are on, to the device that turned them on, and list it", async () => {
    const { alerts, sent, file } = await setUp();

    assert.equal(await alerts.on(phone), undefined);

    assert.deepEqual(sent, [[phone.endpoint, { title: "Alerts are on", body: "Your Pond will tell this device when it needs you.", tag: "alerts" }]]);
    assert.deepEqual((await alerts.view()).on, [subscriptionHash(phone.endpoint)]);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  });

  it("keep one key pair, which the page subscribes with", async () => {
    const { alerts, file, again } = await setUp();

    const { key } = await alerts.view();
    await alerts.on(phone);

    assert.equal((await (await again()).view()).key, key);
    assert.equal((JSON.parse(await readFile(file, "utf8")) as { keys: { publicKey: string } }).keys.publicKey, key);
  });

  it("take an address of a browser's push service alone, so the Pond calls nowhere else", async () => {
    const { alerts, sent } = await setUp();
    const elsewhere = ["https://example.com/push", "http://web.push.apple.com/x", "https://web.push.apple.com:8443/x", "https://me@fcm.googleapis.com/x", "https://push.apple.com.example.com/x", "https://127.0.0.1/x"];

    for (const endpoint of elsewhere) assert.equal(await alerts.on({ ...phone, endpoint }), "This browser's push service isn't one the Pond knows", endpoint);
    assert.equal(await alerts.on({ ...phone, p256dh: "short" }), "This browser's push service isn't one the Pond knows");
    assert.deepEqual(sent, []);
  });

  it("aren't kept when the push service doesn't take the first one", async () => {
    const { alerts } = await setUp({ refusing: true });

    assert.equal(await alerts.on(phone), "The push service didn't take it so try again");
    assert.deepEqual((await alerts.view()).on, []);
  });

  it("tell of a trouble once, after it has lasted, to every device that turned them on", async () => {
    const { alerts, sent, as, set } = await setUp();
    await alerts.on(phone);
    as("2");
    await alerts.on(tablet);
    sent.length = 0;
    set({ pond: [disk] });

    await times(4, alerts.check);
    assert.deepEqual(sent, []);
    await times(20, alerts.check);

    const said = { title: "Disk", body: "Only 3% free.", tag: "pond:Disk" };
    assert.deepEqual(sent, [[phone.endpoint, said], [tablet.endpoint, said]]);
  });

  it("don't tell again after a restart, and do once the trouble has gone for as long and come back", async () => {
    const { alerts, sent, again, set } = await setUp({ pond: [disk] });
    await alerts.on(phone);
    await times(5, alerts.check);
    sent.length = 0;

    const restarted = await again();
    await times(10, restarted.check);
    set({ pond: [] });
    await times(2, restarted.check);
    set({ pond: [disk] });
    await times(10, restarted.check);
    assert.deepEqual(sent, []);

    set({ pond: [] });
    await times(5, restarted.check);
    set({ pond: [disk] });
    await times(5, restarted.check);
    assert.equal(sent.length, 1);
  });

  it("take no word from the Pond as neither trouble nor its end", async () => {
    const { alerts, sent, set } = await setUp({ pond: [disk] });
    await alerts.on(phone);
    await times(5, alerts.check);
    sent.length = 0;

    set({ pond: null });
    await times(10, alerts.check);
    set({ pond: [disk] });
    await times(10, alerts.check);

    assert.deepEqual(sent, []);
  });

  it("tell of an app that is down beside what the Pond says, and look at each though the other fails", async () => {
    const { alerts, sent, set } = await setUp();
    await alerts.on(phone);
    sent.length = 0;
    set({ pond: "fails", apps: [{ id: "lunch", title: "lunch", text: "Isn't running." }] });

    await times(5, alerts.check);

    assert.deepEqual(sent.map(([, said]) => said), [{ title: "lunch", body: "Isn't running.", tag: "apps:lunch" }]);
  });

  it("try again later when no device could be reached", async () => {
    const { alerts, sent, reach } = await setUp({ pond: [disk] });
    await alerts.on(phone);
    sent.length = 0;

    reach(false);
    await times(8, alerts.check);
    reach(true);
    await times(3, alerts.check);

    assert.equal(sent.length, 1);
  });

  it("forget a device that is forgotten, or whose browser no longer takes them", async () => {
    const { alerts, sent, as, forget, gone, set } = await setUp();
    await alerts.on(phone);
    as("2");
    await alerts.on(tablet);
    sent.length = 0;

    forget("1");
    gone(tablet.endpoint);
    set({ pond: [disk] });
    await times(5, alerts.check);

    assert.deepEqual(sent.map(([endpoint]) => endpoint), [tablet.endpoint]);
    assert.deepEqual((await alerts.view()).on, []);
  });

  it("go off for a device that turns them off", async () => {
    const { alerts, sent, set } = await setUp();
    await alerts.on(phone);
    sent.length = 0;

    assert.equal(await alerts.off(phone.endpoint), undefined);
    set({ pond: [disk] });
    await times(10, alerts.check);

    assert.deepEqual(sent, []);
  });

  it("keep one subscription for each device, the newest", async () => {
    const { alerts } = await setUp();
    await alerts.on(phone);
    await alerts.on(tablet);

    assert.deepEqual((await alerts.view()).on, [subscriptionHash(tablet.endpoint)]);
  });

  it("are for a paired device alone", async () => {
    const { alerts, as } = await setUp();
    as(undefined);

    assert.equal(await alerts.on(phone), "Turn alerts on from a paired device");
  });
});

function subscription(endpoint: string): PushSubscription {
  return { endpoint, p256dh: createECDH("prime256v1").generateKeys("base64url"), auth: randomBytes(16).toString("base64url") };
}

async function times(count: number, check: () => Promise<void>): Promise<void> {
  for (let done = 0; done < count; done++) await check();
}

interface Seen {
  readonly pond?: readonly Trouble[] | null | "fails";
  readonly apps?: readonly Trouble[] | null;
  readonly refusing?: boolean;
}

async function setUp(first: Seen = {}) {
  const file = join(await mkdtemp(join(tmpdir(), "mayfly-alerts-")), "push.json");
  const sent: [string, unknown][] = [];
  const paired = new Set(["1", "2"]);
  const left = new Set<string>();
  let seen = first;
  let asking: string | undefined = "1";
  let reachable = true;
  let looks = 0;
  const sources: AlertSources = {
    pond: async () => {
      looks++;
      if (seen.pond === "fails") throw new Error("no status");
      return seen.pond === undefined ? [] : seen.pond;
    },
    apps: async () => (seen.apps === undefined ? [] : seen.apps),
  };
  const again = () =>
    pondAlerts({
      file,
      sources,
      asker: async () => asking,
      phones: async () => [...paired],
      send: async (to, words) => {
        if (first.refusing === true || !reachable) throw new Error("refused");
        sent.push([to.endpoint, JSON.parse(words)]);
        return left.has(to.endpoint) ? "gone" : "sent";
      },
    });
  return {
    alerts: await again(),
    again,
    file,
    sent,
    looked: () => looks,
    set: (next: Seen) => (seen = next),
    as: (phone: string | undefined) => (asking = phone),
    forget: (phone: string) => paired.delete(phone),
    gone: (endpoint: string) => left.add(endpoint),
    reach: (now: boolean) => (reachable = now),
  };
}
