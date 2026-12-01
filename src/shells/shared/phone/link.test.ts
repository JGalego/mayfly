import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { lineSplitter, openLink, pair, waitBefore, type LinkPorts, type LinkStatus } from "./link.ts";

describe("the phone's link to the computer", () => {
  it("pairs with the code it was given, keeping the token it gets back", async () => {
    const { ports, kept, sent } = fakes(() => Response.json({ token: "phone-token" }));

    await pair("good-code", ports);

    assert.equal(kept.get("mayfly.phone"), "phone-token");
    assert.deepEqual(sent, [{ url: "/pair", body: '{"code":"good-code"}', authorization: null, key: null }]);
  });

  it("asks for a new code when one doesn't work", async () => {
    const { ports } = fakes(() => new Response(null, { status: 403 }));

    await assert.rejects(pair("old-code", ports), /Show a new code on the computer and scan it again/);
  });

  it("hears each line as a message, whole, however the stream breaks it up", () => {
    const heard: string[] = [];
    const split = lineSplitter((line) => heard.push(line));

    split('{"type":"crea');
    split('ted","name":"lunch"}\n{"type":"notice","text":"hi"}\n{"ty');

    assert.deepEqual(heard, ['{"type":"created","name":"lunch"}', '{"type":"notice","text":"hi"}']);
  });

  it("waits longer each time it can't reach the computer, up to 15 seconds", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5].map(waitBefore), [1000, 2000, 4000, 8000, 15000, 15000]);
  });

  it("follows the computer's messages once paired, saying it's online", async () => {
    const { ports } = fakes(() => new Response('{"type":"created","name":"lunch"}\n'), "phone-token");
    const heard: unknown[] = [];
    const statuses: LinkStatus[] = [];

    openLink(ports, (message) => heard.push(message), (status) => statuses.push(status));
    await until(() => heard.length === 1);

    assert.deepEqual(heard, [{ type: "created", name: "lunch" }]);
    assert.deepEqual(statuses.slice(0, 2), ["connecting", "online"]);
  });

  it("forgets its token once the computer no longer knows it", async () => {
    const { ports, kept } = fakes(() => new Response(null, { status: 401 }), "forgotten-token");
    const statuses: LinkStatus[] = [];

    openLink(ports, () => {}, (status) => statuses.push(status));
    await until(() => statuses.includes("unpaired"));

    assert.equal(kept.get("mayfly.phone"), undefined);
  });

  it("sends a message with its token, and says why the computer didn't take it", async () => {
    const replies = [new Response(null, { status: 202 }), new Response(null, { status: 403 })];
    const { ports, sent } = fakes((url) => (url === "/messages" ? (replies.shift() as Response) : new Response("")), "phone-token");
    const link = openLink(ports, () => {}, () => {});

    await link.send({ type: "health" });
    await assert.rejects(link.send({ type: "health" }), /on the computer/);

    const [first] = sent.filter((request) => request.url === "/messages");
    assert.deepEqual({ ...first, key: undefined }, { url: "/messages", body: '{"type":"health"}', authorization: "Bearer phone-token", key: undefined });
    assert.match(first?.key ?? "", /^[0-9a-f]{32}$/);
  });

  it("carries on by itself when its first requests find no way to the computer, as while a phone's VPN comes up", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let reachable = false;
    const { ports, sent } = fakes((url) => (url === "/messages" ? new Response(null, { status: 202 }) : new Response('{"type":"state"}\n')), "phone-token", () => reachable);
    const heard: unknown[] = [];
    const statuses: LinkStatus[] = [];

    const link = openLink(ports, (message) => heard.push(message), (status) => statuses.push(status));
    const asked = link.send({ type: "recovery-code" });
    await settle();
    reachable = true;
    t.mock.timers.tick(1000);
    await settle();
    await asked;

    assert.deepEqual(heard, [{ type: "state" }]);
    assert.deepEqual(statuses.slice(0, 3), ["connecting", "offline", "online"]);
    const messages = sent.filter((request) => request.url === "/messages");
    assert.equal(messages.length, 2);
    assert.equal(messages[0]?.key, messages[1]?.key, "the same key, so the computer acts on it once");
  });

  it("sends again what Tailscale Serve answers while Mayfly is on its way back", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const replies = [new Response(null, { status: 502 }), new Response(null, { status: 202 })];
    const { ports, sent } = fakes((url) => (url === "/messages" ? (replies.shift() as Response) : new Response("")), "phone-token");

    const asked = openLink(ports, () => {}, () => {}).send({ type: "health" });
    await settle();
    t.mock.timers.tick(1000);
    await settle();
    await asked;

    assert.equal(sent.filter((request) => request.url === "/messages").length, 2);
  });

  it("says in its own words that Mayfly isn't answering, never the browser's, once it has tried for half a minute", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { ports, sent } = fakes(() => new Response(""), "phone-token", () => false);

    const asked = assert.rejects(openLink(ports, () => {}, () => {}).send({ type: "health" }), { message: "Mayfly isn't answering so do that again once it's back" });
    for (let wait = 0; wait < 6; wait++) {
      await settle();
      t.mock.timers.tick(15_000);
    }
    await asked;

    assert.equal(sent.filter((request) => request.url === "/messages").length, 6);
  });

  it("sends each message after the one before it, though that one had to be sent again", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let tries = 0;
    const { ports, sent } = fakes(() => new Response(null, { status: 202 }), "phone-token", (url) => url !== "/messages" || ++tries > 1);
    const link = openLink(ports, () => {}, () => {});

    const both = Promise.all([link.send({ type: "health" }), link.send({ type: "ready" })]);
    await settle();
    t.mock.timers.tick(1000);
    await settle();
    await both;

    assert.deepEqual(sent.filter((request) => request.url === "/messages").map((request) => request.body), ['{"type":"health"}', '{"type":"health"}', '{"type":"ready"}']);
  });
});

/** Fakes the computer: what it replies, the token kept, and whether a request finds its way there, failing as Safari's do when not. */
function fakes(reply: (url: string) => Response, token?: string, reachable: (url: string) => boolean = () => true) {
  const kept = new Map<string, string>(token === undefined ? [] : [["mayfly.phone", token]]);
  const sent: { url: string; body: string | null; authorization: string | null; key: string | null }[] = [];
  let streams = 0;
  const ports: LinkPorts = {
    fetch: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      sent.push({ url, body: (init?.body as string | undefined) ?? null, authorization: headers.get("authorization"), key: headers.get("idempotency-key") });
      if (!reachable(url)) throw new TypeError("Load failed");
      // Connecting again never answers, as when the computer sleeps, so each test's link winds down.
      if (url === "/events" && ++streams > 1) return new Promise<Response>(() => {});
      return reply(url);
    },
    storage: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
      removeItem: (key) => void kept.delete(key),
    },
  };
  return { ports, kept, sent };
}

/** Lets what's waiting on the fake computer carry on, as far as it goes without a timer. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
}

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done(), "never happened");
}
