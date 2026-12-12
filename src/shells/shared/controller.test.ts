import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RecordedFailure, Stopped, type AppView, type Engine, type PhoneView } from "../../engine/engine.ts";
import type { ModelCall, SignInProvider } from "../../engine/state.ts";
import type { Step, Watcher } from "../../engine/step.ts";
import { createController } from "./controller.ts";
import type { Examination } from "./doctor.ts";
import type { MailAccount, Outgoing } from "./mail-account.ts";
import type { ToUi } from "./messages.ts";
import type { Models, ModelSetting } from "./settings.ts";

const lunch: AppView = {
  name: "lunch-split",
  url: "http://localhost:18100/",
  conversation: [{ from: "person", text: "split lunch bills", at: 0 }],
  model: "openai",
  starred: false,
  head: "v1",
  versions: [],
  spent: { input: 100, output: 20, thinking: 0 },
  people: [],
  keepsData: false,
  backups: [],
};
const owner = { email: "owner@mayfly.local", username: "owner", password: "s3cret-pass" };
const openai: ModelSetting = { id: "openai", provider: "openai", baseUrl: "", model: "gpt-6.2-sol" };
const local: ModelSetting = { id: "", provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "qwen3" };
const OPENAI_ENDPOINT = "https://api.openai.com/v1";
const writing: Step = { kind: "writing", attempt: 1 };
const draft = (text: string): Step => ({ kind: "draft", text });
const call: ModelCall = { at: 1, app: "lunch-split", provider: "OpenAI", model: "OpenAI · gpt-6.2-sol", spent: { input: 500, output: 80, thinking: 0 } };
const thinking = (text: string): Step => ({ kind: "thinking", text });
// How long the fake model takes to answer, so the answer is still coming when the page is sent it.
const ANSWER_MS = 1000;

