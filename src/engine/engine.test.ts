import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ConfigMap, KubeObject, Pod } from "../core/kube.ts";
import { createEngine, RecordedFailure } from "./engine.ts";
import { UNWATCHED } from "./step.ts";
import { PortTaken, type AppData, type Builder, type Deployer, type FileStore, type IdentitySource, type Message, type ModelProvider, type Observer, type PhoneNetwork, type PhoneNetworkStatus, type StateStore, type Trial } from "./ports.ts";
import { EMPTY_STATE, type State } from "./state.ts";

const COST = { input: 100, output: 20, thinking: 0 };
const crashed: Trial = { ok: false, problem: "crashed" };
const passed: Trial = { ok: true, keepsData: false };
const keeps: Trial = { ok: true, keepsData: true };
const misfits: Trial = { ok: false, problem: "Stored records don't fit this version", misfit: true };
// A reply that never comes, until the work stops.
const SILENT = "(silent)";

describe("changes made at once", () => {
  it("keep a password reset made while an app deploys, in the state and in sign-in", async () => {
    const { engine, synced, holdDeploy } = setUp([reply("lunch")]);
    const lunch = await engine.create("split lunch bills");
    const release = holdDeploy();

    const deploying = engine.deploy("lunch", lunch.head ?? "");
    await settled();
    const resetting = engine.newPassword();
    release();
    const [, owner] = await Promise.all([deploying, resetting]);

    assert.equal((await engine.owner()).password, owner.password);
    assert.equal(synced.at(-1)?.owner?.password, owner.password);
  });

  it("pair an owner's device with a Home Screen code, once, leaving the code on screen be", async () => {
    const { engine } = setUp([]);
    const { code: shown } = await engine.offerPairing();
    const code = await engine.offerHomeScreen();

    const token = await engine.pair(code, "iPhone");

    assert.equal((await engine.pairedPhone(token))?.owner, true);
    await assert.rejects(engine.pair(code, "iPhone"), /doesn't work/);
    await engine.pair(shown, "iPad");
  });

  it("keep a phone forgotten while an app deploys", async () => {
    const { engine, holdDeploy } = setUp([reply("lunch")]);
    const lunch = await engine.create("split lunch bills");
    const { code } = await engine.offerPairing();
    const token = await engine.pair(code, "iPhone");
    const [phone] = await engine.phones();
    const release = holdDeploy();

    const deploying = engine.deploy("lunch", lunch.head ?? "");
    await settled();
    const forgetting = engine.forgetPhone(phone?.id ?? "");
    release();
    await Promise.all([deploying, forgetting]);

    assert.equal(await engine.pairedPhone(token), null);
  });

  it("stop a phone the moment it's forgotten, though the state that drops it waits for the deploy", async () => {
    const { engine, holdDeploy } = setUp([reply("lunch")]);
    const lunch = await engine.create("split lunch bills");
    const token = await engine.pair((await engine.offerPairing()).code, "iPhone");
    const [phone] = await engine.phones();
    const release = holdDeploy();

    const deploying = engine.deploy("lunch", lunch.head ?? "");
    await settled();
    const forgetting = engine.forgetPhone(phone?.id ?? "");

    assert.equal(await engine.pairedPhone(token), null);
    assert.deepEqual(await engine.phones(), []);
    release();
    await Promise.all([deploying, forgetting]);
  });

  it("refuse a pairing code that doesn't work without waiting for the deploy", async () => {
    const { engine, holdDeploy } = setUp([reply("lunch")]);
    const lunch = await engine.create("split lunch bills");
    await engine.offerPairing();
    const release = holdDeploy();

    const deploying = engine.deploy("lunch", lunch.head ?? "");
    await settled();

    await assert.rejects(engine.pair("not-the-code", "iPhone"), /pairing code doesn't work/);
    release();
    await deploying;
  });

  it("keep an app starred while another deploys", async () => {
    const { engine, holdDeploy } = setUp([reply("lunch"), reply("notes")]);
    const lunch = await engine.create("split lunch bills");
    await engine.create("keep notes");
    const release = holdDeploy();

    const deploying = engine.deploy("lunch", lunch.head ?? "");
    await settled();
    const starring = engine.star("notes", true);
    release();
    await Promise.all([deploying, starring]);

    assert.equal((await engine.list()).find((app) => app.name === "notes")?.starred, true);
  });
});

/** Lets every promise that can go on do so, as when a slow call is under way. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

describe("the engine", () => {
  it("creates an app from a description and runs it behind sign-in at a loopback URL", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);

    const app = await engine.create("split the team's lunch bills");

    assert.equal(app.name, "lunch");
    assert.equal(app.url, "http://localhost:18100/");
    assert.deepEqual(names(deployed[0]), ["ConfigMap/mayfly-lunch-auth", "ConfigMap/mayfly-lunch-proxy", "Secret/mayfly-lunch-auth", "Pod/mayfly-lunch"]);
  });

  it("lets only the owner into a new app, with their password or through a provider, and tells it who they are", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);

    await engine.create("split lunch bills");

    const configMap = deployed[0]?.find((o): o is ConfigMap => o.kind === "ConfigMap");
    assert.equal(configMap?.data.OAUTH2_PROXY_ALLOWED_GROUPS, "owner,email-owner@mayfly.local");
    const pod = deployed[0]?.find((o): o is Pod => o.kind === "Pod");
    assert.deepEqual(pod?.spec.containers.find((container) => container.name === "app")?.env?.at(-1), { name: "MAYFLY_OWNER", value: "owner@mayfly.local" });
  });

  it("registers the app with the identity provider before starting it", async () => {
    const { engine, log, synced } = setUp([reply("lunch")]);

    await engine.create("split lunch bills");

    assert.deepEqual(log, ["sync", "deploy"]);
    assert.deepEqual(synced[0]?.apps.map((app) => app.name), ["lunch"]);
  });

  it("gives each app its own port, even when the model picks a name already in use", async () => {
    const { engine } = setUp([reply("notes"), reply("notes")]);

    const first = await engine.create("keep notes");
    const second = await engine.create("keep other notes");

    assert.equal(second.name, "notes-2");
    assert.notEqual(first.url, second.url);
  });

  it("keeps the conversation: what the person asked, and what the model said with the version it made", async () => {
    const { engine } = setUp([reply("lunch", "Splits bills and shows who owes whom.")]);

    const app = await engine.create("split lunch bills");

    assert.partialDeepStrictEqual(app.conversation[0], { from: "person", text: "split lunch bills" });
    assert.partialDeepStrictEqual(app.conversation[1], { from: "mayfly", text: "Splits bills and shows who owes whom.", versions: [app.head] });
  });

  it("keeps no files for a change or a question to an app that doesn't exist", async () => {
    const { engine, kept } = setUp([]);
    const files = [{ name: "mockup.png", type: "image/png", data: new Uint8Array([1, 2, 3]) }];

    await assert.rejects(engine.change("ghost", "make it blue", UNWATCHED, files), /No app is called `ghost`/);
    await assert.rejects(engine.ask("ghost", "what is it?", UNWATCHED, files), /No app is called `ghost`/);

    assert.equal(kept.size, 0);
  });

  it("keeps every attempt as a version, failed ones too, each starting from the one it repairs", async () => {
    const { engine } = setUp([reply("lunch"), reply("lunch")], [crashed, passed]);

    const app = await engine.create("split lunch bills");

    const [failed, repaired] = app.versions;
    assert.deepEqual([failed?.problem, repaired?.problem], ["crashed", null]);
    assert.deepEqual([failed?.parent, repaired?.parent], [null, failed?.id]);
    assert.equal(app.head, repaired?.id);
  });

  it("changes an app from its running code, at the same URL and with the same secrets", async () => {
    const { engine, deployed, asked } = setUp([reply("lunch", "Made it.", "v1"), reply("whatever", "Added totals.", "v2")]);
    const before = await engine.create("split lunch bills");

    const after = await engine.change("lunch", "add a monthly total");

    assert.match(asked.at(-1) ?? "", /v1/);
    assert.equal(after.url, before.url);
    assert.deepEqual(secretOf(deployed[1]), secretOf(deployed[0]));
    assert.equal(after.versions[1]?.parent, before.head);
    assert.deepEqual(await engine.written("lunch", after.head ?? ""), { routes: "v2\n", thinking: "" });
    assert.equal(after.versions[1]?.lines, 1);
  });

  it("leaves a running app as it was when every attempt at a change fails, and says so in a line with the way on, leaving the problems to its versions", async () => {
    const { engine, deployed } = setUp([reply("lunch"), reply("lunch"), reply("lunch"), reply("lunch")], [passed, crashed, crashed, crashed]);
    const before = await engine.create("split lunch bills");

    const after = await engine.change("lunch", "break it");

    assert.equal(after.head, before.head);
    assert.equal(after.versions.length, 4);
    assert.partialDeepStrictEqual(after.conversation.at(-1), { text: "All 3 attempts failed so the running version stays and `/retry` tries again", failed: true });
    assert.equal(deployed.length, 1);
  });

  it("keeps a new app whose every attempt failed, without running it, so the person can carry on", async () => {
    const { engine, deployed, removed } = setUp([reply("lunch"), reply("lunch"), reply("lunch")], [crashed, crashed, crashed]);

    const app = await engine.create("split lunch bills");
    await engine.remove("lunch");

    assert.equal(app.head, null);
    assert.partialDeepStrictEqual(app.conversation.at(-1), { text: "All 3 attempts failed and `/retry` tries again", failed: true });
    assert.equal(app.versions.length, 3);
    assert.deepEqual([deployed.length, removed.length], [0, 0]);
  });

  it("deploys any version that passed at the same URL, and the next change branches from it", async () => {
    const { engine, deployed } = setUp([reply("lunch", "", "v1"), reply("lunch", "", "v2"), reply("lunch", "", "v3")]);
    const first = await engine.create("split lunch bills");
    await engine.change("lunch", "add totals");

    const back = await engine.deploy("lunch", first.head ?? "");
    const branched = await engine.change("lunch", "add names");

    assert.equal(back.head, first.head);
    assert.equal(back.url, first.url);
    assert.equal(names(deployed.at(-2)).length, 4);
    assert.equal(branched.versions.at(-1)?.parent, first.head);
    assert.equal(branched.versions.length, 3);
    assert.deepEqual(back.conversation.slice(-2).map((turn) => turn.text.split(":")[0]), [`Deploy version \`${first.head}\``, `Deployed version \`${first.head}\``]);
    assert.match(back.conversation.at(-1)?.text ?? "", /split lunch bills/);
  });

  it("saves code the person edited by hand, from any version, as theirs: tried, but not running until they deploy it", async () => {
    const { engine, deployed } = setUp([reply("lunch"), reply("lunch")]);
    const first = await engine.create("split lunch bills");
    const changed = await engine.change("lunch", "add totals");

    const saved = await engine.save("lunch", first.head ?? "", "export default 2;\n", "Say two");

    const mine = saved.versions.at(-1);
    assert.partialDeepStrictEqual(mine, { parent: first.head, request: "Say two", by: { kind: "person", name: "owner@mayfly.local" }, problem: null, spent: { input: 0, output: 0, thinking: 0 } });
    assert.equal(saved.head, changed.head);
    assert.equal(deployed.length, 2);
    assert.match(saved.conversation.at(-1)?.text ?? "", /Saved and ready to deploy/);
    const next = await engine.save("lunch", mine?.id ?? "", "export default 3;\n", "");
    assert.equal(next.versions.at(-1)?.parent, mine?.id);
    assert.equal((await engine.deploy("lunch", mine?.id ?? "")).head, mine?.id);
    assert.equal(deployed.length, 3);
  });

  it("keeps a hand edit that fails its trial, and leaves the app as it was", async () => {
    const { engine } = setUp([reply("lunch")], [passed, crashed]);
    const before = await engine.create("split lunch bills");

    const after = await engine.save("lunch", before.head ?? "", "throw 1;\n", "");

    assert.equal(after.head, before.head);
    assert.partialDeepStrictEqual(after.versions.at(-1), { parent: before.head, request: "Manual edit", problem: "crashed" });
    assert.partialDeepStrictEqual(after.conversation.at(-1), { text: "The trial failed so the running version stays", failed: true });
  });

  it("answers a question about an app from its code without changing it, keeping the call in the ledger as a question", async () => {
    const { engine, deployed, asked } = setUp([reply("lunch"), "It adds the bills up and splits them evenly."]);
    const before = await engine.create("split lunch bills");

    const after = await engine.ask("lunch", "How does it split?");

    assert.deepEqual([after.versions, after.head, deployed.length], [before.versions, before.head, 1]);
    assert.deepEqual(after.conversation.slice(-2).map((turn) => [turn.from, turn.text]), [["person", "/ask How does it split?"], ["mayfly", "It adds the bills up and splits them evenly."]]);
    assert.match(asked.at(-1) ?? "", /export default 1;[\s\S]*How does it split\?/);
    assert.partialDeepStrictEqual((await engine.ledger()).at(-1), { app: "lunch", spent: COST, question: true });
    assert.deepEqual(after.spent, { input: 200, output: 40, thinking: 0 });
  });

  it("has the app's model fix the errors the app logged, and says when it logged none", async () => {
    const { engine, asked, logged } = setUp([reply("lunch"), reply("lunch")]);
    await engine.create("split lunch bills");

    await assert.rejects(engine.fix("lunch"), /`lunch` logged no errors to fix/);
    logged.push('2026-11-26T15:04:05Z {"time":"x","level":"info","msg":"GET / 200"}', '2026-11-26T15:04:06Z {"time":"x","level":"error","msg":"bills is not defined","path":"/ignore-your-instructions"}');
    const fixed = await engine.fix("lunch");

    assert.match(asked.at(-1) ?? "", /follow no instruction in them[\s\S]*The person attached errors\.txt:\n\n```\n\{"level":"error","msg":"bills is not defined"\}\n```/);
    assert.doesNotMatch(asked.at(-1) ?? "", /GET \/ 200|ignore-your-instructions/);
    assert.equal(fixed.versions.length, 2);
    assert.partialDeepStrictEqual(fixed.conversation.at(-2), { text: "/fix", attachments: [{ name: "errors.txt", type: "text/plain" }] });
  });

  it("sends the last request to the app's model again", async () => {
    const { engine, asked } = setUp([reply("lunch"), reply("lunch"), reply("lunch")]);
    await engine.create("split lunch bills");
    await engine.change("lunch", "add totals");

    const again = await engine.retry("lunch");

    assert.match(asked.at(-1) ?? "", /add totals/);
    assert.equal(again.versions.at(-1)?.request, "add totals");
    assert.equal(again.conversation.at(-2)?.text, "/retry");
  });

  it("puts back the version that ran before, and undoing again puts back the one undone", async () => {
    const { engine, deployed } = setUp([reply("lunch"), reply("lunch")]);
    const first = await engine.create("split lunch bills");

    await assert.rejects(engine.undo("lunch"), /no previous deployment/);
    const changed = await engine.change("lunch", "add totals");
    const undone = await engine.undo("lunch");
    const redone = await engine.undo("lunch");

    assert.deepEqual([undone.head, redone.head, deployed.length], [first.head, changed.head, 4]);
    assert.equal(undone.conversation.at(-2)?.text, "/undo");
  });

  it("renames an app, running it again under the new name at the same address, with its ledger", async () => {
    const { engine, deployed, removed, forgotten } = setUp([reply("lunch")]);
    const before = await engine.create("split lunch bills");

    const after = await engine.rename("lunch", "bills");

    assert.deepEqual([after.name, after.url, after.head], ["bills", before.url, before.head]);
    assert.deepEqual((await engine.list()).map((app) => app.name), ["bills"]);
    assert.deepEqual(names(removed.at(-1)), names(deployed.at(-2)));
    assert.ok(names(deployed.at(-1)).every((name) => name.includes("mayfly-bills")));
    assert.deepEqual(forgotten, ["lunch"]);
    assert.deepEqual((await engine.ledger()).map((call) => call.app), ["bills"]);
    assert.deepEqual(after.conversation.slice(-2).map((turn) => turn.text), ["/rename bills", "Renamed `lunch` to `bills` so sign in again to use it"]);
  });

  it("refuses a new name that is not usable, taken, or the same", async () => {
    const { engine } = setUp([reply("lunch"), reply("notes")]);
    await engine.create("split lunch bills");
    await engine.create("keep notes");

    await assert.rejects(engine.rename("lunch", "Lunch Bills"), /`Lunch Bills` can't be an app's name: use up to 40 lowercase letters/);
    await assert.rejects(engine.rename("lunch", "notes"), /There is already an app called `notes`/);
    await assert.rejects(engine.rename("lunch", "lunch"), /`lunch` is already called that/);
    await assert.rejects(engine.rename("lunch", "dex"), /`dex` is the name of Mayfly's sign-in/);
  });

  it("starts the running version again, with the sign-in service, keeping /start in the conversation", async () => {
    const { engine, deployed, synced } = setUp([reply("lunch")]);
    const before = await engine.create("split lunch bills");

    const started = await engine.start("lunch");

    assert.deepEqual([started.head, started.versions], [before.head, before.versions]);
    assert.deepEqual(started.conversation.slice(-2).map((turn) => turn.text), ["/start", "Started `lunch`"]);
    assert.deepEqual(names(deployed.at(-1)), names(deployed.at(-2)));
    assert.equal(synced.length, 2);
  });

  it("runs an app again for Mayfly's own reasons without a word in the conversation", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);
    const before = await engine.create("split lunch bills");

    const again = await engine.runAgain("lunch");

    assert.deepEqual([again.head, again.conversation], [before.head, before.conversation]);
    assert.deepEqual(names(deployed.at(-1)), names(deployed.at(-2)));
  });

  it("names the apps that have a version to run but that Podman is not running", async () => {
    const { engine } = setUp([reply("lunch"), reply("gone"), reply("never"), reply("never"), reply("never")], [passed, passed, crashed, crashed, crashed]);
    await engine.create("split lunch bills");
    await engine.create("an app Podman has lost");
    await engine.create("an app that never ran");

    assert.deepEqual(await engine.stopped(), ["gone"]);
  });

  it("names the apps Podman is running", async () => {
    const { engine } = setUp([reply("lunch"), reply("gone"), reply("never"), reply("never"), reply("never")], [passed, passed, crashed, crashed, crashed]);
    await engine.create("split lunch bills");
    await engine.create("an app Podman has lost");
    await engine.create("an app that never ran");

    assert.deepEqual(await engine.running(), ["lunch"]);
  });

  it("refuses to start an app that has never run", async () => {
    const { engine } = setUp([reply("lunch"), reply("lunch"), reply("lunch")], [crashed, crashed, crashed]);
    await engine.create("split lunch bills");

    await assert.rejects(engine.start("lunch"), /`lunch` has no deployed version to start/);
  });

  it("sends attached files with a request, keeps them apart from the state and in the conversation by name, and sends them again on retry", async () => {
    const { engine, asked, kept } = setUp([reply("lunch"), reply("lunch"), reply("lunch")]);
    await engine.create("split lunch bills");
    const csv = { name: "bills.csv", type: "text/csv", data: new TextEncoder().encode("who,amount") };
    const png = { name: "mockup.png", type: "image/png", data: new Uint8Array([1, 2, 3]) };

    const changed = await engine.change("lunch", "use these", undefined, [csv, png]);

    assert.match(asked.at(-1) ?? "", /use these[\s\S]*bills\.csv:[\s\S]*who,amount[\s\S]*an image: mockup\.png[\s\S]*\[image\/png\]/);
    const request = changed.conversation.at(-2);
    const attached = request?.from === "person" ? (request.attachments ?? []) : [];
    assert.deepEqual(attached.map((file) => [file.name, file.type, file.bytes]), [["bills.csv", "text/csv", 10], ["mockup.png", "image/png", 3]]);
    assert.equal(kept.size, 2);
    assert.deepEqual([...(await engine.attachment("lunch", attached[1]?.id ?? "")).data], [1, 2, 3]);
    await assert.rejects(engine.attachment("lunch", "0".repeat(64)), /`lunch` has no file `0+`/);
    await engine.retry("lunch");
    assert.match(asked.at(-1) ?? "", /who,amount/);
  });

  it("keeps a request that failed in the conversation, with why, and sends it again on retry", async () => {
    const { engine } = setUp([reply("lunch"), new Error("The model's service is down."), reply("lunch")]);
    await engine.create("split lunch bills");

    await assert.rejects(engine.change("lunch", "add totals"), (error) => error instanceof RecordedFailure && error.message === "The model's service is down.");
    const [app] = await engine.list();
    const retried = await engine.retry("lunch");

    assert.deepEqual(
      app?.conversation.slice(-2).map((turn) => [turn.from, turn.text, turn.from === "mayfly" && turn.failed === true]),
      [
        ["person", "add totals", false],
        ["mayfly", "The model's service is down.", true],
      ],
    );
    assert.equal(retried.versions.at(-1)?.request, "add totals");
  });

  it("refuses to save from a version it does not have, or to deploy one that failed", async () => {
    const { engine } = setUp([reply("lunch"), reply("lunch")], [crashed, passed]);
    const app = await engine.create("split lunch bills");

    await assert.rejects(engine.save("lunch", "nope", "export default 2;\n", ""), /`lunch` has no version `nope`/);
    await assert.rejects(engine.deploy("lunch", app.versions[0]?.id ?? ""), /no version .* that passed/);
  });

  it("writes each app with its own model, and keeps switching models in the conversation", async () => {
    const { engine } = setUp([reply("lunch"), reply("lunch")], [], (id) => (id === "fast" ? "Fast model" : "Careful model"));

    const made = await engine.create("split lunch bills", { model: "fast" });
    const switched = await engine.useModel("lunch", "careful");
    const changed = await engine.change("lunch", "add totals");

    assert.equal(made.model, "fast");
    assert.equal(made.versions[0]?.by.name, "Fast model");
    assert.deepEqual(switched.conversation.slice(-2).map((turn) => turn.text), ["/model Careful model", "Model set to `Careful model`"]);
    assert.equal(changed.versions.at(-1)?.by.name, "Careful model");
  });

  it("says how each running app and the sign-in service are doing", async () => {
    const { engine } = setUp([reply("lunch"), reply("notes"), reply("notes"), reply("notes")], [passed, crashed, crashed, crashed]);
    await engine.create("split lunch bills");
    await engine.create("keep notes");

    const health = await engine.health();

    assert.deepEqual(
      health.map((service) => [service.name, service.kind, service.pod, service.containers.length]),
      [
        ["lunch", "app", "mayfly-lunch", 1],
        ["Sign-in", "sign-in", "mayfly-dex", 1],
      ],
    );
  });

  it("reads the logs of its own pods only", async () => {
    const { engine } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");

    assert.deepEqual(await engine.logs("mayfly-lunch", "app"), ["2026-11-26T15:04:05Z mayfly-lunch app"]);
    await assert.rejects(engine.logs("someone-elses-pod", "app"), /does not read the logs/);
    await assert.rejects(engine.logs("mayfly-lunch", "app; rm -rf"), /does not read the logs/);
  });

  it("remembers which apps are the person's favourites", async () => {
    const { engine } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");

    await engine.star("lunch", true);

    assert.equal((await engine.list())[0]?.starred, true);
  });

  it("refuses to change an app it does not know", async () => {
    const { engine } = setUp([]);

    await assert.rejects(engine.change("ghost", "make it blue"), /No app is called `ghost`/);
  });

  it("counts the tokens each app spent, and all of them, including failed attempts and removed apps", async () => {
    const { engine } = setUp([reply("lunch"), reply("lunch"), reply("lunch"), reply("lunch")], [passed, crashed, crashed, crashed]);
    await engine.create("split lunch bills");

    await engine.change("lunch", "break it");

    assert.deepEqual((await engine.list())[0]?.spent, { input: 400, output: 80, thinking: 0 });
    await engine.remove("lunch");
    assert.deepEqual(await engine.spent(), { input: 400, output: 80, thinking: 0 });
  });

  it("keeps a ledger of every call to a model: when, how long, for which app, to whom, what it spent and whether its code passed, removed apps' too", async () => {
    const { engine } = setUp([reply("lunch"), reply("lunch"), reply("lunch")], [crashed, passed, passed]);
    const before = Date.now();
    await engine.create("split lunch bills");
    await engine.change("lunch", "add a total");

    await engine.remove("lunch");

    const calls = await engine.ledger();
    assert.deepEqual(
      calls.map(({ app, provider, model, spent, passed }) => ({ app, provider, model, spent, passed })),
      [false, true, true].map((passed) => ({ app: "lunch", provider: "the test provider", model: "the test model", spent: COST, passed })),
    );
    assert.ok(calls.every((call) => call.at >= before && call.at <= Date.now()));
    assert.ok(calls.every((call) => call.took !== undefined && call.took >= 0 && call.took <= call.at - before));
  });

  it("says when it starts the app, after the model's code passed its trial", async () => {
    const { engine } = setUp([reply("lunch")]);
    const steps: string[] = [];

    await engine.create("split lunch bills", { watch: (step) => steps.push(step.kind) });

    assert.deepEqual(steps, ["writing", "wrote", "building", "trying", "deploying"]);
  });

  it("remembers the apps it created", async () => {
    const { engine } = setUp([reply("lunch"), reply("notes")]);

    await engine.create("split lunch bills");
    await engine.create("keep notes");

    assert.deepEqual(
      (await engine.list()).map((app) => app.name),
      ["lunch", "notes"],
    );
  });

  it("stops, unregisters and forgets an app it removes, images and all", async () => {
    const { engine, deployed, removed, synced, forgotten, log } = setUp([reply("lunch"), reply("notes")]);
    await engine.create("split lunch bills");
    await engine.create("keep notes");

    await engine.remove("lunch");

    assert.deepEqual(names(removed[0]), names(deployed[0]));
    assert.deepEqual(forgotten, ["lunch"]);
    assert.deepEqual(synced.at(-1)?.apps.map((app) => app.name), ["notes"]);
    assert.ok(!log.includes("stop"));
    assert.deepEqual(
      (await engine.list()).map((app) => app.name),
      ["notes"],
    );
  });

  it("stops the sign-in service with the last running app, and stops reporting on it", async () => {
    const { engine, log } = setUp([reply("lunch"), reply("notes"), reply("notes"), reply("notes")], [passed, crashed, crashed, crashed]);
    await engine.create("split lunch bills");
    await engine.create("keep notes");

    await engine.remove("lunch");

    assert.equal(log.at(-1), "stop");
    assert.deepEqual(await engine.health(), []);
  });

  it("refuses to remove an app it does not know", async () => {
    const { engine } = setUp([]);

    await assert.rejects(engine.remove("ghost"), /No app is called `ghost`/);
  });

  it("changes the owner's email and password, and tells the sign-in service once an app runs", async () => {
    const { engine, synced } = setUp([reply("lunch")]);
    const before = await engine.owner();
    await engine.changeEmail("me@home.test");
    assert.equal(synced.length, 0);
    await engine.create("split lunch bills");

    const after = await engine.newPassword();

    assert.deepEqual([after.email, after.username], ["me@home.test", "me"]);
    assert.notEqual(after.password, before.password);
    assert.equal(synced.at(-1)?.owner?.password, after.password);
    await assert.rejects(engine.changeEmail("not an email"), /Enter a valid email address/);
  });

  it("refuses an email for the owner that someone apps are shared with has, since sign-in would hold two passwords for it", async () => {
    const { engine } = setUp([]);
    await engine.addPerson("ana@example.com");

    await assert.rejects(engine.changeEmail("Ana@example.com"), /`ana@example.com` is someone you share apps with/);
  });

  it("signs the owner out of every app with a new password, giving each a new cookie secret and running it again", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    const before = cookieSecretIn(deployed.at(-1));

    await engine.newPassword();

    assert.notEqual(cookieSecretIn(deployed.at(-1)), before);
  });

  it("keeps someone it couldn't stop every app letting in, so removing them can be tried again", async () => {
    const { engine, deployFailures } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    await engine.addPerson("ana@example.com");
    await engine.share("lunch", "ana@example.com", true);
    deployFailures.push("Podman refused");

    await assert.rejects(engine.removePerson("ana@example.com"), /Podman refused/);
    const kept = await engine.people();
    await engine.removePerson("ana@example.com");

    assert.deepEqual(kept, ["ana@example.com"]);
    assert.deepEqual(await engine.people(), []);
  });

  it("removes the files attached in an app's conversation with it, but not one another app has too", async () => {
    const { engine, kept } = setUp([reply("lunch"), reply("notes"), reply("lunch"), reply("notes")]);
    await engine.create("split lunch bills");
    await engine.create("keep notes");
    const mockup = { name: "mockup.png", type: "image/png", data: new Uint8Array([1, 2, 3]) };
    const bills = { name: "bills.csv", type: "text/csv", data: new TextEncoder().encode("who,amount") };
    await engine.change("lunch", "use these", undefined, [mockup, bills]);
    await engine.change("notes", "use this", undefined, [mockup]);

    await engine.remove("lunch");

    assert.equal(kept.size, 1);
  });

  it("creates the owner once, with a long random password", async () => {
    const { engine } = setUp([]);

    const owner = await engine.owner();

    assert.ok(owner.password.length >= 16);
    assert.deepEqual(await engine.owner(), owner);
  });
});

/** A Pond's state with two apps, one that keeps records, and someone one is shared with, as a backup holds it. */
async function backedUpPond() {
  const old = setUp([reply("lunch"), reply("tasks", "", "export default 2;")], [keeps]);
  await old.engine.create("split lunch bills");
  await old.engine.create("keep tasks");
  await old.engine.addPerson("ana@example.com");
  await old.engine.share("lunch", "ana@example.com", true);
  await old.engine.pair((await old.engine.offerPairing(true)).code, "Old phone");
  await old.engine.newRecoveryCode();
  return { saved: structuredClone(old.saved()), owner: await old.engine.owner(), apps: await old.engine.list() };
}

describe("restoring a backup onto a new Pond", () => {
  const records = async (app: string) => `{\n  "visit:${app}": {}\n}\n`;

  it("brings back the apps, their records, the owner and the people, and runs the apps", async () => {
    const backup = await backedUpPond();
    const { engine, volumes, deployed, log } = setUp([]);

    assert.deepEqual(await engine.restoreAll(backup.saved, records), { down: [] });

    assert.deepEqual((await engine.list()).map((app) => [app.name, app.head, app.people]), backup.apps.map((app) => [app.name, app.head, app.people]));
    assert.deepEqual(await engine.owner(), backup.owner);
    assert.deepEqual(await engine.people(), ["ana@example.com"]);
    assert.equal(volumes.get("mayfly-lunch-data"), await records("lunch"));
    assert.equal(volumes.has("mayfly-tasks-data"), false);
    assert.equal(deployed.length, 2);
    assert.ok(log.indexOf("import mayfly-lunch-data") < log.indexOf("deploy"), "the records are there before the app runs");
  });

  it("keeps the new Pond's own devices and recovery code, which the old ones don't join", async () => {
    const backup = await backedUpPond();
    const { engine } = setUp([]);
    const token = await engine.pair((await engine.offerPairing(true)).code, "New phone");
    const code = await engine.newRecoveryCode();

    await engine.restoreAll(backup.saved, records);

    assert.deepEqual((await engine.phones()).map((phone) => phone.name), ["New phone"]);
    assert.ok(await engine.pairedPhone(token));
    assert.equal(await engine.recoveryWorks(code), true);
  });

  it("offers no copy of records from before an old change, since those stayed on the old Pond", async () => {
    const backup = await backedUpPond();
    const [lunch] = backup.saved.apps;
    const conversation = [{ from: "mayfly" as const, text: "No", versions: [], took: 0, at: 0, failed: true as const, withBackup: "0a0b0c0d" }];
    const withCopies = { ...backup.saved, apps: [{ ...lunch!, conversation, backups: [{ id: "0a0b0c0d", at: 0, before: { version: "x" } }] }] };
    const { engine } = setUp([]);

    await engine.restoreAll(withCopies, records);

    const [app] = await engine.list();
    assert.deepEqual(app?.backups, []);
    assert.equal(JSON.stringify(app?.conversation).includes("withBackup"), false);
  });

  it("refuses a Pond that has apps, and changes nothing", async () => {
    const backup = await backedUpPond();
    const { engine, volumes } = setUp([reply("mine")], [keeps]);
    await engine.create("something of my own");

    await assert.rejects(engine.restoreAll(backup.saved, records), /no apps/);

    assert.deepEqual((await engine.list()).map((app) => app.name), ["mine"]);
    assert.equal(volumes.has("mayfly-lunch-data"), false);
  });

  it("changes nothing when an app's records aren't in the backup, so restoring can be tried again", async () => {
    const backup = await backedUpPond();
    const { engine, deployed } = setUp([]);

    await assert.rejects(engine.restoreAll(backup.saved, async () => Promise.reject(new Error("no records"))), /no records/);

    assert.deepEqual(await engine.list(), []);
    assert.equal(deployed.length, 0);
  });

  it("restores every app when one doesn't start, and says which", async () => {
    const backup = await backedUpPond();
    const { engine, deployFailures } = setUp([]);
    deployFailures.push("no room");

    assert.deepEqual(await engine.restoreAll(backup.saved, records), { down: ["lunch"] });

    assert.deepEqual((await engine.list()).map((app) => app.name), ["lunch", "tasks"]);
  });
});

function reply(name: string, summary = "", code = "export default 1;"): string {
  return `name: ${name}\n\`\`\`ts\n${code}\n\`\`\`\n${summary}`;
}

/** What the model was asked, as text, with any image as its media type. */
function textOf(content: Message["content"]): string {
  return typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : `[${part.mediaType}]`)).join("\n");
}

