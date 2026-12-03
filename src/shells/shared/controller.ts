import { RecordedFailure, Stopped, type AppView, type Engine, type ServiceHealth } from "../../engine/engine.ts";
import type { NewProvider } from "../../engine/providers.ts";
import type { Step, Watcher } from "../../engine/step.ts";
import { problemWithFiles, type FileData } from "../../engine/attachments.ts";
import { onPhone } from "../../core/phone.ts";
import type { Examination } from "./doctor.ts";
import { mailto, newPasswordMail, sharedMail, welcomeMail, type Mail } from "./invitations.ts";
import { mailAccountView, outgoing, readMailAccount, saveMailAccount, type MailAccountView, type MailPorts } from "./mail-account.ts";
import type { LocalModels } from "./local-models.ts";
import type { Activity, FromUi, MailAbout, Progress, ToUi, Upload, Work } from "./messages.ts";
import { makeDefault, modelViews, readModel, removeModel, saveModel } from "./model-settings.ts";
import { phonePageUrl } from "./phone-creation.ts";
import type { BackupInput, PondPorts } from "./pond-status.ts";
import { fileOf, type Models, type ModelSetting } from "./settings.ts";

const MAX_REQUEST = 2000;
// Up to eight public keys, the longest of which, a 4096-bit RSA key, is about 750 characters.
const MAX_KEYS_TEXT = 8000;
// Far more than any app Mayfly writes, and a bound on what the page can make the extension build.
const MAX_ROUTES = 200_000;
const MAX_MESSAGE = 200;
const BUSY = "Wait for the request in progress to finish";
// The model's draft changes many times a second. The page gets the latest at most this often.
const DRAFT_MS = 150;
// Enough to see the last few hours of work, and small enough to keep in memory.
const ACTIVITY = 200;
const DONE: Record<Exclude<Progress["kind"], "remove">, string> = { create: "Made", change: "Changed", ask: "Answered a question about", deploy: "Deployed a version of", save: "Saved a hand edit to", rename: "Renamed", start: "Started", restore: "Restored the data of" };

export interface ControllerPorts {
  readonly engine: Engine;
  readonly post: (message: ToUi) => Promise<unknown>;
  /** Tells the person that work ended, and whether it failed, for when they are looking elsewhere. Seen says whether the page had the focus. */
  readonly notify: (note: { readonly text: string; readonly failed: boolean; readonly seen: boolean }) => void;
  readonly openExternal: (url: string) => Promise<unknown>;
  readonly copy: (text: string) => Promise<unknown>;
  /** Asks the person where to save a file, and saves it there. Says the file's name, or undefined when they cancel. */
  readonly saveFile: (name: string, contents: string) => Promise<string | undefined>;
  readonly settings: {
    models(): Models;
    saveModels(models: Models): Promise<void>;
    /** Whether the person works with the code too: versions, history, the editor, health and logs. */
    developer(): boolean;
    saveDeveloper(on: boolean): Promise<void>;
    /** Whether to start the apps Podman is not running when Podman Desktop starts. Off unless the person turns it on. */
    autostart(): boolean;
    saveAutostart(on: boolean): Promise<void>;
    /** Whether to serve the phone page, for making apps from a paired phone. Off unless the person turns it on. */
    phoneCreation(): boolean;
    savePhoneCreation(on: boolean): Promise<void>;
  };
  /** The phone page, served on the private network while making apps from the phone is on. */
  readonly phonePage: { start(): Promise<void>; stop(): Promise<void> };
  /** Checks that Mayfly has everything it needs, telling what it has found so far as it goes. */
  readonly doctor: (tell: (sofar: Examination) => void) => Promise<Examination>;
  /** API keys, each kept for the endpoint it was given for. */
  readonly keys: { has(endpoint: string): Promise<boolean>; save(endpoint: string, key: string): Promise<void>; delete(endpoint: string): Promise<void> };
  readonly mail: MailPorts["mail"];
  /** The models Hugging Face hosts. */
  readonly hostedModels: () => Promise<readonly string[]>;
  /** The models Mayfly runs itself. */
  readonly local: LocalModels;
  /** Where Mayfly runs: on the person's computer, in Podman Desktop, or on a Pond, a box with no screen the owner reaches from their devices. */
  readonly place: "computer" | "pond";
  /** Shows a new recovery code to the owner's device that asked, and to no other. Only a Pond has one. */
  readonly showRecoveryCode?: (code: string) => Promise<unknown>;
  /** What the Pond says of itself, and what the owner may ask of it. Only a Pond has one. */
  readonly pond?: PondPorts;
}

// The work under way, one piece at a time, for the page to follow. The engine keeps changes to the state in order.
type Session = ControllerPorts & { working: Progress | null; draftDue: boolean; activity: Activity[]; focused: boolean; phoneTrouble: string | null; podmanSilent: string | null };

/** Who asked: Mayfly's tab on the computer, or a paired phone. */
export type Asker = "tab" | "phone";

