import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ConfigMap, KubeObject, PersistentVolumeClaim, Pod, Secret } from "../../core/kube.ts";
import { EMAIL_GROUP_PREFIX } from "../../engine/people.ts";
import { buildDex, dexCallback } from "./dex.ts";

const KEY = "k".repeat(32);

describe("Dex as Mayfly runs it", () => {
  it("keeps its state in SQLite, on a volume that outlives the pod and belongs to the user Dex runs as", async () => {
    const objects = await buildDex({ users: [], clients: [], sessionKey: KEY });
    const claim = objects.find((o): o is PersistentVolumeClaim => o.kind === "PersistentVolumeClaim");
    const dex = podOf(objects).spec.containers[0];

    assert.deepEqual(configOf(objects).storage, { type: "sqlite3", config: { file: "/var/lib/mayfly-dex/dex.db" } });
    assert.deepEqual(claim?.metadata.annotations, { "volume.podman.io/uid": "65534", "volume.podman.io/gid": "65534" });
    assert.deepEqual(dex?.volumeMounts?.find((mount) => mount.mountPath === "/var/lib/mayfly-dex"), { name: "data", mountPath: "/var/lib/mayfly-dex", readOnly: false });
    assert.deepEqual(podOf(objects).spec.volumes?.find((volume) => volume.name === "data"), { name: "data", persistentVolumeClaim: { claimName: claim?.metadata.name } });
  });

  it("keeps people signed in to every app for a while, in an encrypted cookie", async () => {
    const objects = await buildDex({ users: [], clients: [], sessionKey: KEY });

    assert.deepEqual(configOf(objects).sessions, {
      absoluteLifetime: "720h",
      validIfNotUsedFor: "168h",
      rememberMeCheckedByDefault: true,
      cookieEncryptionKey: KEY,
      ssoSharedWithDefault: "all",
    });
    assert.deepEqual(podOf(objects).spec.containers[0]?.env, [
      { name: "DEX_EXPAND_ENV", value: "false" },
      { name: "DEX_SESSIONS_ENABLED", value: "true" },
    ]);
  });

  it("signs people in on its own password page, changed so an eye shows the password", async () => {
    const objects = await buildDex({ users: [], clients: [] });
    const pages = objects.find((o): o is ConfigMap => o.kind === "ConfigMap" && o.metadata.name === "mayfly-dex-pages");
    const dex = podOf(objects).spec.containers[0];

    assert.match(pages?.data["password.html"] ?? "", /id="show-password"/);
    assert.equal((configOf(objects).frontend as { dir?: string }).dir, "/srv/dex/web");
    assert.deepEqual(dex?.volumeMounts?.find((mount) => mount.name === "pages"), {
      name: "pages",
      mountPath: "/srv/dex/web/templates/password.html",
      subPath: "password.html",
      readOnly: true,
    });
  });

  it("has no sessions without a key", async () => {
    const objects = await buildDex({ users: [], clients: [] });

    assert.equal(configOf(objects).sessions, undefined);
    assert.deepEqual(podOf(objects).spec.containers[0]?.env, [{ name: "DEX_EXPAND_ENV", value: "false" }]);
  });

  it("signs people in through each provider, which adds the group of their email and none of its own", async () => {
    const provider = { id: "google", name: "Google", issuer: "https://accounts.google.com", clientId: "id", clientSecret: "s$cret", redirectUri: "https://mayfly.tail1a2b.ts.net:25556/dex/callback" };
    const objects = await buildDex({ users: [], clients: [], providers: [provider] });
    const [connector] = configOf(objects).connectors as { type: string; id: string; name: string; config: Record<string, unknown> }[];
    const [newGroup] = (connector?.config.claimModifications as { newGroupFromClaims: { claims: string[]; prefix: string; delimiter: string }[] }).newGroupFromClaims;

    assert.deepEqual([connector?.type, connector?.id, connector?.name], ["oidc", "google", "Google"]);
    assert.equal(connector?.config.insecureEnableGroups, undefined);
    assert.deepEqual(connector?.config, { ...connector?.config, issuer: "https://accounts.google.com", clientID: "id", clientSecret: "s$cret", redirectURI: provider.redirectUri });
    assert.deepEqual(newGroup?.claims, ["email"]);
    assert.equal(`${newGroup?.prefix}${newGroup?.delimiter}`, EMAIL_GROUP_PREFIX);
    assert.equal(configOf(await buildDex({ users: [], clients: [] })).connectors, undefined);
  });

  it("has providers send people back where every browser reaches it: the private network's name while phone access is on", () => {
    assert.equal(dexCallback(5556, "mayfly.tail1a2b.ts.net"), "https://mayfly.tail1a2b.ts.net:25556/dex/callback");
    assert.equal(dexCallback(5557, null), "http://localhost:5557/dex/callback");
  });
});

function podOf(objects: readonly KubeObject[]): Pod {
  const pod = objects.find((o): o is Pod => o.kind === "Pod");
  assert.ok(pod);
  return pod;
}

function configOf(objects: readonly KubeObject[]): Record<string, unknown> {
  const secret = objects.find((o): o is Secret => o.kind === "Secret");
  return JSON.parse(secret?.stringData["config.yaml"] ?? "{}") as Record<string, unknown>;
}
