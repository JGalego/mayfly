import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { podmanBuilder } from "../../src/adapters/podman/podman-builder.ts";
import { podmanData } from "../../src/adapters/podman/podman-data.ts";
import type { Trial } from "../../src/engine/ports.ts";
import { removeImages, RUNTIME_IMAGE } from "./support.ts";

const builder = podmanBuilder(RUNTIME_IMAGE);
const built: string[] = [];
const removed: string[] = [];

after(() => {
  removeImages(built);
  if (removed.length > 0) spawnSync("podman", ["volume", "rm", "--force", ...removed]);
});

describe("the Podman builder", () => {
  it("builds an app that passes its trial", async () => {
    const trial = await buildAndTry("good", 'import { Hono } from "hono";\nexport default new Hono().get("/", (c) => c.html(\'<h1>hi</h1><a href="/oauth2/sign_out">Sign out</a>\'));\n');

    assert.deepEqual(trial, { ok: true, keepsData: false });
  });

  it("reports an app that crashes as it starts, with its logs", async () => {
    const trial = await buildAndTry("crash", 'throw new Error("no config file");\n');

    assert.equal(trial.ok, false);
    assert.match(trial.ok ? "" : trial.problem, /did not start[\s\S]*no config file/);
  });

  it("reports an app without an HTML home page", async () => {
    const trial = await buildAndTry("nohome", 'import { Hono } from "hono";\nexport default new Hono().get("/other", (c) => c.text("x"));\n');

    assert.equal(trial.ok, false);
    assert.match(trial.ok ? "" : trial.problem, /GET \/ answered 404/);
  });

  it("reports an app whose home page never answers, once it has waited long enough", async () => {
    const started = Date.now();
    const trial = await buildAndTry("hangs", 'import { Hono } from "hono";\nexport default new Hono().get("/", () => new Promise(() => {}));\n');

    assert.equal(trial.ok, false);
    assert.match(trial.ok ? "" : trial.problem, /gave no answer within 10 seconds/);
    assert.ok(Date.now() - started < 60_000);
  });

  it("runs an app that keeps records on a throwaway store, and says it keeps data", async () => {
    const trial = await buildAndTry("tally", readFileSync("test/fixtures/tally-app/routes.ts", "utf8"));

    assert.deepEqual(trial, { ok: true, keepsData: true });
  });

  it("tries an app on a copy of its records, failing a version they don't fit and leaving them as they were", async () => {
    const volume = "mayfly-tallied-data";
    removed.push(volume);
    const tally = await builder.build("tallied", readFileSync("test/fixtures/tally-app/routes.ts", "utf8"));
    built.push(tally);
    keep(tally, volume, { "visit:a": { count: 1 }, "visit:b": { count: 5 } });

    const strict = await buildAndTry("tallied", readFileSync("test/fixtures/tally-strict/routes.ts", "utf8"), volume);
    const again = await builder.trial(tally, volume);

    assert.deepEqual(strict, { ok: false, problem: "Stored records don't fit this version:\n\n- 2 `visit:` records have no `first` but this version needs it as `string`", misfit: true });
    assert.deepEqual(again, { ok: true, keepsData: true });
    assert.deepEqual(stored(tally, volume), { "visit:a": { count: 1 }, "visit:b": { count: 5 } });
  });

  it("leaves out the logs of a version that fails on people's records, which they may show, and sends those of a run on none", async () => {
    const volume = "mayfly-logged-data";
    removed.push(volume);
    const tally = await builder.build("logged", readFileSync("test/fixtures/tally-app/routes.ts", "utf8"));
    built.push(tally);
    keep(tally, volume, { "visit:a": { count: 1 } });

    const trial = await buildAndTry("logging", 'console.log("visit:a counts 1");\nthrow new Error("no config file");\n', volume);

    assert.equal(trial.ok, false);
    assert.match(trial.ok ? "" : trial.problem, /^It did not start: its health check never passed\.\n\nIts logs are left out, as it ran on people's records\.\n\nOn no records:\n\nIt did not start[\s\S]*no config file/);
  });

  it("copies the records on a volume in place of another's, exports and deletes them, and copies nothing from one that doesn't exist", async () => {
    const data = podmanData(RUNTIME_IMAGE);
    removed.push("mayfly-copied-data", "mayfly-copy-data", "mayfly-none-data");
    const tally = await builder.build("copied", readFileSync("test/fixtures/tally-app/routes.ts", "utf8"));
    built.push(tally);
    keep(tally, "mayfly-copied-data", { "visit:a": { count: 3 } });
    keep(tally, "mayfly-copy-data", { "visit:z": { count: 9 } });

    const copied = await data.copy("mayfly-copied-data", "mayfly-copy-data");
    const none = await data.copy("mayfly-never-data", "mayfly-none-data");
    const exported = await data.export("mayfly-copy-data");
    await data.remove("mayfly-copied-data");

    assert.deepEqual([copied, none], [true, false]);
    assert.deepEqual(stored(tally, "mayfly-copy-data"), { "visit:a": { count: 3 } });
    assert.deepEqual(JSON.parse(exported), { "visit:a": { count: 3 } });
    assert.deepEqual(JSON.parse(await data.export("mayfly-none-data")), {});
    for (const volume of ["mayfly-none-data", "mayfly-copied-data"]) assert.notEqual(spawnSync("podman", ["volume", "exists", volume]).status, 0, volume);
  });

  it("puts an export of records back on a volume of its own, for the app to read", async () => {
    const data = podmanData(RUNTIME_IMAGE);
    removed.push("mayfly-exported-data", "mayfly-imported-data");
    const tally = await builder.build("imported", readFileSync("test/fixtures/tally-app/routes.ts", "utf8"));
    built.push(tally);
    keep(tally, "mayfly-exported-data", { "visit:a": { count: 3 }, "visit:b": { count: 4 } });

    await data.import("mayfly-imported-data", await data.export("mayfly-exported-data"));

    assert.deepEqual(stored(tally, "mayfly-imported-data"), { "visit:a": { count: 3 }, "visit:b": { count: 4 } });
    await assert.rejects(data.import("mayfly-imported-data", "{\n"), /isn't a whole export/);
    assert.deepEqual(stored(tally, "mayfly-imported-data"), { "visit:a": { count: 3 }, "visit:b": { count: 4 } });
  });

  it("tags an image by its code and runtime, so the same routes give the same image, and a new runtime a new one", async () => {
    const routes = 'import { Hono } from "hono";\nexport default new Hono();\n';

    const first = await builder.build("same", routes);
    // The runtime's arm64 image, which the build only copies onto, so any machine builds it.
    const onAnother = await podmanBuilder(`${RUNTIME_IMAGE}-arm64`).build("same", routes);
    built.push(first, onAnother);

    assert.equal(await builder.build("same", routes), first);
    assert.notEqual(onAnother, first);
  });

  it("forgets what trials cut short left, and nothing of an app's", async () => {
    execFileSync("podman", ["volume", "create", "mayfly_trial_0a1b2c3d_data"]);
    execFileSync("podman", ["volume", "create", "mayfly-trial-0a1b2c3d-data"]);
    removed.push("mayfly-trial-0a1b2c3d-data");

    await builder.forgetTrials();

    assert.notEqual(spawnSync("podman", ["volume", "exists", "mayfly_trial_0a1b2c3d_data"]).status, 0);
    assert.equal(spawnSync("podman", ["volume", "exists", "mayfly-trial-0a1b2c3d-data"]).status, 0);
  });

  it("forgets every image of an app, and only that app's", async () => {
    const kept = await builder.build("forgotten-not", 'export default 1;\n');
    built.push(kept);
    await builder.build("forgotten", 'export default 1;\n');
    await builder.build("forgotten", 'export default 2;\n');

    await builder.forget("forgotten");

    assert.deepEqual(imagesOf("forgotten"), []);
    assert.deepEqual(imagesOf("forgotten-not"), [kept]);
  });
});

function imagesOf(app: string): string[] {
  const listed = execFileSync("podman", ["images", "--filter", `reference=localhost/mayfly-app-${app}`, "--format", "{{.Repository}}:{{.Tag}}"], { encoding: "utf8" });
  return listed.split("\n").filter(Boolean);
}

async function buildAndTry(name: string, routes: string, data: string | null = null): Promise<Trial> {
  const image = await builder.build(name, routes);
  built.push(image);
  return builder.trial(image, data);
}

// Writes and reads an app's records with the runtime's own store, as the app would, in a container on the volume.
function keep(image: string, volume: string, records: Record<string, object>): void {
  const script = `import { openStore } from "/app/runtime/store.ts"; import { kindsFrom } from "/app/runtime/records.ts"; const store = openStore("/data/app.db", kindsFrom({ "visit:": { count: "number" } })); for (const [key, value] of Object.entries(${JSON.stringify(records)})) store.set(key, value);`;
  execFileSync("podman", ["run", "--rm", "--user", "65534:65534", "--volume", `${volume}:/data:U`, "--entrypoint", "/usr/bin/node", image, "--input-type=module", "--eval", script]);
}

function stored(image: string, volume: string): Record<string, object> {
  const script = `import { openStore } from "/app/runtime/store.ts"; import { kindsFrom } from "/app/runtime/records.ts"; const store = openStore("/data/app.db", kindsFrom({ "visit:": { count: "number" } })); process.stdout.write(JSON.stringify(Object.fromEntries(store.list("visit:").map((entry) => [entry.key, entry.value]))));`;
  return JSON.parse(execFileSync("podman", ["run", "--rm", "--user", "65534:65534", "--volume", `${volume}:/data:U`, "--entrypoint", "/usr/bin/node", image, "--input-type=module", "--eval", script], { encoding: "utf8" }));
}