/** Handles what the page asks for. The page is trusted with nothing: it names apps, never URLs, and sees no secret but a password the person asks to see. */
export function createController(ports: ControllerPorts): (message: unknown, from?: Asker) => Promise<void> {
  const session: Session = { ...ports, working: null, draftDue: false, activity: [], focused: true, phoneTrouble: null, podmanSilent: null };
  // A download shows on its model's card as it goes. The page may have closed, and asks for the state when it opens again.
  ports.local.watch(() => void showState(session).catch(() => undefined));
  return async (message, from = "tab") => {
    const request = readRequest(message);
    if (request === undefined) return;
    try {
      await handle(request, session, from);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      note(session, "error", text);
      await ports.post({ type: "error", text, ...(error instanceof RecordedFailure ? { recorded: true } : {}) });
      await showState(session);
    }
  };
}

async function handle(request: FromUi, session: Session, from: Asker): Promise<unknown> {
  switch (request.type) {
    case "ready":
      return showState(session);
    case "send":
      return send({ ...request, request: request.request.trim() }, session, from);
    case "open":
      return open(request.name, session);
    case "open-link":
      return openLink(request.url, session);
    case "remove":
      return remove(request.name, session);
    case "copy":
      return copySignIn(request.what, session);
    case "show-password":
      if (request.email !== undefined) return session.post({ type: "password", email: request.email, password: (await session.engine.person(request.email)).password });
      return session.post({ type: "password", password: (await session.engine.owner()).password });
    case "save-model":
      return settle(saveModel(request.model, request.apiKey.trim(), session, request.path), session, "Saved", "model");
    case "fetch-model":
      return fetchModel(request.id, session);
    case "model-files":
      return session.post({ type: "model-files", ...(await session.local.offer(request.repo.trim())) });
    case "remove-model":
      return settle(removeModel(request.id, session), session);
    case "default-model":
      return settle(makeDefault(request.id, session), session);
    case "offered-models":
      return session.post({ type: "offered-models", ids: await session.hostedModels() });
    case "use-model":
      return useModel(request.app, request.model, session);
    case "star":
      await session.engine.star(request.app, request.starred);
      return showState(session);
    case "owner-email":
      await session.engine.changeEmail(request.email);
      await session.post({ type: "form-saved", form: "email" });
      await session.post({ type: "notice", text: "Sign-in email updated" });
      return showState(session);
    case "new-password":
      if (request.email !== undefined) return newPersonPassword(request.email, request.password, session);
      if (request.password !== undefined) return settle(session.engine.newPassword(request.password).then(() => undefined), session, "Password changed", "password");
      // Straight to the clipboard: the page gets a password only when the person asks to see it.
      await session.copy((await session.engine.newPassword()).password);
      await session.post({ type: "form-saved", form: "password" });
      return session.post({ type: "notice", text: "The new password is on your clipboard" });
    case "add-person":
      return addPerson(request.email, session);
    case "add-provider":
      return addProvider(request.provider, session);
    case "remove-provider":
      return removeProvider(request.id, session);
    case "remove-person":
      return removePerson(request.email, session);
    case "email":
      return email(request, session);
    case "save-mail":
      return saveMail(request.account, request.password, session);
    case "remove-mail":
      await session.mail.remove();
      await session.post({ type: "notice", text: "Mayfly drafts emails in your mail app again" });
      return showState(session);
    case "share":
      return share(request.app, request.email, request.shared, session);
    case "developer":
      return saveDeveloper(request.on, session);
    case "autostart":
      await session.settings.saveAutostart(request.on);
      return showState(session);
    case "phone":
      return setPhone(request.on, session);
    case "phone-creation":
      return setPhoneCreation(request.on, session);
    case "pair-phone":
      return offerPairing(session, request.owner === true);
    case "recovery-code":
      return newRecoveryCode(session);
    case "pond":
      return showPond(session);
    case "pond-shell":
      return askPond(session, (pond) => pond.shell(request.keys), "Shell on", "shell");
    case "pond-shell-off":
      return askPond(session, (pond) => pond.shell(null), "Shell off", "shell");
    case "pond-update":
      return askPond(session, (pond) => pond.update(), "Updating now");
    case "pond-power":
      return askPond(session, (pond) => pond.power(request.action), request.action === "restart" ? "Restarting" : "Shutting down");
    case "pond-backup":
      return askPond(session, (pond) => pond.backup.save(request.settings), "Backed up", "backup");
    case "pond-backup-now":
      return askPond(session, (pond) => pond.backup.now(), "Backed up");
    case "pond-backup-restore":
      return restorePond(request.settings, session);
    case "pond-backup-off":
      return askPond(session, (pond) => pond.backup.remove(), "Backups off", "backup");
    case "pond-alerts-on":
      return askPond(session, (pond) => pond.alerts.on(request.subscription), "Alerts on");
    case "pond-alerts-off":
      return askPond(session, (pond) => pond.alerts.off(request.endpoint), "Alerts off");
    case "forget-phone": {
      // The engine stops the phone at once, and the state shown now ends its stream, though the save may wait behind other work.
      const forgetting = session.engine.forgetPhone(request.id);
      await showState(session);
      await forgetting;
      note(session, "info", "Forgot a phone");
      return showState(session);
    }
    case "start-stopped":
      return startStopped(session);
    case "stop":
      return session.engine.stop();
    case "updated":
      return startRunningAgain(session);
    case "focus":
      session.focused = request.on;
      return;
    case "code":
      return sendCode(request.app, request.version, session);
    case "health":
      return showHealth(session);
    case "ledger":
      return session.post({ type: "ledger", calls: await session.engine.ledger() });
    case "activity":
      return session.post({ type: "activity", entries: session.activity });
    case "doctor":
      return void (await session.doctor((sofar) => session.post({ type: "doctor", ...sofar })));
    case "logs":
      return session.post({ type: "logs", pod: request.pod, container: request.container, lines: await session.engine.logs(request.pod, request.container) });
    case "ask":
      return ask(request.app, request.question.trim(), request.files ?? [], session);
    case "attachment":
      return sendAttachment(request.app, request.id, session);
    case "fix":
      return runAlone({ app: request.app, request: "/fix", kind: "change" }, session, (watch) => session.engine.fix(request.app, watch));
    case "retry":
      return runAlone({ app: request.app, request: "/retry", kind: "change" }, session, (watch) => session.engine.retry(request.app, watch));
    case "undo":
      return runAlone({ app: request.app, request: "/undo", kind: "deploy" }, session, (watch) => session.engine.undo(request.app, watch));
    case "rename":
      return rename(request.app, request.name.trim(), session);
    case "start":
      return runAlone({ app: request.app, request: "/start", kind: "start" }, session, (watch) => session.engine.start(request.app, watch));
    case "deploy":
      return deploy(request.app, request.version, session);
    case "undo-with-backup":
      return runAlone({ app: request.app, request: `Undo with backup \`${request.id}\``, kind: "deploy" }, session, (watch) => session.engine.undoWithBackup(request.app, request.id, watch));
    case "restore":
      return runAlone({ app: request.app, request: `Restore backup \`${request.id}\``, kind: "restore" }, session, (watch) => session.engine.restore(request.app, request.id, watch));
    case "export-data":
      return exportData(request.app, session);
    case "save":
      return saveByHand(request.app, request.from, request.routes, request.message.trim(), session);
  }
}