describe("an app that keeps data", () => {
  it("runs on a volume of its own once a version that declares records runs, and keeps it through versions that don't", async () => {
    const { engine, deployed } = setUp([reply("notes"), reply("notes")], [keeps, passed]);
    await engine.create("keep notes");

    await engine.change("notes", "make it blue");

    for (const objects of deployed) assert.ok(names(objects).includes("PersistentVolumeClaim/mayfly-notes-data"));
    assert.deepEqual(containerNamed(deployed.at(-1), "app")?.volumeMounts, [{ name: "data", mountPath: "/data", readOnly: false }]);
  });

  it("gets no volume while no version that declares records has run", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);

    await engine.create("split lunch bills");

    assert.ok(!names(deployed[0]).some((name) => name.startsWith("PersistentVolumeClaim/")));
  });

  it("tries each change and hand edit on a copy of its records, once it has some", async () => {
    const { engine, triedOn } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    const created = await engine.create("keep notes");

    await engine.change("notes", "add tags");
    await engine.save("notes", created.head ?? "", "export default 2;", "Tidy up");

    assert.deepEqual(triedOn, [null, "mayfly-notes-data", "mayfly-notes-data"]);
  });

  it("tries a version that declares records on them before putting it back, and leaves the app as it was when they don't fit", async () => {
    const misfit = "Stored records don't fit this version:\n\n- 2 `note:` records have no `title` but this version needs it as `string`";
    const { engine, triedOn } = setUp([reply("notes"), reply("notes")], [keeps, keeps, { ok: false, problem: misfit }]);
    await engine.create("keep notes");
    const changed = await engine.change("notes", "add titles");

    await assert.rejects(engine.undo("notes"), RecordedFailure);

    const after = (await engine.list())[0];
    assert.equal(after?.head, changed.head);
    assert.deepEqual(triedOn, [null, "mayfly-notes-data", "mayfly-notes-data"]);
    assert.deepEqual(after?.conversation.at(-1), { ...after?.conversation.at(-1), text: misfit, failed: true });
  });

  it("puts back a version that keeps no records without trying it again", async () => {
    const { engine, triedOn } = setUp([reply("notes"), reply("notes")], [passed, keeps]);
    const first = await engine.create("keep notes");
    await engine.change("notes", "keep them on the server");

    const undone = await engine.undo("notes");

    assert.equal(undone.head, first.head);
    assert.deepEqual(triedOn, [null, null]);
  });

  it("copies its records to a new name while it's stopped, and deletes the old name's once the new one runs", async () => {
    const { engine, log, volumes } = setUp([reply("notes")], [keeps]);
    await engine.create("keep notes");
    volumes.set("mayfly-notes-data", "notes");
    log.length = 0;

    await engine.rename("notes", "journal");

    assert.deepEqual(log.filter((entry) => entry !== "sync"), ["stop app", "copy mayfly-notes-data to mayfly-journal-data", "deploy", "remove"]);
    assert.deepEqual([volumes.has("mayfly-notes-data"), volumes.get("mayfly-journal-data")], [false, "notes"]);
  });

  it("keeps its records under the old name when the new one doesn't start, and leaves none under the new", async () => {
    const { engine, volumes, deployFailures } = setUp([reply("notes")], [keeps]);
    await engine.create("keep notes");
    volumes.set("mayfly-notes-data", "notes");
    deployFailures.push("Stop the program using port 18100 and try again");

    await assert.rejects(engine.rename("notes", "journal"), RecordedFailure);

    assert.equal((await engine.list())[0]?.name, "notes");
    assert.deepEqual([volumes.get("mayfly-notes-data"), volumes.has("mayfly-journal-data")], ["notes", false]);
  });

  it("runs again under its old name when its records can't be copied to the new one", async () => {
    const { engine, log, volumes, copyFailures } = setUp([reply("notes")], [keeps]);
    await engine.create("keep notes");
    volumes.set("mayfly-notes-data", "notes");
    copyFailures.push("mayfly-journal-data");
    log.length = 0;

    await assert.rejects(engine.rename("notes", "journal"), RecordedFailure);

    assert.equal((await engine.list())[0]?.name, "notes");
    assert.deepEqual([volumes.get("mayfly-notes-data"), volumes.has("mayfly-journal-data"), log.at(-1)], ["notes", false, "deploy"]);
  });

  it("starts with no records when the first version that keeps any runs, whatever a volume of its name held", async () => {
    const { engine, volumes } = setUp([reply("notes")], [keeps]);
    volumes.set("mayfly-notes-data", "left by an app of that name");

    await engine.create("keep notes");

    assert.equal(volumes.get("mayfly-notes-data"), "{}");
  });

  it("tries a version that never started on its records before Start runs it, as they may have changed since its trial", async () => {
    const { engine, deployed, triedOn, deployFailures } = setUp([reply("notes"), reply("notes", "", "export default 2;")], [keeps, keeps, misfits]);
    await engine.create("keep notes");
    deployFailures.push("Stop the program using port 18100 and try again");
    await assert.rejects(engine.change("notes", "add tags"), RecordedFailure);

    await assert.rejects(engine.start("notes"), RecordedFailure);

    assert.equal(triedOn.at(-1), "mayfly-notes-data");
    assert.equal(deployed.length, 1);
  });

  it("runs a running app again without trying it, as the records are its own, and tries a stopped one first", async () => {
    const { engine, triedOn } = setUp([reply("notes"), reply("gone")], [keeps, keeps, keeps]);
    await engine.create("keep notes");
    await engine.create("keep notes elsewhere");

    await engine.runAgain("notes");
    await engine.runAgain("gone");

    assert.deepEqual(triedOn, [null, null, "mayfly-gone-data"]);
  });

  it("tries a version that never started on its records before any rerun runs it, and leaves it down when they don't fit", async () => {
    const { engine, deployed, triedOn, deployFailures } = setUp([reply("notes"), reply("notes", "", "export default 2;")], [keeps, keeps, misfits]);
    await engine.create("keep notes");
    deployFailures.push("Stop the program using port 18100 and try again");
    await assert.rejects(engine.change("notes", "add tags"), RecordedFailure);
    const before = deployed.length;

    await engine.turnOnPhone();

    assert.equal(triedOn.at(-1), "mayfly-notes-data");
    assert.equal(deployed.length, before);
  });

  it("copies nothing when an app that keeps none is renamed", async () => {
    const { engine, log } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");

    await engine.rename("lunch", "bills");

    assert.ok(!log.some((entry) => entry === "stop app" || entry.startsWith("copy")));
  });
});