describe("the Mayfly panel's controller", () => {
  it("adds a provider to sign in through, and shows it without its secret, and removes it", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "add-provider", provider: { name: "Google", issuer: "https://accounts.google.com", clientId: "id", clientSecret: "secret" } });
    const shown = posted.filter((message): message is Extract<ToUi, { type: "state" }> => message.type === "state").at(-1);
    await handle({ type: "remove-provider", id: "google" });

    assert.ok(posted.some((message) => message.type === "form-saved" && message.form === "provider"));
    assert.deepEqual(shown?.signIn.providers, [{ id: "google", name: "Google", issuer: "https://accounts.google.com", clientId: "id" }]);
    assert.doesNotMatch(JSON.stringify(posted), /"secret"/);
    assert.deepEqual(calls.slice(-2), ["add provider Google", "remove provider google"]);
  });

  it("offers a repository's files, saves the one chosen to run here, and downloads it", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "model-files", repo: " owner/model " });
    const offered = posted.at(-1);
    await handle({ type: "save-model", model: { id: "", provider: "local", baseUrl: "", model: "owner/model" }, apiKey: "", path: "model.gguf" });
    const saved = stateOf(posted.at(-1))?.models.at(-1);
    await handle({ type: "fetch-model", id: saved?.id ?? "" });

    assert.deepEqual(offered, { type: "model-files", repo: "owner/model", files: [{ path: "model.gguf", size: 2e9, fits: true }] });
    assert.equal(saved?.label, "Local · model");
    assert.deepEqual(calls.slice(-2), ["download model.gguf", "download model.gguf"]);
  });

  it("tells the page the models Hugging Face hosts, for the form to suggest", async () => {
    const { handle, posted } = setUp({ apps: [lunch] });

    await handle({ type: "offered-models" });

    assert.deepEqual(posted.at(-1), { type: "offered-models", ids: ["Qwen/Qwen3.5-9B"] });
  });

  it("takes a provider only with every part as text", async () => {
    const { handle, calls } = setUp({ apps: [lunch] });

    await handle({ type: "add-provider", provider: { name: "Google", issuer: "https://accounts.google.com", clientId: 7, clientSecret: "secret" } });
    await handle({ type: "add-provider" });

    assert.ok(!calls.some((call) => call.startsWith("add provider")));
  });

  it("shows the apps, who signs in, the models and whether their keys are saved, and the tokens spent", async () => {
    const { handle, posted } = setUp({ apps: [lunch] });

    await handle({ type: "ready" });

    assert.deepEqual(posted.at(-1), {
      type: "state",
      apps: [lunch],
      owner: owner.email,
      people: [],
      signIn: { providers: [], callback: "https://mayfly.tail1a2b.ts.net:25556/dex/callback" },
      models: [{ ...openai, label: "OpenAI · gpt-6.2-sol", hasApiKey: true }],
      defaultModel: "openai",
      spent: { input: 500, output: 80, thinking: 0 },
      working: null,
      developer: false,
      autostart: false,
      phoneHost: null,
      phoneTrouble: null,
      mail: null,
      phoneCreation: false,
      phones: [],
      place: "computer",
      recovery: false,
    });
  });

  it("makes a new app, showing the work while it runs, then shows the app and opens it", async () => {
    const { handle, posted, opened, calls } = setUp({ apps: [] });

    await handle({ type: "send", app: null, request: " split lunch bills " });

    assert.deepEqual(calls, ["create split lunch bills with openai"]);
    assert.partialDeepStrictEqual(stateOf(posted[0])?.working, { app: null, request: "split lunch bills", kind: "create", steps: [] });
    assert.equal(stateOf(posted[1])?.working, null);
    assert.deepEqual(posted[2], { type: "created", name: "lunch-split" });
    assert.deepEqual(opened, [lunch.url]);
  });

  it("leaves a new app a phone asked for closed on the computer, where the phone's holder could have it open with the owner's sign-in", async () => {
    const { handle, posted, opened } = setUp({ apps: [] });

    await handle({ type: "send", app: null, request: "split lunch bills" }, "phone");

    assert.deepEqual(posted.at(-1), { type: "created", name: "lunch-split" });
    assert.deepEqual(opened, []);
  });

  it("ignores a name or an id longer than any Mayfly gives", async () => {
    const { handle, calls } = setUp({ apps: [lunch] });

    await handle({ type: "start", app: "x".repeat(65) }, "phone");
    await handle({ type: "attachment", app: "lunch", id: "x".repeat(65) }, "phone");

    assert.deepEqual(calls, []);
  });

  it("takes the next request after a post failed as Remove started", async () => {
    const { handle, calls } = setUp({ apps: [lunch], postFails: ["state file busy"] });

    await handle({ type: "remove", name: "lunch-split" });
    await handle({ type: "send", app: "lunch-split", request: "add tips" });

    assert.deepEqual(calls, ["change lunch-split add tips"]);
  });

  it("passes a new name too long for an app on to the engine, which says why it won't do", async () => {
    const { handle, calls } = setUp({ apps: [lunch] });

    await handle({ type: "rename", app: "lunch-split", name: "x".repeat(70) });

    assert.deepEqual(calls, [`rename lunch-split ${"x".repeat(70)}`]);
  });

  it("says which stopped apps it left when other work came first", async () => {
    const { handle, posted, finish } = setUp({ apps: [lunch], stopped: ["lunch-split", "notes"], waitForCreate: true });

    const creating = handle({ type: "send", app: null, request: "split lunch bills" });
    await handle({ type: "start-stopped" });
    finish();
    await creating;

    assert.ok(posted.some((m) => m.type === "notice" && m.text === "Start the 2 stopped apps once this work is done"));
  });

  it("takes the next request after a post failed as work started", async () => {
    const { handle, calls } = setUp({ apps: [lunch], postFails: ["state file busy"] });

    await handle({ type: "send", app: "lunch-split", request: "add tips" });
    await handle({ type: "send", app: "lunch-split", request: "add tips" });

    assert.deepEqual(calls, ["change lunch-split add tips"]);
  });

  it("shows each step of the work as it happens", async () => {
    const { handle, posted } = setUp({ apps: [], steps: [writing, { kind: "wrote", routes: "x" }] });

    await handle({ type: "send", app: null, request: "split lunch bills" });

    const progress = posted.flatMap((m) => (m.type === "progress" ? [m.working.steps.map((s) => s.kind)] : []));
    assert.deepEqual(progress, [["writing"], ["writing", "wrote"]]);
  });

  it("passes on the model's latest draft a few times a second to a developer", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { handle, posted, finish } = setUp({ apps: [], steps: [writing, draft("a"), draft("ab"), draft("abc")], developer: true, waitForCreate: true });

    const sending = handle({ type: "send", app: null, request: "split lunch bills" });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(150);
    finish();
    await sending;

    const progress = posted.flatMap((m) => (m.type === "progress" ? [m.working.steps] : []));
    assert.deepEqual(progress, [[writing], [writing, draft("abc")]]);
  });

  it("passes on the model's latest thinking with its draft, keeping the thinking once the draft starts", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const steps = [writing, thinking("a"), thinking("a list"), draft("n"), draft("name")];
    const { handle, posted, finish } = setUp({ apps: [], steps, developer: true, waitForCreate: true });

    const sending = handle({ type: "send", app: null, request: "split lunch bills" });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(150);
    finish();
    await sending;

    const progress = posted.flatMap((m) => (m.type === "progress" ? [m.working.steps] : []));
    assert.deepEqual(progress, [[writing], [writing, thinking("a list"), draft("name")]]);
  });

  it("keeps the draft to itself when developer mode is off", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { handle, posted } = setUp({ apps: [], steps: [writing, draft("a")] });

    await handle({ type: "send", app: null, request: "split lunch bills" });
    t.mock.timers.tick(150);

    assert.equal(posted.filter((m) => m.type === "progress").length, 1);
  });

  it("answers a question about an app, showing the answer as it comes even with developer mode off, and refuses an empty one", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { handle, posted, calls } = setUp({ apps: [lunch], steps: [draft("It adds")] });

    const asking = handle({ type: "ask", app: "lunch-split", question: " How does it split? " });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(150);
    const streamed = posted.some((m) => m.type === "progress" && m.working.steps.at(-1)?.kind === "draft");
    t.mock.timers.tick(ANSWER_MS);
    await asking;
    await handle({ type: "ask", app: "lunch-split", question: "  " });

    assert.deepEqual(calls, ["ask lunch-split How does it split?"]);
    assert.equal(stateOf(posted[0])?.working?.kind, "ask");
    assert.ok(streamed);
    assert.equal(posted.at(-1)?.type, "error");
  });

  it("fixes, retries, undoes and starts, showing each as work while it runs, as the command that asked for it", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    for (const type of ["fix", "retry", "undo", "start"] as const) await handle({ type, app: "lunch-split" });

    assert.deepEqual(calls, ["fix lunch-split", "retry lunch-split", "undo lunch-split", "start lunch-split"]);
    assert.deepEqual(
      posted.flatMap((m) => stateOf(m)?.working?.kind ?? []),
      ["change", "change", "deploy", "start"],
    );
    assert.deepEqual(
      posted.flatMap((m) => stateOf(m)?.working?.request ?? []),
      ["/fix", "/retry", "/undo", "/start"],
    );
  });

  it("renames an app, telling the page its new name before the state without the old one", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "rename", app: "lunch-split", name: " bills " });

    assert.deepEqual(calls, ["rename lunch-split bills"]);
    assert.equal(stateOf(posted[0])?.working?.kind, "rename");
    assert.deepEqual(posted.at(-2), { type: "renamed", from: "lunch-split", to: "bills" });
    assert.equal(stateOf(posted.at(-1))?.working, null);
  });

  it("deploys a version, showing the work while it runs", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "deploy", app: "lunch-split", version: "v1" });

    assert.deepEqual(calls, ["deploy lunch-split v1"]);
    assert.equal(stateOf(posted[0])?.working?.kind, "deploy");
    assert.equal(stateOf(posted.at(-1))?.working, null);
  });

  it("restores a backup, showing the work while it runs", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "restore", app: "lunch-split", id: "0a1b2c3d" });

    assert.deepEqual(calls, ["restore lunch-split 0a1b2c3d"]);
    assert.equal(stateOf(posted[0])?.working?.kind, "restore");
    assert.equal(stateOf(posted.at(-1))?.working, null);
  });

  it("says a restore worked though the app's last attempt failed", async () => {
    const failed = { id: "v2", parent: "v1", request: "add totals", by: { kind: "model", name: "OpenAI · gpt-6.2-sol" }, attempt: 1, summary: "", problem: "crashed", spent: { input: 0, output: 0, thinking: 0 }, at: 1, lines: 0, thinkingWords: 0 } as const;
    const { handle, notes } = setUp({ apps: [{ ...lunch, versions: [failed] }] });

    await handle({ type: "restore", app: "lunch-split", id: "0a1b2c3d" });

    assert.deepEqual(notes.at(-1), { text: "Restored the data of lunch-split", failed: false, seen: true });
  });

  it("undoes with a backup, showing the work while it runs", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "undo-with-backup", app: "lunch-split", id: "0a1b2c3d" });

    assert.deepEqual(calls, ["undo lunch-split with 0a1b2c3d"]);
    assert.equal(stateOf(posted[0])?.working?.request, "Undo with backup `0a1b2c3d`");
  });

  it("saves an app's data where the person picks, and says nothing when they cancel", async () => {
    const { handle, posted, saved } = setUp({ apps: [lunch] });

    await handle({ type: "export-data", app: "lunch-split" });
    saved.cancel = true;
    await handle({ type: "export-data", app: "lunch-split" });

    assert.deepEqual(saved.files, [["lunch-split.json", '{"visit:1":{"count":1}}']]);
    assert.deepEqual(posted, [{ type: "notice", text: "Saved the data of `lunch-split` to `lunch-split.json`" }]);
  });

  it("saves code edited by hand from a version, and refuses empty code", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "save", app: "lunch-split", from: "v1", routes: "export default 2;\n", message: " Say two " });
    await handle({ type: "save", app: "lunch-split", from: "v1", routes: "  ", message: "" });

    assert.deepEqual(calls, ["save lunch-split v1 export default 2; Say two"]);
    assert.equal(stateOf(posted[0])?.working?.kind, "save");
    assert.deepEqual(posted.find((m) => m.type === "saved"), { type: "saved", app: "lunch-split", version: "v2" });
    assert.equal(posted.at(-1)?.type, "error");
  });

  it("says how the apps and the sign-in service are doing", async () => {
    const { handle, posted } = setUp({ apps: [lunch] });

    await handle({ type: "health" });

    assert.deepEqual(posted, [{ type: "health", services: [{ name: "lunch-split", kind: "app", pod: "mayfly-lunch-split", containers: [] }] }]);
  });

  it("says no app runs when Podman doesn't answer, and why only once", async () => {
    const { handle, posted } = setUp({ apps: [lunch], healthFails: "Cannot connect to Podman" });

    for (let poll = 0; poll < 3; poll++) await handle({ type: "health" });

    assert.deepEqual(posted, [
      { type: "health", services: [] },
      { type: "error", text: "Cannot connect to Podman" },
      { type: "health", services: [] },
      { type: "health", services: [] },
    ]);
  });

  it("keeps what it did in an activity log, and passes on a container's logs", async () => {
    const { handle, posted } = setUp({ apps: [lunch], createFails: "The model's service is down." });

    await handle({ type: "send", app: "lunch-split", request: "add totals" });
    await handle({ type: "send", app: null, request: "keep notes" });
    await handle({ type: "activity" });
    await handle({ type: "logs", pod: "mayfly-lunch-split", container: "app" });

    const activity = posted.find((m) => m.type === "activity");
    assert.deepEqual(
      activity?.type === "activity" ? activity.entries.map((entry) => [entry.level, entry.text]) : [],
      [
        ["info", "Started: add totals"],
        ["info", "Changed lunch-split"],
        ["info", "Started: keep notes"],
        ["error", "The model's service is down."],
      ],
    );
    assert.deepEqual(posted.at(-1), { type: "logs", pod: "mayfly-lunch-split", container: "app", lines: ["2026-11-26T15:04:05Z mayfly-lunch-split app"] });
  });

  it("passes on what the doctor tells as it checks", async () => {
    const { handle, posted } = setUp({ apps: [] });

    await handle({ type: "doctor" });

    assert.deepEqual(posted, [{ type: "doctor", ready: [{ name: "Podman", status: "pass", detail: "Podman 5.8.9 is running" }], models: [{ id: "openai", status: "pass", detail: "Ready" }] }]);
  });

  it("changes the owner's email, and copies a new password without sending it to the page", async () => {
    const { handle, calls, copied, posted } = setUp({ apps: [] });

    await handle({ type: "owner-email", email: "me@home.test" });
    await handle({ type: "new-password" });

    assert.deepEqual(calls, ["email me@home.test"]);
    assert.deepEqual(copied, ["brand-new-pass"]);
    assert.ok(!JSON.stringify(posted).includes("brand-new-pass"));
  });

  it("sets the password the person typed, for the owner and for someone else, and says so", async () => {
    const { handle, calls, copied, posted } = setUp({ apps: [] });

    await handle({ type: "new-password", password: "my own passphrase" });
    await handle({ type: "new-password", email: "ana@example.com", password: "ana's own passphrase" });

    assert.deepEqual(calls, ["password my own passphrase", "password ana@example.com ana's own passphrase"]);
    assert.deepEqual(copied, []);
    assert.deepEqual(posted.filter((message) => message.type === "notice"), [{ type: "notice", text: "Password changed" }]);
    assert.deepEqual(posted.filter((message) => message.type === "form-saved"), [{ type: "form-saved", form: "password" }, { type: "form-saved", form: "password" }]);
  });

  it("marks an app as a favourite", async () => {
    const { handle, calls, posted } = setUp({ apps: [lunch] });

    await handle({ type: "star", app: "lunch-split", starred: true });

    assert.deepEqual(calls, ["star lunch-split true"]);
    assert.equal(posted.at(-1)?.type, "state");
  });

  it("sends the code of a version the page asks for, and the model's thinking", async () => {
    const { handle, posted } = setUp({ apps: [lunch] });

    await handle({ type: "code", app: "lunch-split", version: "v1" });

    assert.deepEqual(posted, [{ type: "code", app: "lunch-split", version: "v1", routes: "export default 1;\n", thinking: "One route will do." }]);
  });

  it("sends the ledger of model calls when the page asks for it", async () => {
    const { handle, posted } = setUp({ apps: [] });

    await handle({ type: "ledger" });

    assert.deepEqual(posted, [{ type: "ledger", calls: [call] }]);
  });

  it("remembers whether developer mode is on", async () => {
    const { handle, posted } = setUp({ apps: [] });

    await handle({ type: "developer", on: true });

    assert.equal(stateOf(posted.at(-1))?.developer, true);
  });

  it("remembers whether to start stopped apps when Podman Desktop starts, off at first", async () => {
    const { handle, posted } = setUp({ apps: [] });

    await handle({ type: "ready" });
    await handle({ type: "autostart", on: true });

    assert.deepEqual([stateOf(posted.at(-2))?.autostart, stateOf(posted.at(-1))?.autostart], [false, true]);
  });

  describe("making apps from the phone", () => {
    const phones = [
      { id: "a1b2c3d4", name: "iPhone", pairedAt: 1 },
      { id: "e5f6a7b8", name: "iPad", pairedAt: 2 },
    ];

    it("turns on only once phone access is on, serving the phone page", async () => {
      const { handle, posted, calls } = setUp({ apps: [lunch] });

      await handle({ type: "phone-creation", on: true });
      const refused = posted.at(-1);
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      assert.deepEqual(refused, { type: "error", text: "Turn on phone access first" });
      assert.deepEqual(calls, ["turn on phone", "serve the phone page"]);
      assert.equal(stateOf(posted.at(-1))?.phoneCreation, true);
    });

    it("turns off by forgetting every paired phone, then stopping the phone page", async () => {
      const { handle, posted, calls } = setUp({ apps: [lunch], phones });
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      await handle({ type: "phone-creation", on: false });

      assert.deepEqual(calls.slice(2), ["forget phone a1b2c3d4", "forget phone e5f6a7b8", "stop the phone page"]);
      assert.deepEqual([stateOf(posted.at(-1))?.phoneCreation, stateOf(posted.at(-1))?.phones], [false, []]);
    });

    it("forgets every phone even when the page won't close", async () => {
      const { handle, calls } = setUp({ apps: [lunch], phones, pageStopFails: "The phone page's port won't close" });
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      await handle({ type: "phone-creation", on: false });

      assert.deepEqual(calls.slice(2), ["forget phone a1b2c3d4", "forget phone e5f6a7b8", "stop the phone page"]);
    });

    it("turns off with phone access, which the page needs", async () => {
      const { handle, posted, calls } = setUp({ apps: [lunch] });
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      await handle({ type: "phone", on: false });

      assert.deepEqual(calls.slice(2), ["stop the phone page", "turn off phone"]);
      assert.equal(stateOf(posted.at(-1))?.phoneCreation, false);
    });

    it("shows a link to pair a phone: the page on the phone's address, with a one-time code the browser never sends", async () => {
      const { handle, posted } = setUp({ apps: [lunch] });
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      await handle({ type: "pair-phone" });

      assert.deepEqual(posted.at(-1), { type: "pairing", url: "https://mayfly.tail1a2b.ts.net:38099/#pair=pairing-code", expires: 1234 });
    });

    it("shows a link to pair an owner's device on a Pond: the owner's page, with a one-time code", async () => {
      const { handle, posted } = setUp({ apps: [lunch], place: "pond" });
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      await handle({ type: "pair-phone", owner: true });

      assert.deepEqual(posted.at(-1), { type: "pairing", url: "https://mayfly.tail1a2b.ts.net:38099/#pair=pairing-code", expires: 1234 });
    });

    it("pairs no owner's device on a computer, where the owner has Mayfly's tab", async () => {
      const { handle, posted, calls } = setUp({ apps: [lunch] });
      await handle({ type: "phone", on: true });
      await handle({ type: "phone-creation", on: true });

      await handle({ type: "pair-phone", owner: true });

      assert.deepEqual(posted.at(-1), { type: "error", text: "Pair an owner's device on a Pond" });
      assert.ok(!calls.includes("offer an owner's pairing"));
    });

    it("pairs no phone while it's off", async () => {
      const { handle, posted } = setUp({ apps: [lunch] });
      await handle({ type: "phone", on: true });

      await handle({ type: "pair-phone" });

      assert.deepEqual(posted.at(-1), { type: "error", text: "Turn on Make apps from my phone first" });
    });

    it("lists the paired phones, and forgets one", async () => {
      const { handle, posted, calls } = setUp({ apps: [lunch], phones });
      await handle({ type: "ready" });
      const listed = stateOf(posted.at(-1))?.phones;

      await handle({ type: "forget-phone", id: "a1b2c3d4" });

      assert.deepEqual(listed, phones);
      assert.deepEqual(calls, ["forget phone a1b2c3d4"]);
      assert.deepEqual(stateOf(posted.at(-1))?.phones, [phones[1]]);
    });
  });

  it("turns phone access on, saying where the phone opens the apps, and off again", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "phone", on: true });
    const on = stateOf(posted.at(-1))?.phoneHost;
    await handle({ type: "phone", on: false });

    assert.deepEqual(calls, ["turn on phone", "turn off phone"]);
    assert.equal(on, "mayfly.tail1a2b.ts.net");
    assert.ok(posted.some((message) => message.type === "notice" && message.text.includes("mayfly.tail1a2b.ts.net")));
    assert.equal(stateOf(posted.at(-1))?.phoneHost, null);
  });

  it("says why phone access can't be turned on yet", async () => {
    const { handle, posted } = setUp({ apps: [lunch], phoneFails: "Sign in to Tailscale and try again" });

    await handle({ type: "phone", on: true });

    assert.ok(posted.some((message) => message.type === "error" && message.text === "Sign in to Tailscale and try again"));
    assert.equal(stateOf(posted.at(-1))?.phoneHost, null);
  });

  it("starts each stopped app in turn, as work it shows, leaving the conversations alone", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch], stopped: ["lunch-split", "notes"] });

    await handle({ type: "start-stopped" });

    assert.deepEqual(calls, ["run again lunch-split", "run again notes"]);
    assert.deepEqual(posted.flatMap((m) => stateOf(m)?.working?.app ?? []), ["lunch-split", "notes"]);
  });

  it("starts each running app again once Mayfly updates, as work it shows, so each runs the way the new version runs apps", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch], running: ["lunch", "notes"] });

    await handle({ type: "updated" });

    assert.deepEqual(calls, ["run again lunch", "run again notes"]);
    assert.deepEqual(posted.flatMap((m) => stateOf(m)?.working?.app ?? []), ["lunch", "notes"]);
  });

  it("shows an app it couldn't start as no longer being worked on", async () => {
    const { handle, posted } = setUp({ apps: [lunch], running: ["lunch"], startFails: "Podman is not running." });

    await handle({ type: "updated" });

    assert.equal(posted.at(-2)?.type, "error");
    assert.equal(stateOf(posted.at(-1))?.working, null);
  });

  it("says once what Tailscale couldn't do for the phone, and shows it while it lasts", async () => {
    const { handle, posted } = setUp({ apps: [lunch], running: ["lunch", "notes"], phoneTrouble: "Tailscale could not serve port 38100" });

    await handle({ type: "updated" });

    assert.equal(posted.filter((m) => m.type === "error" && m.text === "Tailscale could not serve port 38100").length, 1);
    assert.equal(stateOf(posted.at(-1))?.phoneTrouble, "Tailscale could not serve port 38100");
  });

  it("opens a new app only once an attempt at it passed", async () => {
    const { handle, opened, posted } = setUp({ apps: [], created: { ...lunch, head: null } });

    await handle({ type: "send", app: null, request: "split lunch bills" });

    assert.deepEqual(opened, []);
    assert.ok(posted.some((m) => m.type === "created"));
  });

  it("changes an app in its own conversation, without opening another browser tab", async () => {
    const { handle, opened, calls } = setUp({ apps: [lunch] });

    await handle({ type: "send", app: "lunch-split", request: "add a monthly total" });

    assert.deepEqual(calls, ["change lunch-split add a monthly total"]);
    assert.deepEqual(opened, []);
  });

  it("takes one request at a time", async () => {
    const { handle, posted, calls, finish } = setUp({ apps: [lunch], waitForCreate: true });

    const first = handle({ type: "send", app: null, request: "split lunch bills" });
    await handle({ type: "send", app: "lunch-split", request: "add a monthly total" });
    await handle({ type: "remove", name: "lunch-split" });
    finish();
    await first;

    assert.deepEqual(calls, ["create split lunch bills with openai"]);
    assert.equal(posted.filter((m) => m.type === "error").length, 2);
  });

  it("reports a failure in plain words and leaves the page usable", async () => {
    const { handle, posted } = setUp({ apps: [], createFails: "The app still failed after 3 attempts." });

    await handle({ type: "send", app: null, request: "split lunch bills" });

    assert.ok(posted.some((m) => m.type === "error" && m.text.includes("3 attempts")));
    assert.equal(stateOf(posted.at(-1))?.working, null);
  });

  it("takes the page to a new app whose work was kept though it didn't start, where its conversation says why", async () => {
    const { handle, posted } = setUp({ apps: [], createFails: new RecordedFailure("Stop the program using port 5556 and try again", "lunch-split") });

    await handle({ type: "send", app: null, request: "split lunch bills" });

    assert.ok(posted.some((m) => m.type === "created" && m.name === "lunch-split"));
    assert.ok(posted.some((m) => m.type === "error" && m.recorded === true));
  });

  it("tells the page when a failure is already in the app's conversation, so it is not said twice", async () => {
    const kept = setUp({ apps: [lunch], changeFails: new RecordedFailure("The model's service is down.", "lunch-split") });
    const lost = setUp({ apps: [lunch], changeFails: new Error("Podman is not running.") });

    await kept.handle({ type: "send", app: "lunch-split", request: "add totals" });
    await lost.handle({ type: "send", app: "lunch-split", request: "add totals" });

    assert.deepEqual(kept.posted.find((m) => m.type === "error"), { type: "error", text: "The model's service is down.", recorded: true });
    assert.deepEqual(lost.posted.find((m) => m.type === "error"), { type: "error", text: "Podman is not running." });
  });

  it("says whether the page had the focus when work ended, as the person may be in another window", async () => {
    const { handle, notes } = setUp({ apps: [lunch] });

    await handle({ type: "focus", on: false });
    await handle({ type: "send", app: "lunch-split", request: "add totals" });

    assert.equal(notes.at(-1)?.seen, false);
  });

  it("tells the person when work ends, and when it fails", async () => {
    const done = setUp({ apps: [lunch] });
    const failing = setUp({ apps: [], createFails: "The model's service is down." });

    await done.handle({ type: "send", app: "lunch-split", request: "add totals" });
    await failing.handle({ type: "send", app: null, request: "split lunch bills" });

    assert.deepEqual(done.notes, [{ text: "Changed lunch-split", failed: false, seen: true }]);
    assert.deepEqual(failing.notes, [{ text: "Could not finish “split lunch bills”: The model's service is down.", failed: true, seen: true }]);
  });

  it("stops the model's work when asked, and doesn't tell the person who stopped it", async () => {
    const { handle, calls, notes, posted } = setUp({ apps: [lunch], changeFails: new RecordedFailure("Stopped", "lunch-split", { cause: new Stopped() }) });

    await handle({ type: "stop" });
    await handle({ type: "send", app: "lunch-split", request: "add totals" });

    assert.deepEqual(calls, ["stop", "change lunch-split add totals"]);
    assert.deepEqual(notes, []);
    assert.deepEqual(posted.find((m) => m.type === "error"), { type: "error", text: "Stopped", recorded: true });
  });

  it("refuses an empty request", async () => {
    const { handle, posted, calls } = setUp({ apps: [] });

    await handle({ type: "send", app: null, request: "   " });

    assert.equal(calls.length, 0);
    assert.equal(posted[0]?.type, "error");
  });

  it("opens an app by name, at the URL the engine knows rather than one from the page", async () => {
    const { handle, opened } = setUp({ apps: [lunch] });

    await handle({ type: "open", name: "lunch-split" });
    await handle({ type: "open", name: "not-an-app" });

    assert.deepEqual(opened, [lunch.url]);
  });

  it("sends the files attached to a request, and refuses ones Mayfly does not take", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });
    const csv = { name: "bills.csv", type: "text/csv", data: Buffer.from("who,amount").toString("base64") };

    await handle({ type: "send", app: "lunch-split", request: "use these bills", files: [csv] });
    await handle({ type: "send", app: "lunch-split", request: "read this", files: [{ name: "report.pdf", type: "application/pdf", data: "JVBERi0=" }] });

    assert.deepEqual(calls, ["change lunch-split use these bills with bills.csv (10 bytes)"]);
    const refusal = posted.at(-1);
    assert.ok(refusal?.type === "error" && /not `report\.pdf`/.test(refusal.text));
  });

  it("sends the page a file from an app's conversation, for it to show", async () => {
    const { handle, posted } = setUp({ apps: [lunch] });

    await handle({ type: "attachment", app: "lunch-split", id: "f1" });

    assert.deepEqual(posted.at(-1), { type: "attachment", app: "lunch-split", id: "f1", name: "mockup.png", mediaType: "image/png", data: "AQID" });
  });

  it("opens a link from a reply in the browser, but only to a web page", async () => {
    const { handle, opened, posted } = setUp({ apps: [] });

    await handle({ type: "open-link", url: "https://hono.dev/docs" });
    await handle({ type: "open-link", url: "file:///etc/passwd" });
    await handle({ type: "open-link", url: "javascript:alert(1)" });

    assert.deepEqual(opened, ["https://hono.dev/docs"]);
    assert.equal(posted.filter((m) => m.type === "error").length, 2);
  });

  it("removes an app, showing it is being removed until it is gone", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });

    await handle({ type: "remove", name: "lunch-split" });

    assert.deepEqual(calls, ["remove lunch-split"]);
    assert.partialDeepStrictEqual(stateOf(posted[0])?.working, { app: "lunch-split", kind: "remove" });
    assert.equal(stateOf(posted.at(-1))?.working, null);
  });

  it("copies the owner's email and password to the clipboard, without sending the password to the page", async () => {
    const { handle, posted, copied } = setUp({ apps: [] });

    await handle({ type: "copy", what: "email" });
    await handle({ type: "copy", what: "password" });
    await handle({ type: "copy", what: "username" });

    assert.deepEqual(copied, [owner.email, owner.password]);
    assert.ok(!JSON.stringify(posted).includes(owner.password));
  });

  it("sends the page the owner's password only when the person asks to see it", async () => {
    const { handle, posted } = setUp({ apps: [] });

    await handle({ type: "ready" });
    const before = JSON.stringify(posted);
    await handle({ type: "show-password" });

    assert.ok(!before.includes(owner.password));
    assert.deepEqual(posted.at(-1), { type: "password", password: owner.password });
  });

  it("keeps an API key in secret storage for the endpoint it was given for, and never sends it to the page", async () => {
    const { handle, posted, savedKeys } = setUp({ apps: [], keyFor: [] });

    await handle({ type: "save-model", model: openai, apiKey: "  sk-proj-abc  " });
    await handle({ type: "save-model", model: local, apiKey: "" });

    assert.deepEqual(savedKeys, [[OPENAI_ENDPOINT, "sk-proj-abc"]]);
    assert.ok(!JSON.stringify(posted).includes("sk-proj-abc"));
    assert.equal(posted.filter((message) => message.type === "form-saved").length, 2);
    assert.deepEqual(
      stateOf(posted.at(-1))?.models.map((model) => [model.label, model.hasApiKey]),
      [
        ["OpenAI · gpt-6.2-sol", true],
        ["localhost:11434 · qwen3", false],
      ],
    );
  });

  it("adds a model, makes it the default, and will not remove the default", async () => {
    const { handle, posted, models } = setUp({ apps: [] });

    await handle({ type: "save-model", model: local, apiKey: "" });
    const added = models().models[1]?.id ?? "";
    await handle({ type: "default-model", id: added });
    await handle({ type: "remove-model", id: added });
    await handle({ type: "remove-model", id: "openai" });

    assert.deepEqual(
      models().models.map((model) => model.id),
      [added],
    );
    assert.equal(models().default, added);
    assert.ok(posted.some((m) => m.type === "error" && m.text.includes("another model the default")));
  });

  it("writes a new app with the model picked for it, and switches an app to another model", async () => {
    const { handle, calls } = setUp({ apps: [lunch] });

    await handle({ type: "send", app: null, request: "keep notes", model: "openai" });
    await handle({ type: "use-model", app: "lunch-split", model: "openai" });
    await handle({ type: "use-model", app: "lunch-split", model: "gone" });

    assert.deepEqual(calls, ["create keep notes with openai", "use lunch-split openai"]);
  });

  it("refuses an OpenAI-compatible provider without a web URL, or a model without a name", async () => {
    const { handle, posted, models } = setUp({ apps: [] });

    await handle({ type: "save-model", model: { ...local, baseUrl: "file:///etc" }, apiKey: "" });
    await handle({ type: "save-model", model: { ...openai, model: " " }, apiKey: "" });

    assert.equal(models().models.length, 1);
    // No form-saved, so the form stays open with what was typed.
    assert.deepEqual(
      posted.map((m) => m.type),
      ["error", "error"],
    );
  });

  it("adds someone and offers to email them, without sending their password to the page", async () => {
    const { handle, posted, opened } = setUp({ apps: [lunch] });

    await handle({ type: "add-person", email: "ana@example.com" });

    assert.deepEqual(stateOf(posted.at(-2))?.people, ["ana@example.com"]);
    assert.deepEqual(posted.at(-1), { type: "offer-email", about: "welcome", email: "ana@example.com" });
    assert.deepEqual(opened, []);
    assert.ok(!JSON.stringify(posted).includes("ana-six-word-pass"));
  });

  it("drafts the welcome email in the mail app when the owner says so, with the password", async () => {
    const { handle, opened } = setUp({ apps: [lunch] });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "email", about: "welcome", email: "ana@example.com" });

    assert.match(opened[0] ?? "", /^mailto:ana@example\.com\?/);
    assert.match(decodeURIComponent(opened[0] ?? ""), /Password: ana-six-word-pass/);
  });

  it("shows someone's password only when asked", async () => {
    const { handle, posted } = setUp({ apps: [lunch] });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "show-password", email: "ana@example.com" });

    assert.deepEqual(posted.at(-1), { type: "password", email: "ana@example.com", password: "ana-six-word-pass" });
  });

  it("shares an app, offers to email them, and drafts its address on the private network when the owner says so", async () => {
    const { handle, posted, opened, calls } = setUp({ apps: [lunch] });
    await handle({ type: "phone", on: true });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "share", app: "lunch-split", email: "ana@example.com", shared: true });
    await handle({ type: "email", about: "shared", email: "ana@example.com", app: "lunch-split" });

    assert.ok(calls.includes("share lunch-split ana@example.com true"));
    assert.ok(posted.some((message) => message.type === "offer-email" && message.about === "shared"));
    assert.match(decodeURIComponent(opened.at(-1) ?? ""), /You can now open lunch-split, an app I made with Mayfly:\s+https:\/\/mayfly\.tail1a2b\.ts\.net:38100\//);
  });

  it("emails a shared app only to someone it's shared with", async () => {
    const { handle, posted, opened } = setUp({ apps: [lunch] });
    await handle({ type: "phone", on: true });

    await handle({ type: "email", about: "shared", email: "anyone@example.com", app: "lunch-split" });

    assert.deepEqual(opened, []);
    assert.ok(posted.some((message) => message.type === "error" && message.text === "`lunch-split` isn't shared with `anyone@example.com`"));
  });

  it("sets up the account Mayfly sends email from once it signs in to the server with it, and never shows the password again", async () => {
    const { handle, posted, mail } = setUp({ apps: [lunch] });

    await handle({ type: "save-mail", account: { host: " SMTP.example.com ", port: 465, username: " me@example.com ", from: "" }, password: "app password" });

    const account = { host: "smtp.example.com", port: 465, username: "me@example.com", password: "app password", from: "me@example.com" };
    assert.deepEqual(mail.verified, [account]);
    assert.deepEqual(mail.account(), account);
    assert.deepEqual(posted.at(-2), { type: "notice", text: "Mayfly sends email from `me@example.com` now" });
    assert.deepEqual(stateOf(posted.at(-1))?.mail, { host: "smtp.example.com", port: 465, username: "me@example.com", from: "me@example.com" });
    assert.ok(!JSON.stringify(posted).includes("app password"));
  });

  it("keeps an account only once the server lets Mayfly sign in, and says why it didn't", async () => {
    const { handle, posted, mail } = setUp({ apps: [lunch], signInFails: "Invalid login: 535 5.7.8 Authentication credentials invalid" });

    await handle({ type: "save-mail", account: { host: "smtp.example.com", port: 587, username: "me", from: "me@example.com" }, password: "wrong" });

    assert.equal(mail.account(), undefined);
    assert.deepEqual(posted.at(-1), { type: "error", text: "Mayfly couldn't sign in to `smtp.example.com`: Invalid login: 535 5.7.8 Authentication credentials invalid" });
  });

  it("refuses an account it can't use before trying the server", async () => {
    const { handle, posted, mail } = setUp({ apps: [lunch] });
    const fine = { host: "smtp.example.com", port: 465, username: "me@example.com", from: "" };

    await handle({ type: "save-mail", account: { ...fine, host: "smtp://smtp.example.com" }, password: "p" });
    await handle({ type: "save-mail", account: { ...fine, port: 0 }, password: "p" });
    await handle({ type: "save-mail", account: { ...fine, username: " " }, password: "p" });
    await handle({ type: "save-mail", account: { ...fine, from: "me" }, password: "p" });
    await handle({ type: "save-mail", account: fine, password: "" });

    assert.deepEqual(mail.verified, []);
    assert.deepEqual(
      posted.map((m) => m.type),
      ["error", "error", "error", "error", "error"],
    );
  });

  it("keeps the saved password for the same server and username, and never sends it to another", async () => {
    const { handle, posted, mail } = setUp({ apps: [lunch] });
    const account = { host: "smtp.example.com", port: 465, username: "me@example.com", from: "" };
    await handle({ type: "save-mail", account, password: "app password" });

    await handle({ type: "save-mail", account: { ...account, from: "me+apps@example.com" }, password: "" });
    await handle({ type: "save-mail", account: { ...account, host: "smtp.elsewhere.test" }, password: "" });

    assert.deepEqual(mail.account(), { ...account, password: "app password", from: "me+apps@example.com" });
    assert.deepEqual(mail.verified.map((tried) => tried.host), ["smtp.example.com", "smtp.example.com"]);
    assert.equal(posted.at(-1)?.type, "error");
  });

  it("sends the email itself from the owner's account, as HTML with a plain-text copy, once one is set up", async () => {
    const { handle, posted, opened, mail } = setUp({ apps: [lunch] });
    await handle({ type: "save-mail", account: { host: "smtp.example.com", port: 465, username: "me@example.com", from: "" }, password: "app password" });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "email", about: "welcome", email: "ana@example.com" });

    assert.deepEqual(opened, []);
    const [message] = mail.sent;
    assert.partialDeepStrictEqual(message, { from: "me@example.com", to: "ana@example.com", subject: "Your sign-in for my Mayfly apps" });
    assert.match(message?.text ?? "", /Password: ana-six-word-pass/);
    assert.match(message?.html ?? "", />ana-six-word-pass</);
    assert.deepEqual(posted.at(-1), { type: "notice", text: "Sent to `ana@example.com`" });
  });

  it("says why an email didn't go", async () => {
    const { handle, posted, opened } = setUp({ apps: [lunch], sendFails: "Connection timeout" });
    await handle({ type: "save-mail", account: { host: "smtp.example.com", port: 465, username: "me@example.com", from: "" }, password: "app password" });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "email", about: "welcome", email: "ana@example.com" });

    assert.deepEqual(opened, []);
    assert.deepEqual(posted.at(-2), { type: "error", text: "Couldn't send the email to `ana@example.com`: Connection timeout" });
  });

  it("forgets the account, and drafts emails in the mail app again", async () => {
    const { handle, posted, opened, mail } = setUp({ apps: [lunch] });
    await handle({ type: "save-mail", account: { host: "smtp.example.com", port: 465, username: "me@example.com", from: "" }, password: "app password" });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "remove-mail" });
    await handle({ type: "email", about: "welcome", email: "ana@example.com" });

    assert.equal(mail.account(), undefined);
    assert.equal(stateOf(posted.findLast((m) => m.type === "state"))?.mail, null);
    assert.match(opened[0] ?? "", /^mailto:ana@example\.com\?/);
  });

  it("won't share an app while phone access is off, since no one else could reach it", async () => {
    const { handle, posted, calls } = setUp({ apps: [lunch] });
    await handle({ type: "add-person", email: "ana@example.com" });

    await handle({ type: "share", app: "lunch-split", email: "ana@example.com", shared: true });

    assert.ok(!calls.some((call) => call.startsWith("share")));
    const error = posted.find((message) => message.type === "error");
    assert.match(error?.type === "error" ? error.text : "", /Turn on phone access/);
  });

  it("ignores messages it does not understand", async () => {
    const { handle, posted } = setUp({ apps: [] });

    await handle({ type: "format-disk" });
    await handle({ type: "save-model", model: { id: "", provider: "elsewhere", baseUrl: "", model: "m" }, apiKey: "" });
    await handle("hello");
    await handle(null);

    assert.equal(posted.length, 0);
  });
});