async function send(work: Work, session: Session, from: Asker): Promise<void> {
  const files = filesOf(work.files ?? []);
  const problem = problemWithWork(work, session) ?? problemWithFiles(files);
  if (problem !== undefined) return void (await session.post({ type: "error", text: problem }));
  const { engine } = session;
  const kind = work.app === null ? "create" : "change";
  const model = work.model ?? session.settings.models().default;
  const job = (watch: Watcher): Promise<AppView> => (work.app === null ? engine.create(work.request, { model, watch, files }) : engine.change(work.app, work.request, watch, files));
  // Without the files, which the progress would otherwise carry to the page on every step.
  const app = await run({ app: work.app, request: work.request, kind }, session, job).catch(async (error: unknown) => {
    // A new app whose work was kept though it didn't start: the page goes to it, where the conversation says why.
    if (work.app === null && error instanceof RecordedFailure) {
      await showState(session);
      await session.post({ type: "created", name: error.app });
    }
    throw error;
  });
  if (work.app !== null) return;
  await session.post({ type: "created", name: app.name });
  // Opened for the person at the computer only: a lost phone could otherwise have a page it asked for open with the owner's sign-in.
  if (app.head !== null && from === "tab") await session.openExternal(app.url);
}

async function fetchModel(id: string, session: Session): Promise<void> {
  const setting = session.settings.models().models.find((model) => model.id === id);
  const file = setting === undefined ? undefined : fileOf(setting);
  if (file !== undefined) void session.local.download(file);
}

async function useModel(app: string, model: string, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  if (!session.settings.models().models.some((setting) => setting.id === model)) return;
  await session.engine.useModel(app, model);
  note(session, "info", `Switched ${app} to another model`);
  await showState(session);
}

/** Shows the outcome of a settings change: what is wrong with it, or the new state. */
async function settle(change: Promise<string | undefined | void>, session: Session, done?: string, form?: Extract<ToUi, { type: "form-saved" }>["form"]): Promise<void> {
  const problem = await change;
  if (typeof problem === "string") return void (await session.post({ type: "error", text: problem }));
  if (form !== undefined) await session.post({ type: "form-saved", form });
  if (done !== undefined) await session.post({ type: "notice", text: done });
  await showState(session);
}

async function ask(app: string, question: string, uploads: readonly Upload[], session: Session): Promise<void> {
  const files = filesOf(uploads);
  const problem = problemWithWork({ app, request: question }, session) ?? problemWithFiles(files);
  if (problem !== undefined) return void (await session.post({ type: "error", text: problem }));
  await run({ app, request: `/ask ${question}`, kind: "ask" }, session, (watch) => session.engine.ask(app, question, watch, files));
}

/** The files the page sent, decoded. */
function filesOf(uploads: readonly Upload[]): FileData[] {
  return uploads.map(({ name, type, data }) => ({ name, type, data: new Uint8Array(Buffer.from(data, "base64")) }));
}

async function sendAttachment(app: string, id: string, session: Session): Promise<void> {
  const file = await session.engine.attachment(app, id);
  await session.post({ type: "attachment", app, id, name: file.name, mediaType: file.type, data: Buffer.from(file.data).toString("base64") });
}

