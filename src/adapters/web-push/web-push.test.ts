import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createECDH, createPublicKey, verify } from "node:crypto";
import { createPushKeys, encrypted, sendPush, type PushKeys, type PushSubscription } from "./web-push.ts";

const bytes = (text: string): Buffer => Buffer.from(text, "base64url");
const SENDER = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const SENDER_PUBLIC = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const RECEIVER: PushSubscription = {
  endpoint: "https://web.push.apple.com/abc",
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};

describe("a push message", () => {
  it("is encrypted as the example in RFC 8291 is, byte for byte", () => {
    const body = encrypted(bytes("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"), RECEIVER, { salt: bytes("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: bytes(SENDER) });

    const header = Buffer.concat([bytes("DGv6ra1nlYgDCS1FRnbzlw"), Buffer.from([0, 0, 16, 0, 65]), bytes(SENDER_PUBLIC)]);
    assert.deepEqual(body.subarray(0, header.length), header);
    assert.equal(body.subarray(header.length).toString("base64url"), "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ");
  });

  it("is encrypted afresh each time", () => {
    const [first, second] = [encrypted(Buffer.from("hi"), RECEIVER), encrypted(Buffer.from("hi"), RECEIVER)];

    assert.notDeepEqual(first, second);
  });

  it("goes to the subscription's address, signed with the sender's key for that push service alone, and for half a day at most", async () => {
    const keys = createPushKeys();
    const sent: { url: string; init: RequestInit }[] = [];

    const result = await sendPush(RECEIVER, "hi", keys, { fetch: async (url, init) => (sent.push({ url: String(url), init: init ?? {} }), new Response(null, { status: 201 })), now: () => 1_000_000_000 });

    assert.equal(result, "sent");
    const [{ url, init } = { url: "", init: {} as RequestInit }] = sent;
    const headers = init.headers as Record<string, string>;
    assert.equal(url, RECEIVER.endpoint);
    assert.deepEqual([init.method, init.redirect, headers["content-encoding"], headers.ttl, headers.urgency], ["POST", "error", "aes128gcm", "86400", "high"]);
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.authorization ?? "") ?? [];
    assert.equal(key, keys.publicKey);
    const [head, claims, signature] = (token ?? "").split(".");
    assert.deepEqual(JSON.parse(bytes(claims ?? "").toString()), { aud: "https://web.push.apple.com", exp: 1_000_000 + 12 * 3600, sub: "https://github.com/mayfly-labs/pond" });
    assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKeyOf(keys), dsaEncoding: "ieee-p1363" }, bytes(signature ?? "")));
  });

  it("says when the subscription is gone, and fails on any other refusal", async () => {
    const keys = createPushKeys();
    const answering = (status: number) => sendPush(RECEIVER, "hi", keys, { fetch: async () => new Response(null, { status }), now: Date.now });

    assert.equal(await answering(404), "gone");
    assert.equal(await answering(410), "gone");
    await assert.rejects(answering(403), /403/);
  });
});

function publicKeyOf({ publicKey }: PushKeys) {
  const point = bytes(publicKey);
  assert.equal(point.length, createECDH("prime256v1").generateKeys().length);
  return createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
}