function stateOf(message: ToUi | undefined) {
  return message?.type === "state" ? message : undefined;
}

describe("what the owner asks of their Pond", () => {
  it("restores from the storage given, shows the apps that came back, and clears the form", async () => {
    const { handle, posted, pondAsked } = setUp({ apps: [lunch], place: "pond" });
    const settings = { endpoint: "https://s3.example.com", bucket: "my-pond", accessKey: "a", secretKey: "b", password: "a long backup password" };

    await handle({ type: "pond-backup-restore", settings });

    assert.deepEqual(pondAsked, ["restore from my-pond"]);
    assert.ok(posted.some((message) => message.type === "state"));
    assert.ok(posted.some((message) => message.type === "form-saved" && message.form === "backup"));
  });

  it("tells the page how the Pond is doing, and nothing on a computer", async () => {
    const onPond = setUp({ apps: [lunch], place: "pond" });
    const onComputer = setUp({ apps: [lunch] });

    await onPond.handle({ type: "pond" });
    await onComputer.handle({ type: "pond" });

    assert.deepEqual(onPond.posted.at(-1), { type: "pond", pond: { checks: [{ name: "Mayfly", light: "ok", text: "answering" }], shell: { keys: [], running: false, command: null }, host: "pond.tail1a2b.ts.net", timezone: "UTC", stale: false }, backup: { configured: false, endpoint: null, bucket: null, running: false, last: null }, alerts: { key: "BKey", on: [] } });
    assert.deepEqual(onComputer.posted.at(-1), { type: "pond", pond: null, backup: null, alerts: null });
  });

  it("turns the shell on with the keys given and off again, and says so", async () => {
    const { handle, posted, pondAsked } = setUp({ apps: [lunch], place: "pond" });

    await handle({ type: "pond-shell", keys: "ssh-ed25519 AAAA me" });
    await handle({ type: "pond-shell-off" });

    assert.deepEqual(pondAsked, ["shell on ssh-ed25519 AAAA me", "shell off"]);
    assert.deepEqual(posted.filter((message) => message.type === "notice"), [{ type: "notice", text: "Shell on" }, { type: "notice", text: "Shell off" }]);
    assert.equal(posted.filter((message) => message.type === "form-saved" && message.form === "shell").length, 2);
  });

  it("updates now, restarts and shuts down, each with a word of its own", async () => {
    const { handle, posted, pondAsked } = setUp({ apps: [lunch], place: "pond" });

    await handle({ type: "pond-update" });
    await handle({ type: "pond-power", action: "restart" });
    await handle({ type: "pond-power", action: "shutdown" });

    assert.deepEqual(pondAsked, ["update", "restart", "shutdown"]);
    assert.deepEqual(posted.filter((message) => message.type === "notice").map((message) => (message as { text: string }).text), ["Updating now", "Restarting", "Shutting down"]);
  });

  it("says what the Pond says stood in the way, and tells the page nothing was done", async () => {
    const { handle, posted } = setUp({ apps: [lunch], place: "pond", pondProblem: "That is not a public key" });

    await handle({ type: "pond-shell", keys: "hello" });

    assert.deepEqual(posted.at(-1), { type: "error", text: "That is not a public key" });
    assert.ok(!posted.some((message) => message.type === "form-saved" || message.type === "notice"));
  });

  it("sets the backups up with what the owner typed and says when they are backed up, backs up now, and stops", async () => {
    const { handle, posted, pondAsked } = setUp({ apps: [lunch], place: "pond" });
    const settings = { endpoint: "https://s3.example.com", bucket: "my-pond", accessKey: "AKIA", secretKey: "secret", password: "a long backup password" };

    await handle({ type: "pond-backup", settings });
    await handle({ type: "pond-backup-now" });
    await handle({ type: "pond-backup-off" });

    assert.deepEqual(pondAsked, ["backup to my-pond", "backup now", "backups off"]);
    assert.deepEqual(posted.filter((message) => message.type === "notice").map((message) => (message as { text: string }).text), ["Backed up", "Backed up", "Backups off"]);
    assert.equal(posted.filter((message) => message.type === "form-saved" && message.form === "backup").length, 2);
    assert.ok(!JSON.stringify(posted).includes("secret") && !JSON.stringify(posted).includes("a long backup password"));
  });

  it("turns alerts on for the browser that subscribed, and off again, and says so", async () => {
    const { handle, posted, pondAsked } = setUp({ apps: [lunch], place: "pond" });
    const subscription = { endpoint: "https://web.push.apple.com/abc", p256dh: "BPoint", auth: "secret" };

    await handle({ type: "pond-alerts-on", subscription });
    await handle({ type: "pond-alerts-off", endpoint: subscription.endpoint });
    await handle({ type: "pond-alerts-on", subscription: { endpoint: subscription.endpoint, p256dh: 7 } });
    await handle({ type: "pond-alerts-off" });

    assert.deepEqual(pondAsked, ["alerts to https://web.push.apple.com/abc", "alerts off for https://web.push.apple.com/abc"]);
    assert.deepEqual(posted.filter((message) => message.type === "notice").map((message) => (message as { text: string }).text), ["Alerts on", "Alerts off"]);
  });

  it("says what stood in the way of a backup, and keeps the form open", async () => {
    const { handle, posted } = setUp({ apps: [lunch], place: "pond", pondProblem: "The backup did not finish" });

    await handle({ type: "pond-backup", settings: { endpoint: "https://s3.example.com", bucket: "my-pond", accessKey: "a", secretKey: "b", password: "a long backup password" } });

    assert.deepEqual(posted.at(-1), { type: "error", text: "The backup did not finish" });
    assert.ok(!posted.some((message) => message.type === "form-saved"));
  });

  it("is only for a Pond", async () => {
    const { handle, posted, pondAsked } = setUp({ apps: [lunch] });

    for (const message of [{ type: "pond-shell", keys: "k" }, { type: "pond-shell-off" }, { type: "pond-update" }, { type: "pond-power", action: "restart" }, { type: "pond-backup-now" }, { type: "pond-backup-off" }] as const) await handle(message);

    assert.deepEqual(pondAsked, []);
    assert.equal(posted.filter((message) => message.type === "error" && message.text === "Only a Pond has that").length, 6);
  });

  it("takes only requests of the right shape, and not a power that isn't one", async () => {
    const { handle, pondAsked } = setUp({ apps: [lunch], place: "pond" });

    for (const message of [{ type: "pond-shell", keys: 7 }, { type: "pond-shell", keys: "k".repeat(8001) }, { type: "pond-shell" }, { type: "pond-power", action: "reboot" }, { type: "pond-power" }, { type: "pond-backup" }, { type: "pond-backup", settings: { endpoint: "https://s3.example.com", bucket: 7, accessKey: "a", secretKey: "b", password: "c" } }, { type: "pond-backup", settings: { endpoint: "x".repeat(2001), bucket: "b", accessKey: "a", secretKey: "b", password: "c" } }]) await handle(message);

    assert.deepEqual(pondAsked, []);
  });
});