// The page hears the new name before the state that no longer has the old one, so it stays on the app.
async function rename(app: string, to: string, session: Session): Promise<void> {
  await runAlone({ app, request: `/rename ${to}`, kind: "rename" }, session, async (watch) => {
    const renamed = await session.engine.rename(app, to, watch);
    await session.post({ type: "renamed", from: app, to: renamed.name });
    return renamed;
  });
}

async function exportData(app: string, session: Session): Promise<void> {
  const saved = await session.saveFile(`${app}.json`, await session.engine.exportData(app));
  if (saved !== undefined) await session.post({ type: "notice", text: `Saved the data of \`${app}\` to \`${saved}\`` });
}

async function deploy(app: string, version: string, session: Session): Promise<void> {
  await runAlone({ app, request: `Deploy version \`${version}\``, kind: "deploy" }, session, (watch) => session.engine.deploy(app, version, watch));
}

/** Does work that needs nothing checked first, once no other work is under way. */
async function runAlone(work: Parameters<typeof run>[0], session: Session, job: Parameters<typeof run>[2]): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  await run(work, session, job);
}

async function saveByHand(app: string, from: string, routes: string, message: string, session: Session): Promise<void> {
  const problem = problemWithEdit(routes, message, session);
  if (problem !== undefined) return void (await session.post({ type: "error", text: problem }));
  const saved = await run({ app, request: message || "Manual edit", kind: "save" }, session, (watch) => session.engine.save(app, from, routes, message, watch));
  const version = saved.versions.at(-1);
  if (version !== undefined) await session.post({ type: "saved", app, version: version.id });
}

function problemWithEdit(routes: string, message: string, session: Session): string | undefined {
  if (session.working !== null) return BUSY;
  if (routes.trim() === "") return "routes.ts is empty";
  if (routes.length > MAX_ROUTES) return `Keep routes.ts to ${MAX_ROUTES} characters or fewer`;
  if (message.length > MAX_MESSAGE) return `Keep the version note to ${MAX_MESSAGE} characters or fewer`;
  return undefined;
}

/** Keeps something Mayfly did in its activity log, dropping the oldest once it is full. */
function note(session: Session, level: Activity["level"], text: string): void {
  session.activity = [...session.activity, { at: Date.now(), level, text }].slice(-ACTIVITY);
}

/** Does one piece of work, showing its progress while it runs. */
async function run(work: Omit<Progress, "since" | "steps"> & { kind: keyof typeof DONE }, session: Session, job: (watch: Watcher) => Promise<AppView>): Promise<AppView> {
  session.working = { ...work, since: Date.now(), steps: [] };
  note(session, "info", `Started: ${work.request}`);
  // Shown as part of the work, so if even that fails, Mayfly isn't left busy.
  const app = await showState(session)
    .then(() => job((step) => showProgress(step, session)))
    .catch((error: unknown) => {
      // The person who stopped it knows.
      const stopped = error instanceof Stopped || (error instanceof RecordedFailure && error.cause instanceof Stopped);
      if (!stopped) session.notify({ text: `Could not finish “${work.request}”: ${error instanceof Error ? error.message : String(error)}`, failed: true, seen: session.focused });
      throw error;
    })
    .finally(() => {
      session.working = null;
    });
  // Deploying runs a version that passed, and answering and restoring make none; anything else passed if its last attempt did.
  const last = app.versions.at(-1);
  const passed = ["deploy", "ask", "rename", "start", "restore"].includes(work.kind) || last === undefined || last.problem === null;
  const text = passed ? `${DONE[work.kind]} ${app.name}` : `Trial failed for ${app.name}`;
  note(session, passed ? "info" : "error", text);
  session.notify({ text, failed: !passed, seen: session.focused });
  await showState(session);
  return app;
}

function showProgress(step: Step, session: Session): void {
  if (session.working === null) return;
  session.working = { ...session.working, steps: withStep(session.working.steps, step) };
  if (step.kind !== "draft" && step.kind !== "thinking") return postProgress(session);
  // Only a developer sees the draft and the thinking, except of an answer, which is for everyone. A few times a second, not on every word.
  if (session.draftDue || (!session.settings.developer() && session.working.kind !== "ask")) return;
  session.draftDue = true;
  setTimeout(() => {
    session.draftDue = false;
    postProgress(session);
  }, DRAFT_MS);
}

/** Whatever comes after a draft replaces it, and the thinking so far replaces the thinking before it. Both hold all there is so far. */
function withStep(steps: readonly Step[], step: Step): readonly Step[] {
  const last = steps.at(-1)?.kind;
  const replaces = last === "draft" || (last === "thinking" && step.kind === "thinking");
  return replaces ? [...steps.slice(0, -1), step] : [...steps, step];
}

function postProgress(session: Session): void {
  if (session.working === null) return;
  // The page may have closed. When it opens again, the state it asks for brings it up to date.
  session.post({ type: "progress", working: session.working }).catch(() => undefined);
}

function problemWithWork(work: Work, session: Session): string | undefined {
  if (session.working !== null) return BUSY;
  if (work.request === "") return "Enter a request";
  if (work.request.length > MAX_REQUEST) return `Keep requests to ${MAX_REQUEST} characters or fewer`;
  return undefined;
}

