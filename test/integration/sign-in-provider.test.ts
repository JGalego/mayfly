import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { hash } from "bcryptjs";
import { buildDex, DEX_IMAGE, DEX_VOLUME, dexCallback, dexEndSession, dexSettings } from "../../src/adapters/dex/dex.ts";
import { down, play, removeVolume } from "../../src/adapters/podman/podman.ts";
import { appUrl, callbackUrl } from "../../src/core/app-url.ts";
import { buildAuthConfigMap } from "../../src/core/auth-config-map.ts";
import { buildProxyConfigMap } from "../../src/core/auth-proxy-container.ts";
import { buildAuthSecret } from "../../src/core/auth-secret.ts";
import { HARDENED } from "../../src/core/hardening.ts";
import type { KubeObject } from "../../src/core/kube.ts";
import { buildPod } from "../../src/core/pod.ts";
import { emailGroup } from "../../src/engine/people.ts";
import { Browser } from "./browser.ts";
import { buildEchoImage, secret, waitUntilUp } from "./support.ts";

const HOST_PORT = 18138;
const APP = appUrl(HOST_PORT);
// A second Dex stands in for the owner's provider: on Mayfly's network by name, as Mayfly's Dex reaches it, and on loopback.
const PROVIDER_NAME = "mayfly-provider";
const PROVIDER_PORT = 5566;
const PROVIDER = `http://${PROVIDER_NAME}:${PROVIDER_PORT}/dex`;
// The test's browser reaches the stand-in's name on loopback, as a phone reaches a provider on the internet.
const HOSTS = { [`${PROVIDER_NAME}:${PROVIDER_PORT}`]: `localhost:${PROVIDER_PORT}` };

const owner = { email: "owner@example.test", password: secret() };
// Ana has the app shared with her. Bo is someone the provider knows, and Mayfly doesn't let into it.
const ana = { email: "ana@example.test", password: secret() };
const bo = { email: "bo@example.test", password: secret() };
const client = { id: "mayfly-echo", secret: secret(), redirectUris: [callbackUrl(HOST_PORT)], postLogoutRedirectUris: [APP] };
const mayflyAtProvider = { id: "mayfly", secret: secret() };

let provider: KubeObject[] = [];
let dex: KubeObject[] = [];
let app: KubeObject[] = [];

before(async () => {
  const image = buildEchoImage();
  provider = await standIn([owner, ana, bo]);
  await play(provider);
  await waitUntilUp(`http://localhost:${PROVIDER_PORT}/dex/.well-known/openid-configuration`);
  // Dex looks the provider up as it starts, so the provider comes first.
  dex = await buildDex({
    users: [{ ...owner, username: "owner", groups: ["owner"] }],
    clients: [client],
    providers: [{ id: "stand-in", name: "Stand-in", issuer: PROVIDER, clientId: mayflyAtProvider.id, clientSecret: mayflyAtProvider.secret, redirectUri: dexCallback(5556, null) }],
    sessionKey: secret(),
  });
  app = [
    buildAuthConfigMap({ appName: "echo", policy: { roles: ["owner", ...emailGroup(owner.email), ...emailGroup(ana.email)] }, idp: dexSettings(client.id) }),
    buildProxyConfigMap("echo"),
    buildAuthSecret({ appName: "echo", clientSecret: client.secret, cookieSecret: secret() }),
    buildPod({ manifest: { name: "echo", image }, hostPort: HOST_PORT, endSessionUrl: dexEndSession(), owner: owner.email }),
  ];
  await play(dex);
  await play(app);
  await waitUntilUp("http://localhost:5556/dex/healthz");
  await waitUntilUp(`${APP}ping`);
});

after(async () => {
  await down(app);
  await down(dex);
  await down(provider);
  await removeVolume(DEX_VOLUME);
});

describe("signing in to an app through a provider, on Podman", () => {
  it("offers the provider on the sign-in page, beside the email and password", async () => {
    const page = await new Browser(HOSTS).get(APP);

    assert.match(page.body, /\/auth\/stand-in\?/);
    assert.match(page.body, /\/auth\/local\?/);
  });

  it("lets in someone the app is shared with, with no password from Mayfly, by the email the provider proves", async () => {
    const page = await throughProvider(ana);

    assert.equal(page.status, 200, page.url);
    assert.equal(JSON.parse(page.body).email, ana.email);
    assert.deepEqual(JSON.parse(page.body).groups, emailGroup(ana.email));
  });

  it("turns away someone the provider knows but the app isn't shared with", async () => {
    const page = await throughProvider(bo);

    assert.equal(page.status, 403);
  });

  it("keeps the owner the owner when they sign in through the provider", async () => {
    const page = await throughProvider(owner);

    assert.equal(page.status, 200, page.url);
    assert.deepEqual(JSON.parse(page.body).groups, ["owner", ...emailGroup(owner.email)]);
  });
});

/** Opens the app, picks the provider on Dex's page, and signs in there. */
async function throughProvider(user: { email: string; password: string }) {
  const browser = new Browser(HOSTS);
  const choice = await browser.get(APP);
  const link = /href="([^"]*\/auth\/stand-in\?[^"]*)"/.exec(choice.body)?.[1];
  assert.ok(link, `no way to the provider on ${choice.url}`);
  const atProvider = await browser.get(new URL(link.replaceAll("&amp;", "&"), choice.url).href);
  return browser.submit(atProvider, { login: user.email, password: user.password });
}

/** A Dex of its own, which knows these people by their email and password, and sends Mayfly's Dex back what it proves. */
async function standIn(people: readonly { email: string; password: string }[]): Promise<KubeObject[]> {
  const config = {
    issuer: PROVIDER,
    storage: { type: "memory" },
    web: { http: `0.0.0.0:${PROVIDER_PORT}` },
    oauth2: { skipApprovalScreen: true },
    enablePasswordDB: true,
    staticPasswords: await Promise.all(people.map(async ({ email, password }) => ({ email, username: email, userID: email, hash: await hash(password, 10) }))),
    staticClients: [{ id: mayflyAtProvider.id, secret: mayflyAtProvider.secret, name: "Mayfly", redirectURIs: [dexCallback(5556, null)] }],
  };
  return [
    { apiVersion: "v1", kind: "Secret", metadata: { name: `${PROVIDER_NAME}-config` }, stringData: { "config.yaml": JSON.stringify(config) } },
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: PROVIDER_NAME },
      spec: {
        containers: [
          {
            name: "dex",
            image: DEX_IMAGE,
            args: ["dex", "serve", "/etc/dex/config.yaml"],
            env: [{ name: "DEX_EXPAND_ENV", value: "false" }],
            ports: [{ containerPort: PROVIDER_PORT, hostPort: PROVIDER_PORT, hostIP: "127.0.0.1" }],
            volumeMounts: [{ name: "config", mountPath: "/etc/dex", readOnly: true }],
            securityContext: HARDENED,
            resources: { limits: { cpu: "100m", memory: "128Mi" } },
          },
        ],
        volumes: [{ name: "config", secret: { secretName: `${PROVIDER_NAME}-config` } }],
      },
    },
  ];
}