describe("the recovery code", () => {
  it("shows a new one to the device that asked, and says one is set", async () => {
    const { handle, posted, shownCodes } = setUp({ apps: [lunch], place: "pond" });

    await handle({ type: "recovery-code" });

    assert.deepEqual(shownCodes, ["RECOV-ERYCO-DE000-00000-00000"]);
    assert.equal(stateOf(posted.at(-1))?.recovery, true);
    assert.ok(!JSON.stringify(posted).includes("RECOV-ERYCO"));
  });

  it("is made only where there is one, on a Pond", async () => {
    const { handle, posted, shownCodes } = setUp({ apps: [lunch] });

    await handle({ type: "recovery-code" });

    assert.deepEqual(shownCodes, []);
    assert.deepEqual(posted.at(-1), { type: "error", text: "Only a Pond has a recovery code" });
  });

  it("tells the page where Mayfly runs", async () => {
    const onPond = setUp({ apps: [lunch], place: "pond" });
    const onComputer = setUp({ apps: [lunch] });

    await onPond.handle({ type: "ready" });
    await onComputer.handle({ type: "ready" });

    assert.equal(stateOf(onPond.posted.at(-1))?.place, "pond");
    assert.equal(stateOf(onComputer.posted.at(-1))?.place, "computer");
  });
});