/** Opens a link from a reply in the browser. A model wrote it, so only a web page: nothing that runs or reads a file. */
async function openLink(url: string, session: Session): Promise<void> {
  const protocol = URL.canParse(url) ? new URL(url).protocol : "";
  if (protocol !== "https:" && protocol !== "http:") return void (await session.post({ type: "error", text: "Mayfly opens only links to web pages" }));
  await session.openExternal(url);
}

/** Opens an app, or a page of its auth proxy's, at the URL the engine knows. */
async function open(name: string, session: Session): Promise<void> {
  const app = (await session.engine.list()).find((candidate) => candidate.name === name);
  if (app !== undefined) await session.openExternal(app.url);
}

// Removing takes a moment, and while it does the page shows it and leaves the app alone.
async function remove(name: string, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  session.working = { app: name, request: `Remove ${name}`, kind: "remove", since: Date.now(), steps: [] };
  // Shown as part of the work, so if even that fails, Mayfly isn't left busy.
  await showState(session)
    .then(() => session.engine.remove(name))
    .finally(() => {
      session.working = null;
    });
  note(session, "info", `Removed ${name}`);
  await showState(session);
}

// The page shows that it copied, without the password, which goes to the page only to be seen.
async function copySignIn(what: "email" | "password", session: Session): Promise<void> {
  await session.copy((await session.engine.owner())[what]);
}

async function sendCode(app: string, version: string, session: Session): Promise<void> {
  await session.post({ type: "code", app, version, ...(await session.engine.written(app, version)) });
}

/** Starts each app Podman is not running, one at a time, as when Podman Desktop starts. It gives way to anything asked for meanwhile. */
async function startStopped(session: Session): Promise<void> {
  await startEach(await session.engine.stopped(), session);
}

// Starting an app builds its objects afresh, so each picks up what the new version changed in how apps run.
async function startRunningAgain(session: Session): Promise<void> {
  await startEach(await session.engine.running(), session);
}

async function startEach(apps: readonly string[], session: Session): Promise<void> {
  for (const [at, app] of apps.entries()) {
    if (session.working !== null) return leftStopped(apps.slice(at), session);
    await run({ app, request: "Start the app", kind: "start" }, session, (watch) => session.engine.runAgain(app, watch)).catch(async (error: unknown) => {
      const text = `Mayfly could not start \`${app}\`: ${error instanceof Error ? error.message : String(error)}`;
      note(session, "error", text);
      await session.post({ type: "error", text });
      // The page last heard the app was being started.
      await showState(session);
    });
  }
}

// Other work came first, which the person asked for.
async function leftStopped(apps: readonly string[], session: Session): Promise<void> {
  const text = apps.length === 1 ? `Start \`${apps[0]}\` once this work is done` : `Start the ${apps.length} stopped apps once this work is done`;
  note(session, "info", text);
  await session.post({ type: "notice", text });
}

async function saveDeveloper(on: boolean, session: Session): Promise<void> {
  await session.settings.saveDeveloper(on);
  await showState(session);
}

// Turning it on or off runs every app again, so like other work it waits its turn.
async function setPhone(on: boolean, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  if (on) {
    const host = await session.engine.turnOnPhone();
    note(session, "info", `Phone access on at ${host}`);
    await session.post({ type: "notice", text: `Your phone opens apps at \`${host}\` with Tailscale` });
  } else {
    // The phone page is on the private network too, so it goes first.
    if (session.settings.phoneCreation()) await stopPhoneCreation(session);
    await session.engine.turnOffPhone();
    note(session, "info", "Phone access off");
    await session.post({ type: "notice", text: "Phone access is off" });
  }
  await showState(session);
}

async function setPhoneCreation(on: boolean, session: Session): Promise<void> {
  if (!on) {
    await stopPhoneCreation(session);
    note(session, "info", "Making apps from the phone off");
    return showState(session);
  }
  const host = await session.engine.phoneAccess();
  if (host === null) return void (await session.post({ type: "error", text: "Turn on phone access first" }));
  await session.phonePage.start();
  await session.settings.savePhoneCreation(true);
  note(session, "info", "Making apps from the phone on");
  await session.post({ type: "notice", text: `Pair your phone to make apps from it at \`${phonePageUrl(host)}\`` });
  await showState(session);
}

// A phone paired for the page has nothing to open once the page is gone, so none stays paired. They go first, so a page that
// won't close leaves no phone able to use it, and the setting stays on for another try.
async function stopPhoneCreation(session: Session): Promise<void> {
  const forgetting = Promise.all((await session.engine.phones()).map((phone) => session.engine.forgetPhone(phone.id)));
  try {
    await session.phonePage.stop();
  } finally {
    await forgetting;
  }
  await session.settings.savePhoneCreation(false);
}