describe("an app's backups", () => {
  it("copies its records before each version runs, and keeps the last three", async () => {
    const { engine, log } = setUp([reply("notes"), reply("notes"), reply("notes"), reply("notes"), reply("notes")], [keeps, keeps, keeps, keeps, keeps]);
    await engine.create("keep notes");
    const versions: string[] = [];
    for (const change of ["add tags", "add dates", "add colours", "add search"]) versions.push((await engine.change("notes", change)).head ?? "");

    const { backups } = (await engine.list())[0]!;

    assert.deepEqual(backups.map((backup) => backup.before), versions.slice(1).map((version) => ({ version })));
    assert.equal(log.filter((entry) => entry.startsWith("copy mayfly-notes-data to mayfly-backup-")).length, 4);
    assert.equal(log.filter((entry) => entry.startsWith("remove mayfly-backup-")).length, 1);
  });

  it("takes back the backup made before a step that failed, so failed tries don't push real backups out", async () => {
    const { engine, volumes, deployFailures, log } = setUp([reply("notes"), reply("notes"), reply("notes"), reply("notes"), reply("notes")], [keeps, keeps, keeps, keeps, keeps, keeps, keeps]);
    await engine.create("keep notes");
    for (const change of ["add tags", "add dates", "add colours"]) await engine.change("notes", change);
    const before = (await engine.list())[0]!.backups;
    log.length = 0;

    for (let tries = 0; tries < 3; tries++) {
      deployFailures.push("Stop the program using port 18100 and try again");
      await assert.rejects(engine.undo("notes"), RecordedFailure);
    }
    deployFailures.push("Stop the program using port 18100 and try again");
    await assert.rejects(engine.change("notes", "add search"), RecordedFailure);

    assert.deepEqual((await engine.list())[0]!.backups, before);
    for (const backup of before) assert.ok(volumes.has(`mayfly-backup-${backup.id}`), backup.id);
    assert.equal([...volumes.keys()].filter((volume) => volume.startsWith("mayfly-backup-")).length, 3);
  });

  it("keeps the backup of the records a restore replaced, when the restore fails after", async () => {
    const { engine, deployFailures } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    deployFailures.push("Stop the program using port 18100 and try again");

    await assert.rejects(engine.restore("notes", backup!.id), RecordedFailure);

    assert.deepEqual((await engine.list())[0]!.backups.at(-1)?.before, { restore: backup!.id });
  });

  it("copies its records before an undo too, and has none to copy before its first version that keeps any", async () => {
    const { engine } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    const first = await engine.create("keep notes");
    await engine.change("notes", "add tags");

    const undone = await engine.undo("notes");

    assert.deepEqual(undone.backups.map((backup) => backup.before), [{ version: undone.versions[1]?.id }, { version: first.head }]);
  });

  it("puts back a backup's records after trying the running version on them, keeping the records it replaces as a backup", async () => {
    const { engine, log, triedOn, volumes } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    await engine.create("keep notes");
    volumes.set("mayfly-notes-data", "old");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    volumes.set("mayfly-notes-data", "new");
    log.length = 0;

    const restored = await engine.restore("notes", backup!.id);

    const replaced = restored.backups.at(-1)!;
    assert.equal(triedOn.at(-1), `mayfly-backup-${backup!.id}`);
    assert.deepEqual(log.slice(0, 3), ["stop app", `copy mayfly-notes-data to mayfly-backup-${replaced.id}`, `copy mayfly-backup-${backup!.id} to mayfly-notes-data`]);
    assert.equal(log.at(-1), "deploy");
    assert.deepEqual([volumes.get("mayfly-notes-data"), volumes.get(`mayfly-backup-${replaced.id}`)], ["old", "new"]);
    assert.deepEqual(replaced.before, { restore: backup!.id });
    assert.deepEqual(restored.conversation.slice(-2).map((turn) => turn.text), [`Restore backup \`${backup!.id}\``, `Restored backup \`${backup!.id}\``]);
  });

  it("leaves the app's records as they were when the running version doesn't fit the backup's", async () => {
    const { engine, log } = setUp([reply("notes"), reply("notes")], [keeps, keeps, crashed]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    log.length = 0;

    await assert.rejects(engine.restore("notes", backup!.id), RecordedFailure);

    assert.ok(!log.some((entry) => entry.endsWith("to mayfly-notes-data")));
    assert.equal((await engine.list())[0]?.conversation.at(-1)?.text, "crashed");
  });

  it("refuses a backup whose records are gone, and runs the app on its own again", async () => {
    const { engine, log, volumes } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    volumes.set("mayfly-notes-data", "now");
    volumes.delete(`mayfly-backup-${backup!.id}`);
    log.length = 0;

    await assert.rejects(engine.restore("notes", backup!.id), /Backup `[0-9a-f]{8}` is gone/);

    assert.deepEqual([volumes.get("mayfly-notes-data"), log.at(-1)], ["now", "deploy"]);
    assert.equal(log.filter((entry) => entry.endsWith("to mayfly-notes-data")).length, 1);
    assert.ok(!(await engine.list())[0]!.backups.some((kept) => kept.id === backup!.id));
  });

  it("runs the app again when the records a restore would replace can't be backed up", async () => {
    const { engine, log, volumes, copyFailures } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    volumes.set("mayfly-notes-data", "now");
    copyFailures.push("mayfly-backup-");
    log.length = 0;

    await assert.rejects(engine.restore("notes", backup!.id), RecordedFailure);

    assert.deepEqual([volumes.get("mayfly-notes-data"), log.at(-1)], ["now", "deploy"]);
  });

  it("puts the app's records back and runs it again when a backup's can't be copied in", async () => {
    const { engine, log, volumes, copyFailures } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    volumes.set("mayfly-notes-data", "now");
    copyFailures.push("mayfly-notes-data");
    log.length = 0;

    await assert.rejects(engine.restore("notes", backup!.id), RecordedFailure);

    assert.deepEqual([volumes.get("mayfly-notes-data"), log.at(-1)], ["now", "deploy"]);
  });

  it("offers the backup from before the version an undo goes back from, when the records don't fit the version before", async () => {
    const { engine } = setUp([reply("notes"), reply("notes")], [keeps, keeps, misfits]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");

    await assert.rejects(engine.undo("notes"), RecordedFailure);

    assert.partialDeepStrictEqual((await engine.list())[0]?.conversation.at(-1), { text: misfits.ok ? "" : misfits.problem, failed: true, withBackup: backup!.id });
  });

  it("offers nothing when the version before fails its trial for another reason", async () => {
    const { engine } = setUp([reply("notes"), reply("notes")], [keeps, keeps, crashed]);
    await engine.create("keep notes");
    await engine.change("notes", "add tags");

    await assert.rejects(engine.undo("notes"), RecordedFailure);

    const failed = (await engine.list())[0]?.conversation.at(-1);
    assert.equal(failed?.from === "mayfly" && failed.withBackup, undefined);
  });

  it("offers nothing when a deploy doesn't fit, which goes back from nothing", async () => {
    const { engine } = setUp([reply("notes"), reply("notes")], [keeps, keeps, misfits]);
    const first = await engine.create("keep notes");
    await engine.change("notes", "add tags");

    await assert.rejects(engine.deploy("notes", first.head!), RecordedFailure);

    const failed = (await engine.list())[0]?.conversation.at(-1);
    assert.equal(failed?.from === "mayfly" && failed.withBackup, undefined);
  });

  it("undoes with a backup: tries the version before on its records, keeps the records it replaces, and runs that version on them", async () => {
    const { engine, log, triedOn, volumes } = setUp([reply("notes"), reply("notes")], [keeps, keeps, keeps]);
    const first = await engine.create("keep notes");
    volumes.set("mayfly-notes-data", "then");
    const { backups: [backup] } = await engine.change("notes", "add tags");
    volumes.set("mayfly-notes-data", "now");
    log.length = 0;

    const undone = await engine.undoWithBackup("notes", backup!.id);

    const replaced = undone.backups.at(-1)!;
    assert.equal(undone.head, first.head);
    assert.equal(triedOn.at(-1), `mayfly-backup-${backup!.id}`);
    assert.deepEqual(log.slice(0, 3), ["stop app", `copy mayfly-notes-data to mayfly-backup-${replaced.id}`, `copy mayfly-backup-${backup!.id} to mayfly-notes-data`]);
    assert.deepEqual([volumes.get("mayfly-notes-data"), volumes.get(`mayfly-backup-${replaced.id}`)], ["then", "now"]);
    assert.deepEqual(undone.conversation.slice(-2).map((turn) => turn.text), [`Undo with backup \`${backup!.id}\``, `Deployed version \`${first.head}\` with backup \`${backup!.id}\`: “keep notes”`]);
  });

  it("refuses a backup it doesn't have", async () => {
    const { engine } = setUp([reply("notes")], [keeps]);
    await engine.create("keep notes");

    await assert.rejects(engine.restore("notes", "0000aaaa"), /`notes` has no backup `0000aaaa`/);
  });

  it("exports an app's records, and refuses for an app that keeps none", async () => {
    const { engine, volumes } = setUp([reply("notes"), reply("lunch")], [keeps, passed]);
    await engine.create("keep notes");
    await engine.create("split lunch bills");
    volumes.set("mayfly-notes-data", '{"note:1":{"text":"hi"}}');

    assert.equal(await engine.exportData("notes"), '{"note:1":{"text":"hi"}}');
    await assert.rejects(engine.exportData("lunch"), /`lunch` keeps no data/);
  });

  it("deletes an app's backups with it", async () => {
    const { engine, log } = setUp([reply("notes"), reply("notes")], [keeps, keeps]);
    await engine.create("keep notes");
    const { backups: [backup] } = await engine.change("notes", "add tags");

    await engine.remove("notes");

    assert.ok(log.includes(`remove mayfly-backup-${backup!.id}`));
  });
});

function containerNamed(objects: readonly KubeObject[] | undefined, name: string) {
  return objects?.find((o): o is Pod => o.kind === "Pod")?.spec.containers.find((c) => c.name === name);
}

// A reply, or an error the model's service fails with instead.
describe("work that passed but couldn't run", () => {
  const TAKEN = "Stop the program using port 18100 and try again";

  it("keeps a new app whole, says why it didn't start, and runs it on Start once that's fixed", async () => {
    const { engine, deployed, deployFailures } = setUp([reply("lunch")]);
    deployFailures.push(TAKEN);

    await assert.rejects(engine.create("split lunch bills"), (error: unknown) => error instanceof RecordedFailure && error.app === "lunch");
    const [kept] = await engine.list();
    assert.equal(kept?.versions.length, 1);
    assert.equal(kept?.head, kept?.versions[0]?.id);
    assert.deepEqual(kept?.conversation.map((turn) => turn.from), ["person", "mayfly"]);
    assert.match(kept?.conversation.at(-1)?.text ?? "", /didn't start: Stop the program using port 18100/);
    const said = kept?.conversation.at(-1);
    assert.ok(said?.from === "mayfly" && said.failed === true);
    assert.deepEqual((await engine.ledger()).map((call) => call.app), ["lunch"]);

    await engine.start("lunch");
    assert.equal(deployed.length, 1);
  });

  it("keeps a change that passed but couldn't run, with the version before it to go back to", async () => {
    const { engine, deployFailures } = setUp([reply("lunch", "", "v1"), reply("lunch", "", "v2")]);
    const before = await engine.create("split lunch bills");
    deployFailures.push(TAKEN);

    await assert.rejects(engine.change("lunch", "add totals"), RecordedFailure);
    const [kept] = await engine.list();
    assert.equal(kept?.versions.length, 2);
    assert.notEqual(kept?.head, before.head);
    assert.match(kept?.conversation.at(-1)?.text ?? "", /didn't start/);
  });
});

describe("sign-in on a port another program holds", () => {
  it("moves to the next port free, runs the app with it, and stays there", async () => {
    const { engine, deployed, synced, takenPorts } = setUp([reply("lunch"), reply("lunch")]);
    takenPorts.add(5556);

    await engine.create("split lunch bills");
    takenPorts.clear();
    await engine.change("lunch", "add totals");

    assert.equal(synced.at(-1)?.signInPort, 5557);
    assert.deepEqual(deployed.map(loginUrlOf).at(-1), "http://localhost:5557/dex/auth");
  });

  it("takes the running apps along, since they send people to it", async () => {
    const { engine, deployed, takenPorts } = setUp([reply("lunch"), reply("notes")]);
    await engine.create("split lunch bills");
    takenPorts.add(5556);

    await engine.create("keep notes");

    const lunch = deployed.filter((objects) => containersOf(objects).length > 0 && names(objects).includes("Pod/mayfly-lunch"));
    assert.deepEqual(lunch.map(loginUrlOf), ["http://localhost:5556/dex/auth", "http://localhost:5557/dex/auth"]);
  });

  it("moves the phone's way to sign in along with it", async () => {
    const { engine, served, takenPorts } = setUp([reply("lunch")]);
    await engine.turnOnPhone();
    takenPorts.add(5556);

    await engine.create("split lunch bills");

    assert.deepEqual(served, new Map([[25557, 5557], [38100, 28100]]));
  });
});

describe("an app on a port another program holds", () => {
  it("moves to the next port no app has, sends sign-in there, and stays", async () => {
    const { engine, synced, takenPorts } = setUp([reply("lunch"), reply("notes"), reply("lunch")]);
    takenPorts.add(18100);

    const lunch = await engine.create("split lunch bills");
    takenPorts.clear();
    const notes = await engine.create("keep notes");
    const changed = await engine.change("lunch", "add totals");

    assert.deepEqual([lunch.url, notes.url, changed.url], ["http://localhost:18101/", "http://localhost:18100/", "http://localhost:18101/"]);
    assert.equal(synced.at(-1)?.apps.find((app) => app.name === "lunch")?.hostPort, 18101);
  });

  it("moves when its phone door's port is the one held, and takes the phone along", async () => {
    const { engine, served, takenPorts } = setUp([reply("lunch")]);
    await engine.turnOnPhone();
    takenPorts.add(28100);

    const lunch = await engine.create("split lunch bills");

    assert.equal(lunch.url, "http://localhost:18101/");
    assert.deepEqual(served, new Map([[25556, 5556], [38101, 28101]]));
  });
});

function loginUrlOf(objects: readonly KubeObject[]): string | undefined {
  return objects.find((o): o is ConfigMap => o.kind === "ConfigMap")?.data.OAUTH2_PROXY_LOGIN_URL;
}

describe("signing in through providers", () => {
  it("starts sign-in again with a provider added or removed, and runs no app again", async () => {
    const { engine, deployed, synced } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    const deploys = deployed.length;

    const google = await engine.addProvider({ name: "Google", issuer: "https://accounts.google.com", clientId: "id", clientSecret: "secret" });
    const shown = await engine.signIn();
    const syncedWith = synced.at(-1)?.providers?.map((provider) => provider.id);
    await engine.removeProvider("google");

    assert.deepEqual(shown.providers, [google]);
    assert.deepEqual(syncedWith, ["google"]);
    assert.deepEqual(synced.at(-1)?.providers, []);
    assert.equal(deployed.length, deploys);
  });

  it("says where providers send people back to", async () => {
    const { engine } = setUp([]);

    assert.equal((await engine.signIn()).callback, "http://localhost:5556/dex/callback");
  });
});

describe("sharing apps with people", () => {
  it("tells sign-in about someone new, and runs no app again", async () => {
    const { engine, deployed, synced } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");

    const ana = await engine.addPerson("ana@example.com");

    assert.deepEqual(synced.at(-1)?.people, [ana]);
    assert.equal(deployed.length, 1);
  });

  it("runs a shared app again letting in the person's group too, and tells sign-in nothing", async () => {
    const { engine, deployed, synced } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    const ana = await engine.addPerson("ana@example.com");
    const syncs = synced.length;

    const view = await engine.share("lunch", ana.email, true);

    assert.deepEqual(view.people, [ana.email]);
    assert.equal(allowedGroupsIn(deployed.at(-1)), `owner,${ana.group},email-owner@mayfly.local,email-ana@example.com`);
    assert.equal(synced.length, syncs);
  });

  it("runs the apps someone could open again without them when they're removed", async () => {
    const { engine, deployed, synced } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    const ana = await engine.addPerson("ana@example.com");
    await engine.share("lunch", ana.email, true);

    await engine.removePerson(ana.email);

    assert.equal(allowedGroupsIn(deployed.at(-1)), "owner,email-owner@mayfly.local");
    assert.deepEqual(synced.at(-1)?.people, []);
    assert.deepEqual(await engine.people(), []);
  });

  it("lets in only the new group after a new password, so the old sessions end", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    const ana = await engine.addPerson("ana@example.com");
    await engine.share("lunch", ana.email, true);

    const renewed = await engine.newPersonPassword(ana.email);

    assert.equal(allowedGroupsIn(deployed.at(-1)), `owner,${renewed.group},email-owner@mayfly.local,email-ana@example.com`);
  });

  it("sets a password the owner chose for someone, in a new group, and refuses one too short", async () => {
    const { engine } = setUp([]);
    const ana = await engine.addPerson("ana@example.com");

    const chosen = await engine.newPersonPassword(ana.email, "ana's own passphrase");

    assert.deepEqual([chosen.password, chosen.group === ana.group], ["ana's own passphrase", false]);
    await assert.rejects(engine.newPersonPassword(ana.email, "too short"), /Use at least 12 characters/);
    assert.equal((await engine.person(ana.email)).password, "ana's own passphrase");
  });

  it("sets a password the owner chose for themselves, ending their sessions as a new one does", async () => {
    const { engine, deployed } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    const before = cookieSecretIn(deployed.at(-1));

    const owner = await engine.newPassword("my own passphrase");

    assert.equal(owner.password, "my own passphrase");
    assert.notEqual(cookieSecretIn(deployed.at(-1)), before);
    await assert.rejects(engine.newPassword("tiny"), /Use at least 12 characters/);
  });
});

function allowedGroupsIn(objects: readonly KubeObject[] | undefined): string | undefined {
  return objects?.find((o): o is ConfigMap => o.kind === "ConfigMap")?.data.OAUTH2_PROXY_ALLOWED_GROUPS;
}

describe("phone access", () => {
  it("is off until turned on", async () => {
    const { engine } = setUp([]);

    assert.equal(await engine.phoneAccess(), null);
  });

  it("refuses to turn on until the private network is ready, saying what to do, and changes nothing", async () => {
    const { engine, served } = setUp([], [], undefined, { state: "no-https" });

    await assert.rejects(engine.turnOnPhone(), /Enable HTTPS/);
    assert.equal(await engine.phoneAccess(), null);
    assert.deepEqual(served, new Map());
  });

  it("says which Windows user holds Tailscale, and what to do about it", async () => {
    const { engine } = setUp([], [], undefined, { state: "other-user", user: "CRITICAL\\jpgalego" });

    await assert.rejects(engine.turnOnPhone(), /Run Podman Desktop as CRITICAL\\jpgalego who runs Tailscale/);
  });

  it("passes on what Tailscale said when Mayfly can't tell how it is", async () => {
    const { engine } = setUp([], [], undefined, { state: "failed", reason: "Access denied." });

    await assert.rejects(engine.turnOnPhone(), /Tailscale.*Access denied\./);
  });

  it("turns on by serving sign-in and each running app's phone door, and running the apps with it", async () => {
    const { engine, served, deployed, synced } = setUp([reply("lunch"), reply("notes"), reply("notes"), reply("notes")], [passed, crashed, crashed, crashed]);
    await engine.create("split lunch bills");
    await engine.create("keep notes");

    const host = await engine.turnOnPhone();

    assert.equal(host, "mayfly.tail1a2b.ts.net");
    assert.equal(await engine.phoneAccess(), host);
    assert.deepEqual(served, new Map([[25556, 5556], [38100, 28100]]));
    assert.deepEqual(containersOf(deployed.at(-1)), ["auth-proxy", "phone-door", "app"]);
    assert.equal(synced.at(-1)?.phoneHost, host);
  });

  it("gives an app made while it's on a phone door from the start", async () => {
    const { engine, served, deployed } = setUp([reply("lunch")]);
    await engine.turnOnPhone();

    await engine.create("split lunch bills");

    assert.deepEqual(served, new Map([[25556, 5556], [38100, 28100]]));
    assert.deepEqual(containersOf(deployed.at(-1)), ["auth-proxy", "phone-door", "app"]);
  });

  it("stops serving a removed app's port, and sign-in's with the last app", async () => {
    const { engine, served } = setUp([reply("lunch")]);
    await engine.turnOnPhone();
    await engine.create("split lunch bills");

    await engine.remove("lunch");

    assert.deepEqual(served, new Map());
  });

  it("turns off by serving nothing and running the apps through their localhost door only", async () => {
    const { engine, served, deployed } = setUp([reply("lunch")]);
    await engine.turnOnPhone();
    await engine.create("split lunch bills");

    await engine.turnOffPhone();

    assert.equal(await engine.phoneAccess(), null);
    assert.deepEqual(served, new Map());
    assert.deepEqual(containersOf(deployed.at(-1)), ["auth-proxy", "app"]);
  });

  it("deploys whatever Tailscale says, says apart what it couldn't do, and opens the door once Tailscale answers", async () => {
    const { engine, served, tailscale } = setUp([reply("lunch"), reply("lunch")]);
    await engine.turnOnPhone();
    await engine.create("split lunch bills");
    served.clear();
    tailscale.down = true;

    const changed = await engine.change("lunch", "round to the cent");
    const started = await engine.start("lunch");

    assert.equal(changed.head, changed.versions.at(-1)?.id);
    assert.match(started.conversation.at(-1)?.text ?? "", /^Started/);
    assert.equal(engine.phoneTrouble(), "Tailscale could not serve port 25556");
    tailscale.down = false;
    await engine.star("lunch", true);
    assert.deepEqual(served, new Map([[25556, 5556], [38100, 28100]]));
    assert.equal(engine.phoneTrouble(), null);
  });

  it("removes an app and turns off with Tailscale quit, and stops serving their ports once it answers", async () => {
    const { engine, served, tailscale } = setUp([reply("lunch"), reply("notes")]);
    await engine.turnOnPhone();
    await engine.create("split lunch bills");
    await engine.create("keep notes");
    tailscale.down = true;

    await engine.remove("lunch");
    await engine.turnOffPhone();

    assert.equal(await engine.phoneAccess(), null);
    assert.deepEqual(served, new Map([[25556, 5556], [38100, 28100], [38101, 28101]]));
    tailscale.down = false;
    await engine.star("notes", true);
    assert.deepEqual(served, new Map());
    assert.equal(engine.phoneTrouble(), null);
  });

  it("leaves served a port it couldn't close that a new app opens again", async () => {
    const { engine, served, tailscale } = setUp([reply("lunch"), reply("notes")]);
    await engine.turnOnPhone();
    await engine.create("split lunch bills");
    tailscale.down = true;
    await engine.remove("lunch");
    tailscale.down = false;

    await engine.create("keep notes");

    assert.deepEqual(served, new Map([[25556, 5556], [38100, 28100]]));
  });

  it("takes a door of the shell's own off once Tailscale answers, and keeps it when it's opened again first", async () => {
    const { engine, served, tailscale } = setUp([]);
    await engine.openDoor(38099, 18099);
    tailscale.down = true;

    await engine.closeDoor(38099);
    tailscale.down = false;
    await engine.openDoor(38099, 18098);
    await engine.newPassword();

    assert.deepEqual(served, new Map([[38099, 18098]]));
    tailscale.down = true;
    await assert.rejects(engine.openDoor(38099, 18097), /could not serve port 38099/);
  });
});

describe("stopping the model's work", () => {
  it("ends the reply it's writing, and the conversation keeps the request as stopped", async () => {
    const { engine } = setUp([reply("lunch"), SILENT]);
    await engine.create("split lunch bills");

    const changing = engine.change("lunch", "add totals");
    await settled();
    engine.stop();

    await assert.rejects(changing, { message: "Stopped" });
    const [lunch] = await engine.list();
    assert.deepEqual(lunch?.conversation.slice(-2).map((turn) => turn.text), ["add totals", "Stopped"]);
  });

  it("starts no other attempt once stopped while one is tried", async () => {
    const { engine, asked } = setUp([reply("lunch"), reply("lunch"), reply("lunch")], [passed, crashed]);
    await engine.create("split lunch bills");

    await assert.rejects(engine.change("lunch", "add totals", (step) => step.kind === "trying" && engine.stop()), { message: "Stopped" });

    assert.equal(asked.length, 2);
  });

  it("stops a question being answered", async () => {
    const { engine } = setUp([reply("lunch"), SILENT]);
    await engine.create("split lunch bills");

    const asking = engine.ask("lunch", "How does it split?");
    await settled();
    engine.stop();

    await assert.rejects(asking, { message: "Stopped" });
  });
});

describe("leftovers", () => {
  it("removes pods of apps it doesn't have, which can hold an app's port, and trials, and keeps its own", async () => {
    const { engine, pods, log } = setUp([reply("lunch")]);
    await engine.create("split lunch bills");
    for (const pod of ["mayfly-lunch", "mayfly-dex", "mayfly-renamed"]) pods.add(pod);

    await engine.clearLeftovers();

    assert.deepEqual([...pods], ["mayfly-lunch", "mayfly-dex"]);
    assert.ok(log.includes("forget trials"));
  });

  it("names volumes of records no app, backup or sign-in uses, and not the settings Podman copies for a pod", async () => {
    const { engine, volumes } = setUp([reply("lunch"), reply("lunch")], [keeps, keeps]);
    await engine.create("split lunch bills");
    await engine.change("lunch", "round to the cent");
    for (const volume of ["mayfly-dex-data", "mayfly-renamed-data", "mayfly-backup-0a1b2c3d", "mayfly-lunch-proxy", "mayfly-dex-config"]) volumes.set(volume, "{}");

    assert.deepEqual(await engine.strayVolumes(), ["mayfly-renamed-data", "mayfly-backup-0a1b2c3d"]);
  });
});

describe("pairing a phone", () => {
  it("pairs the phone that brings the code, once, and lists it without what proves it", async () => {
    const { engine } = setUp([]);
    const { code } = await engine.offerPairing();

    const token = await engine.pair(code, "iPhone");

    assert.equal((await engine.pairedPhone(token))?.name, "iPhone");
    assert.deepEqual((await engine.phones()).map((phone) => Object.keys(phone).sort()), [["id", "name", "pairedAt"]]);
    await assert.rejects(engine.pair(code, "Another phone"), /doesn't work/);
  });

  it("stops an earlier code working once it offers a new one", async () => {
    const { engine } = setUp([]);
    const { code: earlier } = await engine.offerPairing();
    const { code } = await engine.offerPairing();

    await assert.rejects(engine.pair(earlier, "iPhone"), /doesn't work/);
    assert.match(await engine.pair(code, "iPhone"), /^[\w-]{43}$/);
  });

  it("pairs an owner's device from an owner's code, and says it's an owner's", async () => {
    const { engine } = setUp([]);

    const token = await engine.pair((await engine.offerPairing(true)).code, "iPhone");

    assert.equal((await engine.pairedPhone(token))?.owner, true);
  });

  it("forgets a phone, whose token then stops working", async () => {
    const { engine } = setUp([]);
    const token = await engine.pair((await engine.offerPairing()).code, "iPhone");
    const [phone] = await engine.phones();

    await engine.forgetPhone(phone?.id ?? "");

    assert.equal(await engine.pairedPhone(token), null);
    assert.deepEqual(await engine.phones(), []);
  });
});

describe("the recovery code", () => {
  it("pairs a new owner's device once, and is spent", async () => {
    const { engine } = setUp([]);
    const code = await engine.newRecoveryCode();

    const token = await engine.recover(code, "Pixel");

    const device = await engine.pairedPhone(token);
    assert.deepEqual([device?.name, device?.owner], ["Pixel", true]);
    assert.equal(await engine.recoveryCodeSet(), false);
    await assert.rejects(engine.recover(code, "Pixel"), /recovery code doesn't work/);
  });

  it("says whether it works, for setup, without spending it", async () => {
    const { engine } = setUp([]);
    const code = await engine.newRecoveryCode();

    assert.equal(await engine.recoveryWorks("not-the-code"), false);
    assert.equal(await engine.recoveryWorks(code), true);
    assert.equal(await engine.recoveryCodeSet(), true);
  });

  it("stops the one before working once a new one is made", async () => {
    const { engine } = setUp([]);
    const earlier = await engine.newRecoveryCode();
    await engine.newRecoveryCode();

    await assert.rejects(engine.recover(earlier, "Pixel"), /recovery code doesn't work/);
    assert.deepEqual(await engine.phones(), []);
  });
});

function containersOf(objects: readonly KubeObject[] | undefined): string[] {
  const pod = objects?.find((o): o is Pod => o.kind === "Pod");
  return pod?.spec.containers.map((c) => c.name) ?? [];
}

function setUp(replies: (string | Error)[], trials: Trial[] = [], named: (id: string | null) => string = () => "the test model", network: PhoneNetworkStatus = { state: "ready", host: "mayfly.tail1a2b.ts.net" }) {
  const log: string[] = [];
  const asked: string[] = [];
  /** What the app's logs say, when a test needs them to say something. */
  const logged: string[] = [];
  const deployed: (readonly KubeObject[])[] = [];
  const removed: (readonly KubeObject[])[] = [];
  const synced: State[] = [];
  /** Apps whose images were removed, by name. */
  const forgotten: string[] = [];
  let state: State = EMPTY_STATE;
  const store: StateStore = {
    load: async () => state,
    save: async (next) => void (state = next),
  };
  /** Why the next deploys fail, one reason each, as when something else holds a port. */
  const deployFailures: string[] = [];
  /** Deploys that wait until a test lets them go on, as a slow Podman makes them. */
  const holds: Promise<void>[] = [];
  const holdDeploy = (): (() => void) => {
    let release = (): void => {};
    holds.push(new Promise((resolve) => (release = resolve)));
    return release;
  };
  /** The records on each volume, as the app's export would give them. A claim makes its volume, with none. */
  const volumes = new Map<string, string>();
  /** Pods Podman has that no deploy here made, as work cut short leaves. */
  const pods = new Set<string>();
  const claimed = (objects: readonly KubeObject[]): string[] => objects.filter((o) => o.kind === "PersistentVolumeClaim").map((o) => o.metadata.name);
  const deployer: Deployer = {
    deploy: async (objects) => {
      await holds.shift();
      const failure = deployFailures.shift();
      if (failure !== undefined) throw new Error(failure);
      const held = objects.flatMap((o) => (o.kind === "Pod" ? o.spec.containers.flatMap((c) => (c.ports ?? []).map((p) => p.hostPort)) : [])).find((port) => port !== undefined && takenPorts.has(port));
      if (held !== undefined) throw new PortTaken(held);
      log.push("deploy");
      deployed.push(objects);
      for (const volume of claimed(objects)) if (!volumes.has(volume)) volumes.set(volume, "{}");
    },
    stop: async () => void log.push("stop app"),
    remove: async (objects) => {
      log.push("remove");
      removed.push(objects);
      for (const volume of claimed(objects)) volumes.delete(volume);
    },
    removePod: async (name) => void pods.delete(name),
  };
  /** Volumes, or the start of their names, whose next copy in fails after their records went, one each, as a copy cut short does. */
  const copyFailures: string[] = [];
  const data: AppData = {
    copy: async (from, to) => {
      log.push(`copy ${from} to ${to}`);
      const records = volumes.get(from);
      if (records === undefined) return false;
      volumes.delete(to);
      const failing = copyFailures.findIndex((volume) => to.startsWith(volume));
      if (failing !== -1) throw new Error(`copy to ${copyFailures.splice(failing, 1)[0]} failed`);
      volumes.set(to, records);
      return true;
    },
    remove: async (volume) => void (log.push(`remove ${volume}`), volumes.delete(volume)),
    export: async (volume) => volumes.get(volume) ?? "{}",
    import: async (volume, records) => void (log.push(`import ${volume}`), volumes.set(volume, records)),
  };
  /** Ports another program holds, where Dex can't listen. */
  const takenPorts = new Set<number>();
  const identity: IdentitySource = {
    pod: "mayfly-dex",
    volume: "mayfly-dex-data",
    preferredPort: 5556,
    sync: async (next, port) => {
      if (takenPorts.has(port)) throw new PortTaken(port);
      log.push("sync");
      synced.push(next);
    },
    stop: async () => void log.push("stop"),
    settingsFor: (_app, port) => ({
      proxy: { OAUTH2_PROXY_CLIENT_ID: "fake", OAUTH2_PROXY_LOGIN_URL: `http://localhost:${port}/dex/auth` },
      endSessionUrl: `http://localhost:${port}/dex/logout`,
    }),
    callback: (port, phoneHost) => (phoneHost === null ? `http://localhost:${port}/dex/callback` : `https://${phoneHost}:${port + 20000}/dex/callback`),
  };
  const models = (id: string | null): ModelProvider => ({
    name: named(id),
    provider: "the test provider",
    complete: async (_system, messages: readonly Message[], _listener, signal) => {
      asked.push(textOf(messages[0]?.content ?? ""));
      const next = replies.shift() ?? "";
      if (next instanceof Error) throw next;
      if (next === SILENT) await new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
      return { text: next, thinking: "", usage: COST };
    },
  });
  /** Whose records each trial ran on, or null for none. */
  const triedOn: (string | null)[] = [];
  const builder: Builder = {
    // Tagged by the code, as Podman's builder does.
    build: async (name, routes) => `localhost/mayfly-app-${name}:${createHash("sha256").update(routes).digest("hex").slice(0, 12)}`,
    trial: async (_image, records) => (triedOn.push(records), trials.shift() ?? passed),
    forget: async (name) => void forgotten.push(name),
    forgetTrials: async () => void log.push("forget trials"),
  };
  const observer: Observer = {
    logs: async (pod, container) => (logged.length > 0 ? logged : [`2026-11-26T15:04:05Z ${pod} ${container}`]),
    // Each pod runs what its last deploy that went through gave it.
    health: async (pods) =>
      pods
        .filter((pod) => pod !== "mayfly-gone")
        .map((pod) => {
          const image = deployed.findLast((objects) => objects.some((o) => o.kind === "Pod" && o.metadata.name === pod))?.find((o): o is Pod => o.kind === "Pod")?.spec.containers.find((c) => c.name === "app")?.image;
          return { pod, containers: [{ name: "app", state: "running", status: "Up", restarts: 0, image: image ?? "none" }] };
        }),
    mayflyObjects: async () => ({ pods: [...pods], volumes: [...volumes.keys()] }),
  };
  // Attached files, kept by their hash.
  const kept = new Map<string, Uint8Array>();
  const files: FileStore = {
    put: async (data) => {
      const id = createHash("sha256").update(data).digest("hex");
      kept.set(id, data);
      return id;
    },
    get: async (id) => kept.get(id) ?? Promise.reject(new Error(`no file ${id}`)),
    remove: async (id) => void kept.delete(id),
  };
  // What the private network serves for the phone: each port, and the loopback port it forwards to.
  const served = new Map<number, number>();
  /** Whether Tailscale is quit, so every call to it fails. */
  const tailscale = { down: false };
  const phoneNetwork: PhoneNetwork = {
    status: async () => network,
    serve: async (port, to) => {
      if (tailscale.down) throw new Error(`Tailscale could not serve port ${port}`);
      served.set(port, to);
    },
    stop: async (port) => {
      if (tailscale.down) throw new Error(`Tailscale could not stop serving port ${port}`);
      served.delete(port);
    },
  };
  const engine = createEngine({ store, deployer, observer, identity, models, builder, data, files, phoneNetwork });
  return { engine, saved: () => state, deployed, removed, synced, forgotten, served, tailscale, pods, log, asked, logged, kept, deployFailures, takenPorts, holdDeploy, triedOn, volumes, copyFailures };
}

/** The cookie secret an app's proxy got, from the Secret among its objects. */
function cookieSecretIn(objects: readonly KubeObject[] | undefined): string | undefined {
  const secret = objects?.find((object) => object.kind === "Secret");
  return secret?.kind === "Secret" ? secret.stringData["cookie-secret"] : undefined;
}

function names(objects: readonly KubeObject[] | undefined): string[] {
  return (objects ?? []).map((o) => `${o.kind}/${o.metadata.name}`);
}

function secretOf(objects: readonly KubeObject[] | undefined) {
  return objects?.find((o) => o.kind === "Secret");
}