interface Options {
  apps: AppView[];
  created?: AppView;
  steps?: Step[];
  developer?: boolean;
  keyFor?: string[];
  createFails?: string | Error;
  /** What a change fails with, if it does. */
  changeFails?: Error;
  waitForCreate?: boolean;
  /** The apps Podman is not running. */
  stopped?: string[];
  running?: string[];
  phones?: PhoneView[];
  /** Why turning phone access on fails, if it does. */
  phoneFails?: string;
  /** Why the private network won't stop serving the phone page. */
  pageStopFails?: string;
  /** Why the mail server won't let Mayfly sign in, if it won't. */
  signInFails?: string;
  /** Why an email doesn't go, if it doesn't. */
  sendFails?: string;
  /** Why the next posts to the pages fail, one each, as when the state can't be read once. */
  postFails?: string[];
  /** What the private network fails to do for the phone, from the first piece of work on. */
  phoneTrouble?: string;
  /** Why asking Podman how the apps are doing fails, as when its machine stopped. */
  healthFails?: string;
  /** Why starting an app for Mayfly's own reasons fails. */
  startFails?: string;
  /** What a Pond's helper says stood in the way of whatever it is asked, if anything. */
  pondProblem?: string;
  /** Where Mayfly runs: the computer, unless a test says a Pond. */
  place?: "computer" | "pond";
}