async function offerPairing(session: Session, owner: boolean): Promise<void> {
  const host = await session.engine.phoneAccess();
  if (host === null || !session.settings.phoneCreation()) return void (await session.post({ type: "error", text: "Turn on Make apps from my phone first" }));
  // On a computer, the owner has Mayfly's tab, and a paired device is a phone.
  if (owner && session.place !== "pond") return void (await session.post({ type: "error", text: "Pair an owner's device on a Pond" }));
  const { code, expires } = await session.engine.offerPairing(owner);
  // In the fragment, which browsers never send, so the code reaches only the page: on a Pond, the owner's.
  await session.post({ type: "pairing", url: `${phonePageUrl(host)}#pair=${code}`, expires });
}

// The code goes to the device that asked, never to every page: whoever has it can pair a device of the owner's.
async function newRecoveryCode(session: Session): Promise<void> {
  if (session.showRecoveryCode === undefined) return void (await session.post({ type: "error", text: "Only a Pond has a recovery code" }));
  await session.showRecoveryCode(await session.engine.newRecoveryCode());
  note(session, "info", "Made a new recovery code");
  await showState(session);
}

// Adding, removing and sharing run apps again, so like other work they wait their turn.
// Sign-in starts again with a provider added or removed, which work under way may be waiting on, as it does with people.
/** Tells the page how the Pond is doing: what the Pond says of itself, or nothing on a computer. */
async function showPond(session: Session): Promise<void> {
  await session.post({ type: "pond", pond: (await session.pond?.status()) ?? null, backup: (await session.pond?.backup.status()) ?? null, alerts: (await session.pond?.alerts.view()) ?? null });
}

/** Asks the Pond for something only it can do, and tells the page what came of it. */
async function askPond(session: Session, ask: (pond: PondPorts) => Promise<string | undefined>, done: string, form?: "shell" | "backup"): Promise<void> {
  if (session.pond === undefined) return void (await session.post({ type: "error", text: "Only a Pond has that" }));
  const problem = await ask(session.pond);
  if (problem !== undefined) return void (await session.post({ type: "error", text: problem }));
  note(session, "info", done);
  if (form !== undefined) await session.post({ type: "form-saved", form });
  await session.post({ type: "notice", text: done });
  await showPond(session);
}

/** Restores the Pond from a backup, then shows what came back: apps, people and keys, whether or not every app started. */
async function restorePond(settings: BackupInput, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  await askPond(session, (pond) => pond.backup.restore(settings), "Restored", "backup");
  await showState(session);
}

async function addProvider(provider: NewProvider, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  const added = await session.engine.addProvider(provider);
  note(session, "info", `Added ${added.name} for signing in`);
  await settle(Promise.resolve(), session, `${added.name} is on the sign-in page`, "provider");
}

async function removeProvider(id: string, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  await session.engine.removeProvider(id);
  note(session, "info", "Removed a provider for signing in");
  await showState(session);
}

async function addPerson(email: string, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  const person = await session.engine.addPerson(email);
  note(session, "info", `Added ${person.email}`);
  await showState(session);
  await session.post({ type: "offer-email", about: "welcome", email: person.email });
}

async function removePerson(email: string, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  await session.engine.removePerson(email);
  note(session, "info", `Removed ${email}`);
  await session.post({ type: "notice", text: `Removed \`${email}\` from every app` });
  await showState(session);
}

async function newPersonPassword(email: string, chosen: string | undefined, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  const person = await session.engine.newPersonPassword(email, chosen);
  await session.post({ type: "form-saved", form: "password" });
  note(session, "info", `New password for ${person.email}`);
  await showState(session);
  await session.post({ type: "offer-email", about: "new-password", email: person.email });
}

// Other people reach apps only through the private network, so sharing needs phone access on.
async function share(app: string, email: string, shared: boolean, session: Session): Promise<void> {
  if (session.working !== null) return void (await session.post({ type: "error", text: BUSY }));
  const host = await session.engine.phoneAccess();
  if (shared && host === null) throw new Error("Turn on phone access in Settings so others can reach your apps");
  await session.engine.share(app, email, shared);
  note(session, "info", shared ? `Shared ${app} with ${email}` : `Stopped sharing ${app} with ${email}`);
  await showState(session);
  if (shared) await session.post({ type: "offer-email", about: "shared", email, app });
}

/** Sends the email from the owner's mail account, or without one, opens it in their mail app for them to send. */
async function email(about: MailAbout, session: Session): Promise<void> {
  const mail = await mailFor(about, session);
  const account = await session.mail.account();
  if (account === undefined) return void (await session.openExternal(mailto(mail)));
  await session.mail.send(account, outgoing(mail, account)).catch((error: unknown) => {
    throw new Error(`Couldn't send the email to \`${mail.to}\`: ${error instanceof Error ? error.message : String(error)}`);
  });
  note(session, "info", `Emailed ${mail.to}`);
  await session.post({ type: "notice", text: `Sent to \`${mail.to}\`` });
}

async function saveMail(account: MailAccountView, password: string, session: Session): Promise<void> {
  const problem = await saveMailAccount(account, password, session);
  if (problem !== undefined) return void (await session.post({ type: "error", text: problem }));
  const saved = await mailAccountView(session);
  await session.post({ type: "form-saved", form: "mail" });
  await session.post({ type: "notice", text: `Mayfly sends email from \`${saved?.from}\` now` });
  await showState(session);
}

