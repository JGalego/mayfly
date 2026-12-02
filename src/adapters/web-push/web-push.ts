// Sends a notification to a browser through its push service, such as Apple's or Google's. The message is encrypted for that browser
// alone (RFC 8291), so the service passes on what it can't read, and signed with the sender's own key (VAPID, RFC 8292).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

/** The sender's own pair of keys, in base64url: a browser subscribes to the public one, and takes messages signed by the other. */
export interface PushKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

/** Where a browser takes messages, and the keys it reads them with, as its PushSubscription gives them. */
export interface PushSubscription {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

export interface PushPorts {
  readonly fetch: typeof fetch;
  readonly now: () => number;
}

const CURVE = "prime256v1";
const RECORD_SIZE = 4096;
// The push services ask for a way to reach whoever sends: the project's own address, never the owner's.
const CONTACT = "https://github.com/mayfly-labs/pond";
const SIGNED_FOR_S = 12 * 3600;
// How long a push service keeps a message for a phone that is off.
const KEPT_S = 24 * 3600;
const ANSWERS_WITHIN_MS = 10_000;
const GONE: ReadonlySet<number> = new Set([404, 410]);

export function createPushKeys(): PushKeys {
  const pair = createECDH(CURVE);
  const publicKey = pair.generateKeys("base64url");
  return { publicKey, privateKey: pair.getPrivateKey("base64url") };
}

/** Sends the words, and says whether the browser still takes messages there. Throws when the push service refuses for another reason. */
export async function sendPush(to: PushSubscription, words: string, keys: PushKeys, { fetch, now }: PushPorts): Promise<"sent" | "gone"> {
  const response = await fetch(to.endpoint, {
    method: "POST",
    headers: {
      authorization: `vapid t=${token(new URL(to.endpoint).origin, keys, now())}, k=${keys.publicKey}`,
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(KEPT_S),
      urgency: "high",
    },
    body: new Uint8Array(encrypted(Buffer.from(words), to)),
    // The address is the browser's to give: it takes the message itself, or not at all.
    redirect: "error",
    signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
  });
  if (GONE.has(response.status)) return "gone";
  if (!response.ok) throw new Error(`The push service answered ${response.status}`);
  return "sent";
}

/** One record of aes128gcm for the subscription, under a key agreed afresh for this message. */
export function encrypted(words: Buffer, { p256dh, auth }: PushSubscription, fixed?: { readonly salt: Buffer; readonly privateKey: Buffer }): Buffer {
  const sender = createECDH(CURVE);
  if (fixed === undefined) sender.generateKeys();
  else sender.setPrivateKey(fixed.privateKey);
  const salt = fixed?.salt ?? randomBytes(16);
  const receiver = Buffer.from(p256dh, "base64url");
  const senderPublic = sender.getPublicKey();
  const secret = derived(sender.computeSecret(receiver), Buffer.from(auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), receiver, senderPublic]), 32);
  const key = derived(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = derived(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  // The byte 2 ends the last record, which is the only one here.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([words, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(RECORD_SIZE);
  header.writeUInt8(senderPublic.length, 4);
  return Buffer.concat([salt, header, senderPublic, sealed]);
}

function derived(secret: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, salt, info, length));
}

/** A JSON Web Token that says, signed with the sender's key, which push service it is for and until when. */
function token(audience: string, { publicKey, privateKey }: PushKeys, now: number): string {
  const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: Math.floor(now / 1000) + SIGNED_FOR_S, sub: CONTACT })}`;
  const point = Buffer.from(publicKey, "base64url");
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: privateKey, x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