function setUp({ apps, created: made = lunch, steps = [], developer: developing = false, keyFor = [OPENAI_ENDPOINT], createFails, changeFails, waitForCreate = false, stopped: stoppedApps = [], running: runningApps = [], phones: paired = [], phoneFails, pageStopFails, postFails = [], signInFails, sendFails, phoneTrouble, healthFails, startFails, pondProblem, place = "computer" }: Options) {
  let phoneHost: string | null = null;
  let trouble: string | null = null;
  let phoneCreation = false;
  let phones = [...paired];
  let account: MailAccount | undefined;
  const verified: MailAccount[] = [];
  const sent: Outgoing[] = [];
  const people = new Map<string, string>();
  const posted: ToUi[] = [];
  const notes: { text: string; failed: boolean; seen: boolean }[] = [];
  const opened: string[] = [];
  const copied: string[] = [];
  const calls: string[] = [];
  const savedKeys: [string, string][] = [];
  const keys = new Set(keyFor);
  let models: Models = { models: [openai], default: "openai" };
  let developer = developing;
  let autostart = false;
  let recovery = false;
  const shownCodes: string[] = [];
  const pondAsked: string[] = [];
  let providers: SignInProvider[] = [];
  let finish = (): void => {};
  const created = new Promise<void>((resolve) => (finish = resolve));
  const engine: Engine = {
    create: async (description, { model, watch = () => {} }: { model?: string | null; watch?: Watcher } = {}) => {
      calls.push(`create ${description} with ${model}`);
      steps.forEach((step) => watch(step));
      if (waitForCreate) await created;
      if (createFails !== undefined) throw typeof createFails === "string" ? new Error(createFails) : createFails;
      apps.push(made);
      return made;
    },
    written: async () => ({ routes: "export default 1;\n", thinking: "One route will do." }),
    attachment: async () => ({ name: "mockup.png", type: "image/png", data: new Uint8Array([1, 2, 3]) }),
    save: async (name, from, routes, message) => {
      calls.push(`save ${name} ${from} ${routes.trim()} ${message}`);
      const by = { kind: "person", name: "owner@mayfly.local" } as const;
      const mine = { id: "v2", parent: from, request: message, by, attempt: 1, summary: "", problem: null, spent: { input: 0, output: 0, thinking: 0 }, at: 1, lines: 1, thinkingWords: 0 };
      return { ...lunch, versions: [mine] };
    },
    deploy: async (name, version) => {
      calls.push(`deploy ${name} ${version}`);
      return lunch;
    },
    undoWithBackup: async (name, id) => {
      calls.push(`undo ${name} with ${id}`);
      return lunch;
    },
    restoreAll: async () => ({ down: [] }),
    restore: async (name, id) => {
      calls.push(`restore ${name} ${id}`);
      return apps.find((app) => app.name === name) ?? lunch;
    },
    exportData: async () => '{"visit:1":{"count":1}}',
    star: async (name, starred) => void calls.push(`star ${name} ${starred}`),
    useModel: async (name, model) => {
      calls.push(`use ${name} ${model}`);
      return lunch;
    },
    change: async (name, request, _watch, files = []) => {
      calls.push(`change ${name} ${request}${files.length === 0 ? "" : ` with ${files.map((file) => `${file.name} (${file.data.length} bytes)`).join(", ")}`}`);
      if (changeFails !== undefined) throw changeFails;
      return lunch;
    },
    rename: async (name, to) => {
      calls.push(`rename ${name} ${to}`);
      return { ...lunch, name: to };
    },
    fix: async (name) => {
      calls.push(`fix ${name}`);
      return lunch;
    },
    retry: async (name) => {
      calls.push(`retry ${name}`);
      return lunch;
    },
    undo: async (name) => {
      calls.push(`undo ${name}`);
      return lunch;
    },
    start: async (name) => {
      calls.push(`start ${name}`);
      return lunch;
    },
    runAgain: async (name) => {
      calls.push(`run again ${name}`);
      trouble = phoneTrouble ?? null;
      if (startFails !== undefined) throw new Error(startFails);
      return lunch;
    },
    ask: async (name, question, watch = () => {}) => {
      calls.push(`ask ${name} ${question}`);
      steps.forEach((step) => watch(step));
      await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
      return lunch;
    },
    list: async () => [...apps],
    remove: async (name) => void calls.push(`remove ${name}`),
    owner: async () => owner,
    changeEmail: async (email) => (calls.push(`email ${email}`), { ...owner, email }),
    newPassword: async (chosen) => {
      if (chosen !== undefined) calls.push(`password ${chosen}`);
      return { ...owner, password: chosen ?? "brand-new-pass" };
    },
    spent: async () => ({ input: 500, output: 80, thinking: 0 }),
    ledger: async () => [call],
    logs: async (pod, container) => [`2026-11-26T15:04:05Z ${pod} ${container}`],
    health: async () => {
      if (healthFails !== undefined) throw new Error(healthFails);
      return [{ name: "lunch-split", kind: "app", pod: "mayfly-lunch-split", containers: [] }];
    },
    stopped: async () => stoppedApps,
    running: async () => runningApps,
    phoneAccess: async () => phoneHost,
    turnOnPhone: async () => {
      calls.push("turn on phone");
      if (phoneFails !== undefined) throw new Error(phoneFails);
      return (phoneHost = "mayfly.tail1a2b.ts.net");
    },
    turnOffPhone: async () => {
      calls.push("turn off phone");
      phoneHost = null;
    },
    phoneTrouble: () => trouble,
    stop: () => void calls.push("stop"),
    clearLeftovers: async () => {},
    strayVolumes: async () => [],
    openDoor: async () => {},
    closeDoor: async () => {},
    offerHomeScreen: async () => "home-code",
    offerPairing: async (owner) => {
      if (owner === true) calls.push("offer an owner's pairing");
      return { code: "pairing-code", expires: 1234 };
    },
    pair: async () => "phone-token",
    pairedPhone: async () => null,
    phones: async () => phones,
    forgetPhone: async (id) => {
      calls.push(`forget phone ${id}`);
      phones = phones.filter((phone) => phone.id !== id);
    },
    newRecoveryCode: async () => {
      recovery = true;
      return "RECOV-ERYCO-DE000-00000-00000";
    },
    recoveryCodeSet: async () => recovery,
    recoveryWorks: async () => false,
    recover: async () => "owner-token",
    people: async () => [...people.keys()],
    person: async (email) => ({ email, password: people.get(email) ?? "", group: "person-1" }),
    addPerson: async (email) => {
      people.set(email, `${email.split("@")[0]}-six-word-pass`);
      return { email, password: people.get(email) ?? "", group: "person-1" };
    },
    newPersonPassword: async (email, chosen) => {
      if (chosen !== undefined) calls.push(`password ${email} ${chosen}`);
      return { email, password: chosen ?? "brand-new-six-words", group: "person-2" };
    },
    removePerson: async (email) => void people.delete(email),
    share: async (name, email, shared) => {
      calls.push(`share ${name} ${email} ${shared}`);
      apps = apps.map((app) => (app.name === name ? { ...app, people: shared ? [...app.people, email] : app.people.filter((other) => other !== email) } : app));
      return { ...lunch, people: shared ? [email] : [] };
    },
    signIn: async () => ({ providers: providers.map(({ clientSecret: _secret, ...view }) => view), callback: "https://mayfly.tail1a2b.ts.net:25556/dex/callback" }),
    addProvider: async (provider) => {
      calls.push(`add provider ${provider.name}`);
      const added = { ...provider, id: provider.name.toLowerCase() };
      providers.push(added);
      return { id: added.id, name: added.name, issuer: added.issuer, clientId: added.clientId };
    },
    removeProvider: async (id) => {
      calls.push(`remove provider ${id}`);
      providers = providers.filter((provider) => provider.id !== id);
    },
  };
  /** The files the person saved, unless they cancel the dialog. */
  const saved = { files: [] as [string, string][], cancel: false };
  const postFailures = [...postFails];
  const handle = createController({
    engine,
    post: async (message) => {
      posted.push(message);
      if (postFailures.shift() !== undefined) throw new Error("state file busy");
    },
    notify: (note) => void notes.push(note),
    openExternal: async (url) => void opened.push(url),
    copy: async (text) => void copied.push(text),
    saveFile: async (name, contents) => {
      if (saved.cancel) return undefined;
      saved.files.push([name, contents]);
      return name;
    },
    doctor: async (tell) => {
      const examination: Examination = { ready: [{ name: "Podman", status: "pass", detail: "Podman 5.8.9 is running" }], models: [{ id: "openai", status: "pass", detail: "Ready" }] };
      tell(examination);
      return examination;
    },
    settings: {
      models: () => models,
      saveModels: async (next) => void (models = next),
      developer: () => developer,
      saveDeveloper: async (on) => void (developer = on),
      autostart: () => autostart,
      saveAutostart: async (on) => void (autostart = on),
      phoneCreation: () => phoneCreation,
      savePhoneCreation: async (on) => void (phoneCreation = on),
    },
    place,
    ...(place === "pond" ? { showRecoveryCode: async (code: string) => void shownCodes.push(code) } : {}),
    ...(place === "pond"
      ? {
          pond: {
            alerts: {
              view: async () => ({ key: "BKey", on: [] }),
              on: async (subscription: { endpoint: string }) => (pondAsked.push(`alerts to ${subscription.endpoint}`), pondProblem),
              off: async (endpoint: string) => (pondAsked.push(`alerts off for ${endpoint}`), pondProblem),
            },
            status: async () => ({ checks: [{ name: "Mayfly", light: "ok" as const, text: "answering" }], shell: { keys: [], running: false, command: null }, host: "pond.tail1a2b.ts.net", timezone: "UTC", stale: false }),
            shell: async (keys: string | null) => (pondAsked.push(keys === null ? "shell off" : `shell on ${keys}`), pondProblem),
            update: async () => (pondAsked.push("update"), pondProblem),
            power: async (action: "restart" | "shutdown") => (pondAsked.push(action), pondProblem),
            backup: {
              status: async () => ({ configured: false, endpoint: null, bucket: null, running: false, last: null }),
              save: async (settings: { bucket: string }) => (pondAsked.push(`backup to ${settings.bucket}`), pondProblem),
              now: async () => (pondAsked.push("backup now"), pondProblem),
              remove: async () => (pondAsked.push("backups off"), pondProblem),
              restore: async (settings: { bucket: string }) => (pondAsked.push(`restore from ${settings.bucket}`), pondProblem),
            },
          },
        }
      : {}),
    phonePage: {
      start: async () => void calls.push("serve the phone page"),
      stop: async () => {
        calls.push("stop the phone page");
        if (pageStopFails !== undefined) throw new Error(pageStopFails);
      },
    },
    keys: {
      has: async (endpoint) => keys.has(endpoint),
      save: async (endpoint, key) => void (savedKeys.push([endpoint, key]), keys.add(endpoint)),
      delete: async (endpoint) => void keys.delete(endpoint),
    },
    hostedModels: async () => ["Qwen/Qwen3.5-9B"],
    local: {
      offer: async (repo) => ({ repo, files: [{ path: "model.gguf", size: 2e9, fits: true }] }),
      pin: async (repo, path) => ({ repo, path, revision: "a".repeat(40), size: 2e9, sha256: "b".repeat(64) }),
      download: async (file) => void calls.push(`download ${file.path}`),
      downloading: () => undefined,
      serve: async () => ({ baseUrl: "http://127.0.0.1:18090/v1", apiKey: "k" }),
      forget: async (file) => void calls.push(`forget ${file.path}`),
      watch: () => {},
    },
    mail: {
      account: async () => account,
      save: async (next) => void (account = next),
      remove: async () => void (account = undefined),
      verify: async (tried) => {
        verified.push(tried);
        if (signInFails !== undefined) throw new Error(signInFails);
      },
      send: async (_from, message) => {
        if (sendFails !== undefined) throw new Error(sendFails);
        sent.push(message);
      },
    },
  });
  const mail = { account: () => account, verified, sent };
  return { handle, posted, opened, copied, calls, savedKeys, models: () => models, finish, notes, mail, saved, shownCodes, pondAsked };
}