async function mailFor(about: MailAbout, session: Session): Promise<Mail> {
  if (about.about !== "shared") {
    const person = await session.engine.person(about.email);
    return about.about === "welcome" ? welcomeMail(person) : newPasswordMail(person);
  }
  const host = await session.engine.phoneAccess();
  const app = (await session.engine.list()).find((candidate) => candidate.name === about.app);
  if (host === null || app === undefined) throw new Error(`Turn on phone access in Settings so others can reach \`${about.app}\``);
  // The page names the address, so the app has to be shared with it: the owner's account sends to no one else.
  const to = about.email.trim().toLowerCase();
  if (!app.people.includes(to)) throw new Error(`\`${app.name}\` isn't shared with \`${about.email}\``);
  return sharedMail(to, app.name, onPhone(app.url, host));
}

/** How the apps are doing. When Podman doesn't answer, none can be said to run, and why is said once. */
async function showHealth(session: Session): Promise<void> {
  let services: ServiceHealth[];
  try {
    services = await session.engine.health();
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    await session.post({ type: "health", services: [] });
    if (text !== session.podmanSilent) {
      note(session, "error", text);
      await session.post({ type: "error", text });
    }
    session.podmanSilent = text;
    return;
  }
  session.podmanSilent = null;
  await session.post({ type: "health", services });
}

async function showState(session: Session): Promise<void> {
  const phoneTrouble = session.engine.phoneTrouble();
  // Said once, apart from the work it came with, which went on without the phone.
  if (phoneTrouble !== null && phoneTrouble !== session.phoneTrouble) {
    note(session, "error", phoneTrouble);
    await session.post({ type: "error", text: phoneTrouble });
  }
  session.phoneTrouble = phoneTrouble;
  await session.post({
    type: "state",
    apps: await session.engine.list(),
    owner: (await session.engine.owner()).email,
    people: await session.engine.people(),
    signIn: await session.engine.signIn(),
    models: await modelViews(session),
    defaultModel: session.settings.models().default,
    spent: await session.engine.spent(),
    working: session.working,
    developer: session.settings.developer(),
    autostart: session.settings.autostart(),
    phoneHost: await session.engine.phoneAccess(),
    phoneTrouble,
    mail: await mailAccountView(session),
    phoneCreation: session.settings.phoneCreation(),
    phones: await session.engine.phones(),
    place: session.place,
    recovery: await session.engine.recoveryCodeSet(),
  });
}

// Messages come from the page, so each is checked for its shape before anything acts on it.
// An app's name is at most 40 characters and a pod's has a prefix, so nothing named is longer than this.
const MAX_NAME = 64;
const NAMED = ["app", "name", "id", "version", "from", "model", "pod", "container"] as const;

function readRequest(message: unknown): FromUi | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const fields = message as Record<string, unknown>;
  // Names and ids are short, and they end up in the state, the activity log and notifications. A new name is the person's, which the engine
  // refuses with a reason, so it's only kept to a request's length.
  const named = fields.type === "rename" ? NAMED.filter((key) => key !== "name") : NAMED;
  if (named.some((key) => typeof fields[key] === "string" && fields[key].length > MAX_NAME)) return undefined;
  if (typeof fields.name === "string" && fields.name.length > MAX_REQUEST) return undefined;
  const { type, app, request, question, name, apiKey, on, version, what, from, routes, message: words, model, id, pod, container, starred, email, url, files, shared, about, account, password, path, repo } = fields;
  switch (type) {
    case "new-password": {
      if ((email !== undefined && typeof email !== "string") || (password !== undefined && typeof password !== "string")) return undefined;
      return { type, ...(email === undefined ? {} : { email }), ...(password === undefined ? {} : { password }) };
    }
    case "show-password":
      if (email === undefined) return { type };
      return typeof email === "string" ? { type, email } : undefined;
    case "add-person":
    case "remove-person":
      return typeof email === "string" ? { type, email } : undefined;
    case "add-provider": {
      const provider = fields.provider as Record<string, unknown> | null | undefined;
      const parts = ["name", "issuer", "clientId", "clientSecret"].map((key) => provider?.[key]);
      if (!parts.every((part): part is string => typeof part === "string" && part.length <= MAX_REQUEST)) return undefined;
      const [called, issuer, clientId, clientSecret] = parts as [string, string, string, string];
      return { type, provider: { name: called, issuer, clientId, clientSecret } };
    }
    case "remove-provider":
      return typeof id === "string" ? { type, id } : undefined;
    case "email":
      if (typeof email !== "string") return undefined;
      if (about === "welcome" || about === "new-password") return { type, about, email };
      return about === "shared" && typeof app === "string" ? { type, about, email, app } : undefined;
    case "share":
      return typeof app === "string" && typeof email === "string" && typeof shared === "boolean" ? { type, app, email, shared } : undefined;
    case "save-mail": {
      const view = readMailAccount(account);
      return view !== undefined && typeof password === "string" ? { type, account: view, password } : undefined;
    }
    case "remove-mail":
      return { type };
    case "ready":
    case "health":
    case "ledger":
    case "doctor":
    case "activity":
      return { type };
    case "logs":
      return typeof pod === "string" && typeof container === "string" ? { type, pod, container } : undefined;
    case "copy":
      return what === "email" || what === "password" ? { type, what } : undefined;
    case "send": {
      const valid = (typeof app === "string" || app === null) && typeof request === "string" && (model === undefined || typeof model === "string");
      const sent = uploadsIn(files);
      return valid && sent !== undefined ? { type, app, request, ...(model === undefined ? {} : { model }), ...(sent.length === 0 ? {} : { files: sent }) } : undefined;
    }
    case "use-model":
      return typeof app === "string" && typeof model === "string" ? { type, app, model } : undefined;
    case "star":
      return typeof app === "string" && typeof starred === "boolean" ? { type, app, starred } : undefined;
    case "owner-email":
      return typeof email === "string" ? { type, email } : undefined;
    case "remove-model":
    case "default-model":
    case "fetch-model":
      return typeof id === "string" ? { type, id } : undefined;
    case "open":
    case "remove":
      return typeof name === "string" ? { type, name } : undefined;
    case "open-link":
      return typeof url === "string" ? { type, url } : undefined;
    case "developer":
    case "autostart":
    case "focus":
    case "phone":
    case "phone-creation":
      return typeof on === "boolean" ? { type, on } : undefined;
    case "pair-phone":
      return fields.owner === true ? { type, owner: true } : { type };
    case "start-stopped":
    case "updated":
    case "recovery-code":
    case "pond":
    case "pond-shell-off":
    case "pond-update":
    case "pond-backup-now":
    case "pond-backup-off":
    case "stop":
      return { type };
    case "pond-shell":
      return typeof fields.keys === "string" && fields.keys.length <= MAX_KEYS_TEXT ? { type, keys: fields.keys } : undefined;
    case "pond-power":
      return fields.action === "restart" || fields.action === "shutdown" ? { type, action: fields.action } : undefined;
    case "pond-backup":
    case "pond-backup-restore": {
      const settings = fields.settings as Record<string, unknown> | null | undefined;
      const parts = ["endpoint", "bucket", "accessKey", "secretKey", "password"].map((key) => settings?.[key]);
      if (!parts.every((part): part is string => typeof part === "string" && part.length <= MAX_REQUEST)) return undefined;
      const [endpoint, bucket, accessKey, secretKey, password] = parts as [string, string, string, string, string];
      return { type, settings: { endpoint, bucket, accessKey, secretKey, password } };
    }
    case "pond-alerts-on": {
      const subscription = fields.subscription as Record<string, unknown> | null | undefined;
      const parts = ["endpoint", "p256dh", "auth"].map((key) => subscription?.[key]);
      if (!parts.every((part): part is string => typeof part === "string" && part.length <= MAX_REQUEST)) return undefined;
      const [endpoint, p256dh, auth] = parts as [string, string, string];
      return { type, subscription: { endpoint, p256dh, auth } };
    }
    case "pond-alerts-off":
      return typeof fields.endpoint === "string" && fields.endpoint.length <= MAX_REQUEST ? { type, endpoint: fields.endpoint } : undefined;
    case "forget-phone":
      return typeof id === "string" ? { type, id } : undefined;
    case "save":
      return typeof app === "string" && typeof from === "string" && typeof routes === "string" && typeof words === "string" ? { type, app, from, routes, message: words } : undefined;
    case "ask": {
      const sent = uploadsIn(files);
      return typeof app === "string" && typeof question === "string" && sent !== undefined ? { type, app, question, ...(sent.length === 0 ? {} : { files: sent }) } : undefined;
    }
    case "attachment":
    case "restore":
    case "undo-with-backup":
      return typeof app === "string" && typeof id === "string" ? { type, app, id } : undefined;
    case "export-data":
      return typeof app === "string" ? { type, app } : undefined;
    case "fix":
    case "retry":
    case "undo":
    case "start":
      return typeof app === "string" ? { type, app } : undefined;
    case "rename":
      return typeof app === "string" && typeof name === "string" ? { type, app, name } : undefined;
    case "code":
    case "deploy":
      return typeof app === "string" && typeof version === "string" ? { type, app, version } : undefined;
    case "offered-models":
      return { type };
    case "model-files":
      return isShort(repo) ? { type, repo } : undefined;
    case "save-model": {
      const setting: ModelSetting | undefined = readModel(model);
      const fine = setting !== undefined && typeof apiKey === "string" && (path === undefined || isShort(path));
      return fine ? { type, model: setting, apiKey, ...(path === undefined ? {} : { path: path as string }) } : undefined;
    }
    default:
      return undefined;
  }
}

// A repository's name or a file's path, neither of which is longer.
function isShort(value: unknown): value is string {
  return typeof value === "string" && value.length <= 300;
}

// More than the engine takes, so a page that sends too many hears why, rather than nothing.
const MAX_UPLOADS = 8;

/** Files sent from the page, each a name, a type and base64 contents, or none; undefined when they are anything else. */
function uploadsIn(value: unknown): Upload[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_UPLOADS) return undefined;
  const fine = value.every((file: unknown) => {
    const { name, type, data } = (file ?? {}) as Record<string, unknown>;
    return typeof name === "string" && typeof type === "string" && typeof data === "string";
  });
  return fine ? (value as Upload[]) : undefined;
}
