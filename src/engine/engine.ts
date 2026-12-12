import { randomBytes } from "node:crypto";
import { appUrl } from "../core/app-url.ts";
import type { KubeObject } from "../core/kube.ts";
import { phoneDoorPort, phoneSidePort } from "../core/phone.ts";
import { appObjects } from "./app-objects.ts";
import { generateApp, listenFor, outcomeOf, type Ask, type Attempt, type Generation } from "./generate.ts";
import { ASK_PROMPT, FIX_REQUEST, questionFor, withFiles } from "./prompt.ts";
import type { Attachment, FileData } from "./attachments.ts";
import { errorsFile, errorsIn } from "./log-errors.ts";
import { backupVolumeName, dataVolumeName, holdsRecords, mayflyName, SIGN_IN } from "../core/names.ts";
import { parseAppName } from "../core/manifest.ts";
import { PortTaken, type ContainerHealth, type ModelProvider, type PhoneNetworkStatus, type Ports } from "./ports.ts";
import { chosenPassword, newPassword, newSecret } from "./secrets.ts";
import { allowedGroups, EMAIL, findPerson, peopleOf, sharing, withNewPassword, withoutPerson, withPerson } from "./people.ts";
import { providersOf, providerView, withoutProvider, withProvider, type NewProvider, type ProviderView } from "./providers.ts";
import { CODE_REFUSED, codeWorks, HOME_SCREEN_LIFETIME_MS, offerPairing, phoneWith, withDevice, withoutPhone, withPhone, type PairingOffer } from "./phones.ts";
import { newRecoveryCode, RECOVERY_REFUSED, recoveryWorks, withoutRecovery } from "./recovery.ts";
import { closing, phoneDoors } from "./phone-doors.ts";
import { upgradeState } from "./saved-state.ts";
import { findApp, findVersion, runningVersion, withApp, withoutApp, type App, type Author, type Backup, type ModelCall, type Owner, type PairedPhone, type Person, type State, type Turn, type Version } from "./state.ts";
import { UNWATCHED, type Watcher } from "./step.ts";
import { addUsage, metered, NO_USAGE, type Usage } from "./usage.ts";

const FIRST_PORT = 18100;
// Enough to look back a while, which the page's filters then narrow.
const LOG_LINES = 1000;
const CONTAINER = /^[a-z0-9-]+$/;
// What Mayfly says when the model said nothing after the code.
const MADE = "App deployed";
const CHANGED = "Update deployed";
const SAVED = "Saved and ready to deploy";
// How many copies of an app's records Mayfly keeps, from before the last few changes that could touch them.
const BACKUPS = 3;
// How many ports past a taken one sign-in tries before it gives up, and an app.
const SIGN_IN_TRIES = 20;
const PORT_TRIES = 20;
/** What to do before phone access can be turned on, for each way Tailscale isn't ready. */
export function phoneNotReady(status: Exclude<PhoneNetworkStatus, { readonly state: "ready" }>): string {
  switch (status.state) {
    case "missing":
      return "Install Tailscale from tailscale.com/download and sign in";
    case "off":
      return "Turn Tailscale on and try again";
    case "signed-out":
      return "Sign in to Tailscale and try again";
    case "no-https":
      return "Choose Enable HTTPS under DNS in Tailscale's admin console and try again";
    case "other-user":
      return `Run Podman Desktop as ${status.user} who runs Tailscale`;
    case "failed":
      return `Mayfly can't read Tailscale's status: ${status.reason}`;
  }
}

/** Work the person stopped. */
export class Stopped extends Error {
  constructor() {
    super("Stopped");
  }
}

/** Work that failed, and that the app's conversation already says failed and why. */
export class RecordedFailure extends Error {
  /** The app whose conversation says it, which a new app's failed work leaves behind. */
  readonly app: string;

  constructor(message: string, app: string, options?: ErrorOptions) {
    super(message, options);
    this.app = app;
  }
}

/** A paired phone, without the hash that proves it. */
export type PhoneView = Omit<PairedPhone, "tokenHash">;

/** A version as a shell shows it: how long its code and the model's thinking are, but not them, which the shell asks for when it needs them. */
export type VersionView = Omit<Version, "routes" | "image" | "thinking"> & { readonly lines: number; readonly thinkingWords: number };

/** What one version's author wrote: its code, and the model's thinking, empty when its provider kept that to itself. */
export interface Written {
  readonly routes: string;
  readonly thinking: string;
}

/** How an app's pod, or the sign-in service's, is doing. No containers means it is not running. */
export interface ServiceHealth {
  readonly name: string;
  readonly kind: "app" | "sign-in";
  readonly pod: string;
  readonly containers: readonly ContainerHealth[];
}

/** What a shell shows of an app. Never its secrets. */
export interface AppView {
  readonly name: string;
  readonly url: string;
  /** The model that writes its changes, or null for the default one. */
  readonly model: string | null;
  readonly starred: boolean;
  /** The version running now, or null while no attempt has passed. */
  readonly head: string | null;
  readonly versions: readonly VersionView[];
  readonly conversation: readonly Turn[];
  readonly spent: Usage;
  /** The people it's shared with, by email. */
  readonly people: readonly string[];
  /** It keeps records, which go when it's removed. */
  readonly keepsData: boolean;
  /** Copies of its records it can put back, oldest first. */
  readonly backups: readonly Backup[];
}

/** The providers people may sign in through, and where each sends them back to, which the owner registers with it. */
export interface SignInView {
  readonly providers: readonly ProviderView[];
  readonly callback: string;
}

export interface Engine {
  /** Has a model write an app for the description, and runs it behind sign-in once an attempt passes. Every attempt is kept. */
  create(description: string, options?: { readonly model?: string | null; readonly watch?: Watcher; readonly files?: readonly FileData[] }): Promise<AppView>;
  /** Has the app's model change it as asked. An attempt that passes replaces the running one at the same URL. Every attempt is kept. */
  change(name: string, request: string, watch?: Watcher, files?: readonly FileData[]): Promise<AppView>;
  /** Has the app's model fix what makes the app log errors, as a change. Refuses when it logged none. */
  fix(name: string, watch?: Watcher): Promise<AppView>;
  /** Sends the last request the app's model was given to it again, as a change. */
  retry(name: string, watch?: Watcher): Promise<AppView>;
  /**
   * Runs the version that ran before the one running now again. Undoing twice puts back the one undone. When the records don't fit
   * it, the conversation offers the backup from before the one running now.
   */
  undo(name: string, watch?: Watcher): Promise<AppView>;
  /** Undoes with a backup's records in place of the app's, once the version before fits them. The records it replaces become a backup too. */
  undoWithBackup(name: string, backup: string, watch?: Watcher): Promise<AppView>;
  /** The apps with a version to run that Podman is not running, as after the Podman machine stopped. */
  stopped(): Promise<string[]>;
  /** The apps Podman is running. */
  running(): Promise<string[]>;
  /** Runs the running version again, and the sign-in service, as after Podman stopped them, because the person asked: the conversation keeps `/start`. */
  start(name: string, watch?: Watcher): Promise<AppView>;
  /** The same, for Mayfly's own reasons: after an update, or when Podman Desktop opens. Nothing about the app changes. */
  runAgain(name: string, watch?: Watcher): Promise<AppView>;
  /** Has the app's model answer a question about it from its code, changing nothing. The exchange joins the conversation. */
  ask(name: string, question: string, watch?: Watcher, files?: readonly FileData[]): Promise<AppView>;
  /** A file the person attached in the app's conversation: its name, type and contents. No other file. */
  attachment(name: string, id: string): Promise<FileData>;
  /** Gives an app a new name and runs it again under it, at the same address. People signed in to it sign in again. */
  rename(name: string, to: string, watch?: Watcher): Promise<AppView>;
  /** Marks an app as a favourite, or no longer. */
  star(name: string, starred: boolean): Promise<void>;
  /** Has another model write the app's changes from now on, or the default one for null. */
  useModel(name: string, model: string | null): Promise<AppView>;
  /** Builds and tries code the person wrote by hand from one of the app's versions, and keeps it as theirs, next to that one. It runs only once they deploy it. The message says what they changed. */
  save(name: string, from: string, routes: string, message: string, watch?: Watcher): Promise<AppView>;
  /** Runs any version that passed, at the same URL. The next change starts from it, so history branches rather than being lost. */
  deploy(name: string, version: string, watch?: Watcher): Promise<AppView>;
  /** The code of one version of an app, and what the model thought writing it. */
  written(name: string, version: string): Promise<Written>;
  list(): Promise<AppView[]>;
  /** Removes an app, with its records and their backups, its images and its conversation. */
  remove(name: string): Promise<void>;
  /** Puts back the records of one of an app's backups, once the running version fits them. The records it replaces become a backup too. */
  restore(name: string, backup: string, watch?: Watcher): Promise<AppView>;
  /**
   * Brings a backup's apps, their records, the owner and the people onto a Mayfly with no apps, and runs the apps. Its own paired
   * devices and recovery code stay. Says which apps didn't start, which Start tries again.
   */
  restoreAll(saved: unknown, records: (app: string) => Promise<string>): Promise<{ readonly down: readonly string[] }>;
  /** Every record an app keeps, as one JSON object by key. */
  exportData(name: string): Promise<string>;
  /** Who signs in to the apps. Created on first use. */
  owner(): Promise<Owner>;
  /** Signs the owner in with another email from now on. */
  changeEmail(email: string): Promise<Owner>;
  /** Gives the owner a new password, random or the one chosen, and returns them with it. */
  newPassword(chosen?: string): Promise<Owner>;
  /** Everyone the owner can share apps with, by email. */
  people(): Promise<readonly string[]>;
  /** Someone the owner can share apps with, and their password, for showing it or sending it to them. */
  person(email: string): Promise<Person>;
  /** Adds someone to share apps with, and returns them with their new password. */
  addPerson(email: string): Promise<Person>;
  /** Gives someone a new password, random unless the owner chose one, which ends every session the old one opened. */
  newPersonPassword(email: string, chosen?: string): Promise<Person>;
  /** Removes someone. No app lets them in from then on. */
  removePerson(email: string): Promise<void>;
  /** Lets someone open an app, or no longer, from the moment it runs again. */
  share(name: string, email: string, shared: boolean): Promise<AppView>;
  /** The providers people may sign in through, and where each sends them back to, which the owner registers with it. */
  signIn(): Promise<SignInView>;
  /** Adds a provider people may sign in through, as the owner registered Mayfly with it. */
  addProvider(provider: NewProvider): Promise<ProviderView>;
  /** Removes a provider: no one signs in through it again. */
  removeProvider(id: string): Promise<void>;
  /** What the model has spent on every app, including removed ones and attempts that failed. */
  spent(): Promise<Usage>;
  /** Every call to a model, oldest first, removed apps' included. */
  ledger(): Promise<readonly ModelCall[]>;
  /** How each app that should be running, and the sign-in service, is doing. */
  health(): Promise<ServiceHealth[]>;
  /**
   * Stops the model's work under way: the reply it's writing ends and no other attempt starts, so the work fails as Stopped.
   * A version that passed deploys all the same.
   */
  stop(): void;
  /**
   * Removes what work cut short left that holds no records anyone needs: trials, and pods of apps Mayfly doesn't have, which can
   * hold an app's port. For when Podman Desktop opens, before any work.
   */
  clearLeftovers(): Promise<void>;
  /** Mayfly's volumes of records that no app, backup or sign-in of its own uses, so it no longer knows whose they are. */
  strayVolumes(): Promise<string[]>;
  /** The last lines one container of an app's pod, or the sign-in service's, wrote. No other pod's. */
  logs(pod: string, container: string): Promise<string[]>;
  /** The computer's name the phone opens apps on, or null while phone access is off. */
  phoneAccess(): Promise<string | null>;
  /** Lets the phone open the apps over the private network, through a second door each. Refuses, saying what to do, until the network is ready. */
  turnOnPhone(): Promise<string>;
  /** Closes the phone's doors. The apps carry on at their localhost addresses. */
  turnOffPhone(): Promise<void>;
  /** What the private network last failed to do for the phone, which the work it came with went on without, until it does it. */
  phoneTrouble(): string | null;
  /** Serves a door of the shell's own on the phone's side, such as the phone page's. Refuses when the network does. */
  openDoor(port: number, to: number): Promise<void>;
  /** Takes a door of the shell's own off the phone's side, now or once the network answers again. */
  closeDoor(port: number): Promise<void>;
  /** A new code for pairing a phone, or an owner's device, good once, for five minutes. Any earlier code stops working. */
  offerPairing(owner?: boolean): Promise<{ readonly code: string; readonly expires: number }>;
  /** A new code for the owner's Home Screen icon, good once, for an hour. It leaves the code on screen be. */
  offerHomeScreen(): Promise<string>;
  /** Pairs the phone that brought the code, and gives it the token it proves itself with from then on. */
  pair(code: string, name: string): Promise<string>;
  /** The paired phone a token belongs to, or null. */
  pairedPhone(token: string): Promise<PhoneView | null>;
  phones(): Promise<readonly PhoneView[]>;
  /** Forgets a phone: its token stops working. */
  forgetPhone(id: string): Promise<void>;
  /** A new recovery code, for the owner to keep. The one before stops working. */
  newRecoveryCode(): Promise<string>;
  /** Whether the owner has a recovery code that still works. */
  recoveryCodeSet(): Promise<boolean>;
  /** Whether a code is the owner's recovery code, without spending it. */
  recoveryWorks(code: string): Promise<boolean>;
  /** Pairs an owner's device with the recovery code, which is then spent, and gives it its token. */
  recover(code: string, name: string): Promise<string>;
}

export function createEngine({ store, deployer, observer, identity, models, builder, data, files, phoneNetwork }: Ports): Engine {
  const doors = phoneDoors(phoneNetwork);
  // Each change loads the state, often waits on Podman, then saves. One at a time, each loads what the last saved, so none
  // saves over another with an older copy. A model's answer is waited for outside, so only Podman's work holds others up.
  // After each, the phone's doors it couldn't open or close are tried again.
  const changing = afterEach(oneAtATime(), tidyDoors);
  // In memory only: a code shown before Podman Desktop restarts never works after it.
  let pairing: PairingOffer | null = null;
  let homeScreen: PairingOffer | null = null;
  // Phones forgotten since this started: each stops at once, though the state that drops it may wait behind other work.
  const forgotten = new Set<string>();
  // The model's work under way, which stop ends.
  const stoppable = new Set<AbortController>();

  /** Does work the model does, which stop ends, failing it as Stopped. */
  async function stoppably<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stopping = new AbortController();
    stoppable.add(stopping);
    try {
      return await work(stopping.signal);
    } catch (error) {
      throw stopping.signal.aborted ? new Stopped() : error;
    } finally {
      stoppable.delete(stopping);
    }
  }

  async function generate(ask: Ask, model: ModelProvider, watch: Watcher): Promise<Generated> {
    const meter = metered(model);
    // Each attempt is one call, so a call's outcome is its attempt's. Work cut short leaves its calls' outcomes unknown.
    const callsFor = (app: string | null, attempts: readonly Attempt[] = []): ModelCall[] =>
      meter.spending().map(({ at, took, spent }, index) => {
        const attempt = attempts[index];
        return { at, took, app, provider: model.provider, model: model.name, spent, ...(attempt === undefined ? {} : { passed: attempt.problem === null }) };
      });
    try {
      const generation = await stoppably((signal) => generateApp(ask, { model: meter.model, builder, watch, signal }));
      return { ...generation, calls: callsFor(generation.name, generation.attempts) };
    } catch (error) {
      // Cut short by the model's service or by Podman, the calls still cost what the model wrote.
      await changing(async () => store.save(charge(await store.load(), callsFor("change" in ask ? ask.app.name : null))));
      throw error;
    }
  }

  /** Keeps the files a person attached, and says what the conversation keeps of them. */
  async function keep(attached: readonly FileData[]): Promise<Attachment[]> {
    return Promise.all(attached.map(async ({ name, type, data }) => ({ id: await files.put(data), name, type, bytes: data.length })));
  }

  async function loaded(attachments: readonly Attachment[]): Promise<FileData[]> {
    return Promise.all(attachments.map(async ({ id, name, type }) => ({ name, type, data: await files.get(id) })));
  }

  /** Does work on an app. If it fails, the app's conversation keeps what was asked and why it failed, and the failure goes on. */
  async function recording<T>(name: string, request: string, attachments: readonly Attachment[], work: () => Promise<T>): Promise<T> {
    const started = Date.now();
    try {
      return await work();
    } catch (error) {
      if (error instanceof RecordedFailure) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      const kept = await changing(async () => {
        const state = await store.load();
        const app = findApp(state, name);
        if (app === undefined) return false;
        const offer = error instanceof DoesNotFit && error.offer !== undefined ? { withBackup: error.offer } : {};
        const turns: Turn[] = [
          { from: "person", text: request, at: started, ...withAttachments(attachments) },
          { from: "mayfly", text: reason, versions: [], took: Date.now() - started, at: Date.now(), failed: true, ...offer },
        ];
        await store.save(withApp(state, { ...app, conversation: [...app.conversation, ...turns] }));
        return true;
      });
      if (!kept) throw error;
      throw new RecordedFailure(reason, name, { cause: error });
    }
  }

  /**
   * Builds a version to run again, in case its image is gone. One that keeps data, and that Podman doesn't run now, is tried
   * on the records first: those the version before wrote after its trial were never checked against it.
   */
  async function builtToRun(app: App, version: NonNullable<ReturnType<typeof runningVersion>>, watch: Watcher = UNWATCHED): Promise<string> {
    const image = await builder.build(app.name, version.routes);
    if (app.keepsData !== true || version.keepsData !== true || (await runsNow(app.name, image))) return image;
    watch({ kind: "trying" });
    const trial = await builder.trial(image, dataVolumeName(app.name));
    if (!trial.ok) throw new TrialFailed(trial.problem);
    return image;
  }

  /** Whether Podman runs this image for the app now, every container up. A tag is the hash of the code and the runtime, the same under any name. */
  async function runsNow(name: string, image: string): Promise<boolean> {
    const [pod] = await observer.health([mayflyName(name)]);
    return pod !== undefined && runs(pod) && pod.containers.some((container) => container.name === "app" && tagOf(container.image) === tagOf(image));
  }

  /**
   * Runs an app again on its version, if it has one, and returns the state, which says where it ended up. A version its records
   * don't fit stays down, and Start says why.
   */
  async function rerun(state: State, app: App): Promise<State> {
    const running = runningVersion(app);
    if (running === undefined) return state;
    try {
      return await runApp(state, app, await builtToRun(app, running));
    } catch (error) {
      if (!(error instanceof TrialFailed)) throw error;
      return state;
    }
  }

  /** Runs the running version again. What the person said to start it joins the conversation, and Mayfly's own runs leave it as it was. */
  async function startedAgain(name: string, watch: Watcher, said: string | undefined): Promise<AppView> {
    const started = Date.now();
    const state = withOwner(await store.load());
    const app = existingApp(state, name);
    const running = runningVersion(app);
    if (running === undefined) throw new Error(`\`${name}\` has no deployed version to start`);
    watch({ kind: "building" });
    const image = await builtToRun(app, running, watch);
    watch({ kind: "deploying" });
    const ready = await signInAndRun(state, app, image);
    if (said === undefined) {
      if (ready !== state) await store.save(ready);
      return appView(existingApp(ready, name));
    }
    const now = existingApp(ready, name);
    const turns: Turn[] = [
      { from: "person", text: said, at: started },
      { from: "mayfly", text: `Started \`${name}\``, versions: [], took: Date.now() - started, at: Date.now() },
    ];
    const next: App = { ...now, conversation: [...now.conversation, ...turns] };
    await store.save(withApp(ready, next));
    return appView(next);
  }

  /** Runs a version that passed. The conversation keeps what the person said: which version, or the command that chose it. */
  async function deployed(name: string, id: string, said: string, watch: Watcher, { backup, offer }: Records = {}): Promise<AppView> {
    return recording(name, said, [], () => changing(async () => {
      const started = Date.now();
      const state = withOwner(await store.load());
      const app = existingApp(state, name);
      const version = findVersion(app, id);
      if (version?.problem !== null) throw new Error(`\`${name}\` has no version \`${id}\` that passed`);
      if (backup !== undefined && !(app.backups ?? []).some((kept) => kept.id === backup)) throw new Error(`\`${name}\` has no backup \`${backup}\``);
      watch({ kind: "building" });
      const image = await builder.build(name, version.routes);
      // It passed its trial when it was made, on the same runtime. Records written since may not fit it, so then it's tried on them.
      if (app.keepsData === true && version.keepsData === true) {
        watch({ kind: "trying" });
        const trial = await builder.trial(image, backup === undefined ? dataVolumeName(name) : backupVolumeName(backup));
        if (!trial.ok) throw trial.misfit === true ? new DoesNotFit(trial.problem, offer) : new Error(trial.problem);
      }
      await withoutStrayData(app, version);
      const kept = backup !== undefined ? await putBack(state, app, backup, runningVersion(app)?.image ?? image) : app.keepsData === true ? await backedUp(state, app, { version: id }) : app;
      // Versions go in backticks, like app names, so shells set them apart.
      const note = backup === undefined ? `Deployed version \`${id}\`: “${version.request}”` : `Deployed version \`${id}\` with backup \`${backup}\`: “${version.request}”`;
      const conversation: Turn[] = [
        { from: "person", text: said, at: started },
        { from: "mayfly", text: note, versions: [], took: Date.now() - started, at: Date.now() },
      ];
      const next: App = {
        ...kept,
        ...(app.head === null || app.head === id ? {} : { previous: app.head }),
        ...keeping(version),
        head: id,
        conversation: [...app.conversation, ...conversation],
      };
      watch({ kind: "deploying" });
      // A backup made before it, but not the one a restore replaced, which may be the only copy of those records.
      const made = backup === undefined ? newBackup(app, kept) : undefined;
      let ready: State;
      try {
        ready = await signInAndRun(withApp(state, next), next, image);
      } catch (error) {
        if (made !== undefined) await dropBackup(name, made.id);
        throw error;
      }
      return appView(await savedWithLastBackups(ready, name));
    }));
  }

  /** Has the app's model make a change. The conversation keeps what the person said, which for a command is the command and not what the model is asked. */
  async function changed(name: string, request: string, said: string, watch: Watcher, attached: readonly FileData[]): Promise<AppView> {
    const started = Date.now();
    // Looked up first, so a request for no app keeps no files.
    existingApp(await store.load(), name);
    const attachments = await keep(attached);
    // Kept before anything can fail, so a request that does can be sent again, with its files.
    const app = await changing(async () => {
      const state = await store.load();
      const asked = { ...existingApp(state, name), lastRequest: request, lastAttachments: attachments };
      await store.save(withApp(state, asked));
      return asked;
    });
    return recording(name, said, attachments, async () => {
      const base = startingPoint(app);
      const model = models(app.model);
      const generation = await generate({ change: request, app: { name, routes: base?.routes ?? "", keepsData: app.keepsData === true }, files: attached }, model, watch);
      return record(request, generation, { base: base?.id ?? null, by: { kind: "model", name: model.name }, model: app.model, started, runs: true, attachments, said }, watch);
    });
  }

  /** Keeps every attempt as a version and the exchange in the conversation, charges the calls, then runs the attempt that passed. */
  function record(request: string, generated: Generated, made: Made, watch: Watcher): Promise<AppView> {
    return changing(() => recorded(request, generated, made, watch));
  }

  async function recorded(request: string, { name, attempts, calls }: Generated, made: Made, watch: Watcher): Promise<AppView> {
    const state = withOwner(await store.load());
    const app = findApp(state, name) ?? { ...newApp(state, name, made.model), lastRequest: request };
    const versions = chain(attempts, request, made);
    const last = versions.at(-1);
    const passed = last?.problem === null ? last : undefined;
    const running = made.runs ? passed : undefined;
    const reply: Extract<Turn, { from: "mayfly" }> = {
      from: "mayfly",
      text: replyFor(app, versions, made.runs),
      versions: versions.map((version) => version.id),
      took: Date.now() - made.started,
      at: Date.now(),
      ...(last?.problem === null ? {} : { failed: true }),
    };
    const next: App = {
      ...app,
      ...(running === undefined || app.head === null ? {} : { previous: app.head }),
      ...(running === undefined ? {} : keeping(running)),
      versions: [...app.versions, ...versions],
      head: running?.id ?? app.head,
      conversation: [...app.conversation, { from: "person", text: made.said ?? request, at: made.started, ...withAttachments(made.attachments ?? []) }, reply],
    };
    const nextState = charge(withApp(state, next), calls);
    // Kept before it runs: whatever happens then, the model's work and what it cost stay.
    await store.save(nextState);
    // As charged for the calls that made it.
    let ran = existingApp(nextState, name);
    if (running === undefined) return appView(ran);
    watch({ kind: "deploying" });
    let ready = nextState;
    let backup: Backup | undefined;
    try {
      if (app.keepsData === true) {
        const backed = await backedUp(nextState, ran, { version: running.id });
        backup = newBackup(ran, backed);
        ran = backed;
      } else await withoutStrayData(app, running);
      ready = await signInAndRun(withApp(nextState, ran), ran, running.image);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // The version stays the one to run, so Start runs it, and Undo still goes back to the one before.
      const text = [running.summary, `It passed its trial but didn't start: ${reason}`].filter(Boolean).join("\n\n");
      const kept: App = { ...ran, conversation: [...ran.conversation.slice(0, -1), { ...reply, text, failed: true }] };
      await store.save(withApp(ready, kept));
      if (backup !== undefined) await dropBackup(name, backup.id);
      throw new RecordedFailure(reason, name, { cause: error });
    }
    // Outside the try: deleting an old backup can fail, and the version runs all the same.
    return appView(await savedWithLastBackups(ready, name));
  }

  /** Changes the owner, and tells the sign-in service when it is running for some app. */
  function updateOwner(change: (owner: Owner, state: State) => Owner): Promise<Owner> {
    return changing(async () => {
      const state = withOwner(await store.load());
      const next = { ...state, owner: change(state.owner, state) };
      await store.save(anyRunning(next) ? await syncSignIn(next) : next);
      return next.owner;
    });
  }

  function signInPortOf(state: State): number {
    return state.signInPort ?? identity.preferredPort;
  }

  /**
   * Sign-in is there for the apps: it runs while any does, and goes with the last, for the phone too.
   * Returns the state, which says where it ended up if it had to move.
   */
  async function syncSignIn(state: State): Promise<State> {
    const port = signInPortOf(state);
    if (!anyRunning(state)) {
      await identity.stop();
      return state.phoneHost === null ? state : closing(state, phoneSidePort(port));
    }
    try {
      await identity.sync(state, port);
    } catch (error) {
      if (error instanceof PortTaken && error.port === port) return moveSignIn(state, port);
      throw error;
    }
    if (state.phoneHost !== null) await doors.open(phoneSidePort(port), port);
    return state;
  }

  /** Another program holds sign-in's port: sign-in moves to the next one free, and the running apps follow, since they send people there. */
  async function moveSignIn(state: State, taken: number): Promise<State> {
    for (let port = taken + 1; port <= taken + SIGN_IN_TRIES; port++) {
      const moved = { ...(state.phoneHost === null ? state : closing(state, phoneSidePort(taken))), signInPort: port };
      try {
        // Tried, not probed: under WSL's mirrored networking, a port free to Windows can still be taken for Podman.
        await identity.sync(moved, port);
      } catch (error) {
        if (error instanceof PortTaken && error.port === port) continue;
        throw error;
      }
      if (moved.phoneHost !== null) await doors.open(phoneSidePort(port), port);
      return runApps(moved);
    }
    throw new Error(`Free one of ports \`${taken}\` to \`${taken + SIGN_IN_TRIES}\` so sign-in can start`);
  }

  /** Runs sign-in and one app, and returns the state, which says where they ended up. */
  async function signInAndRun(state: State, app: App, image: string): Promise<State> {
    const ready = await syncSignIn(state);
    // Moving sign-in ran every app again with it, this one included.
    return ready === state ? runApp(ready, app, image) : ready;
  }

  /**
   * Runs an app's image, letting in the people it's shared with, and while phone access is on, through its phone door too.
   * Returns the state, which says where it ended up: when another program holds its port, it moves to one that's free.
   */
  async function runApp(state: State, app: App, image: string, tries = PORT_TRIES): Promise<State> {
    try {
      const access = { phoneHost: state.phoneHost, groups: allowedGroups(state, app), ...(state.owner === null ? {} : { owner: state.owner.email }) };
      await deployer.deploy(appObjects(app, image, identity.settingsFor(app, signInPortOf(state)), access));
    } catch (error) {
      if (!(error instanceof PortTaken) || ![app.hostPort, phoneDoorPort(app.hostPort)].includes(error.port) || tries === 0) throw error;
      const moved = { ...app, hostPort: nextFreePort(state, app.hostPort) };
      const next = withApp(state.phoneHost === null ? state : closing(state, phoneSidePort(app.hostPort)), moved);
      // Sign-in sends people back to the app's address, which moved with it.
      await identity.sync(next, signInPortOf(next));
      return runApp(next, moved, image, tries - 1);
    }
    if (state.phoneHost !== null) await doors.open(phoneSidePort(app.hostPort), phoneDoorPort(app.hostPort));
    return state;
  }

  /** The doors phone access keeps open, each port on the phone's side with the loopback port it leads to: sign-in's, and each app's. */
  function doorsWanted(state: State): Map<number, number> {
    if (state.phoneHost === null || !anyRunning(state)) return new Map();
    const signIn = signInPortOf(state);
    const apps = state.apps.filter((app) => app.head !== null).map((app): [number, number] => [phoneSidePort(app.hostPort), phoneDoorPort(app.hostPort)]);
    return new Map([[phoneSidePort(signIn), signIn], ...apps]);
  }

  async function tidyDoors(): Promise<void> {
    const state = await store.load();
    const tidied = await doors.tidy(state, doorsWanted(state));
    if (tidied !== state) await store.save(tidied);
  }

  /**
   * Copies an app's records before a change could touch them, and saves the state that lists the copy, so a step that fails
   * after still has it. An app with no records yet gets none. Returns the app with its new backup.
   */
  async function backedUp(state: State, app: App, before: Backup["before"]): Promise<App> {
    const backup: Backup = { id: randomBytes(4).toString("hex"), at: Date.now(), before };
    if (!(await data.copy(dataVolumeName(app.name), backupVolumeName(backup.id)))) return app;
    const next: App = { ...app, backups: [...(app.backups ?? []), backup] };
    await store.save(withApp(state, next));
    return next;
  }

  /**
   * Unlists and deletes a backup made before a step that failed. The app's records are still the ones it copied, so it would
   * only push a real restore point out of the last few.
   */
  async function dropBackup(name: string, id: string): Promise<void> {
    const state = await store.load();
    const app = existingApp(state, name);
    await store.save(withApp(state, { ...app, backups: (app.backups ?? []).filter((kept) => kept.id !== id) }));
    await data.remove(backupVolumeName(id));
  }

  /** Saves the state with the app's last few backups, then deletes the older ones' copies, which nothing lists any more. */
  async function savedWithLastBackups(state: State, name: string): Promise<App> {
    const app = existingApp(state, name);
    const backups = app.backups ?? [];
    const kept: App = backups.length > BACKUPS ? { ...app, backups: backups.slice(-BACKUPS) } : app;
    await store.save(withApp(state, kept));
    for (const old of backups.slice(0, -BACKUPS)) await data.remove(backupVolumeName(old.id));
    return kept;
  }

  /**
   * Puts a backup's records in place of the app's, stopping the app first so nothing writes to them meanwhile. The records it
   * replaces become a backup first. If the backup's can't be copied in, the app's go back and it runs on them again.
   */
  async function putBack(state: State, app: App, backup: string, image: string): Promise<App> {
    await deployer.stop(objectsOf({ state, app, image }));
    let saved = app;
    const runAgain = async (): Promise<void> => store.save(await signInAndRun(withApp(state, saved), saved, image));
    try {
      saved = await backedUp(state, app, { restore: backup });
    } catch (error) {
      await runAgain();
      throw error;
    }
    const replaced = newBackup(app, saved);
    try {
      if (await data.copy(backupVolumeName(backup), dataVolumeName(app.name))) return saved;
    } catch (error) {
      // Cut short, the copy may have taken the app's records with it.
      if (replaced !== undefined) await data.copy(backupVolumeName(replaced.id), dataVolumeName(app.name));
      await runAgain();
      throw error;
    }
    // Gone, so it's no longer offered.
    saved = { ...saved, backups: (saved.backups ?? []).filter((kept) => kept.id !== backup) };
    await runAgain();
    throw new Error(`Backup \`${backup}\` is gone`);
  }

  /** A version that keeps records, running for an app that kept none, starts with none: a volume of its name is another's leftover. */
  async function withoutStrayData(app: App, version: { readonly keepsData?: boolean }): Promise<void> {
    if (app.keepsData !== true && version.keepsData === true) await data.remove(dataVolumeName(app.name));
  }

  /**
   * Runs a renamed app on a copy of its records, stopping it under the old name first so nothing writes to them meanwhile. The
   * old name's records go only once the new name runs and is saved. If it doesn't, the copy goes and the app runs as it was.
   */
  async function movedData(from: Placed, to: Placed): Promise<void> {
    await deployer.stop(objectsOf(from));
    try {
      await data.copy(dataVolumeName(from.app.name), dataVolumeName(to.app.name));
      await store.save(await signInAndRun(to.state, to.app, to.image));
    } catch (error) {
      await deployer.remove(objectsOf(to));
      await store.save(await signInAndRun(from.state, from.app, from.image));
      throw error;
    }
    await deployer.remove(objectsOf(from));
  }

  function objectsOf({ state, app, image }: Placed): KubeObject[] {
    return appObjects(app, image, identity.settingsFor(app, signInPortOf(state)));
  }

  /** Puts back a backup's records, once the running version fits them. The conversation keeps it. */
  async function restored(name: string, id: string, said: string, watch: Watcher): Promise<AppView> {
    const started = Date.now();
    const state = withOwner(await store.load());
    const app = existingApp(state, name);
    const backup = app.backups?.find((kept) => kept.id === id);
    const running = runningVersion(app);
    if (backup === undefined || running === undefined) throw new Error(`\`${name}\` has no backup \`${id}\``);
    watch({ kind: "building" });
    const image = await builder.build(name, running.routes);
    if (running.keepsData === true) {
      watch({ kind: "trying" });
      const trial = await builder.trial(image, backupVolumeName(id));
      if (!trial.ok) throw new Error(trial.problem);
    }
    watch({ kind: "deploying" });
    const saved = await putBack(state, app, id, running.image);
    const turns: Turn[] = [
      { from: "person", text: said, at: started },
      { from: "mayfly", text: `Restored backup \`${id}\``, versions: [], took: Date.now() - started, at: Date.now() },
    ];
    const next: App = { ...saved, conversation: [...app.conversation, ...turns] };
    return appView(await savedWithLastBackups(await signInAndRun(withApp(state, next), next, image), name));
  }

  /**
   * Keeps a change to who may sign in or open what. Sign-in learns of it when people changed, and the named apps run again,
   * since each app's auth proxy decides whom it lets in. Kept only once they have it: a change that fails partway stays
   * to be made again, rather than saying it's done while an app still lets someone in.
   */
  async function applyAccess(state: State, apps: readonly string[], peopleChanged: boolean): Promise<void> {
    if (!anyRunning(state)) return store.save(state);
    const synced = peopleChanged ? await syncSignIn(state) : state;
    // Moving sign-in ran every app again already.
    const ready = synced === state ? await runApps(state, apps) : synced;
    await store.save(ready);
  }

  /**
   * Runs every app that has a version to run again, or only those named, with or without its phone door as the state says.
   * Returns the state, which says where they ended up.
   */
  async function runApps(state: State, only?: readonly string[]): Promise<State> {
    let ready = state;
    for (const { name } of state.apps) if (only === undefined || only.includes(name)) ready = await rerun(ready, existingApp(ready, name));
    return ready;
  }

  /** Runs sign-in and every app with a version to run again, and returns the state, which says where they ended up. */
  async function runAll(state: State): Promise<State> {
    const ready = await syncSignIn(state);
    // Moving sign-in ran the apps again already.
    return ready === state ? runApps(ready) : ready;
  }

  async function modelChosen(name: string, model: string | null): Promise<AppView> {
    const state = await store.load();
    const app = existingApp(state, name);
    const { name: label, called = label } = models(model);
    const now = Date.now();
    const conversation: Turn[] = [
      { from: "person", text: `/model ${called}`, at: now },
      { from: "mayfly", text: `Model set to \`${called}\``, versions: [], took: 0, at: now },
    ];
    const next: App = { ...app, model, conversation: [...app.conversation, ...conversation] };
    await store.save(withApp(state, next));
    return appView(next);
  }


  async function removed(name: string): Promise<void> {
    const state = await store.load();
    const app = existingApp(state, name);
    const running = runningVersion(app);
    if (running !== undefined) await deployer.remove(objectsOf({ state, app, image: running.image }));
    await builder.forget(name);
    for (const backup of app.backups ?? []) await data.remove(backupVolumeName(backup.id));
    const rest = running === undefined || state.phoneHost === null ? withoutApp(state, name) : closing(withoutApp(state, name), phoneSidePort(app.hostPort));
    await store.save(await syncSignIn(rest));
    // Its conversation goes, and the files people attached in it with it. A file another app has too stays for that one.
    const kept = new Set(rest.apps.flatMap(filesOf));
    for (const id of filesOf(app)) if (!kept.has(id)) await files.remove(id);
  }

  async function restoredAll(saved: unknown, records: (app: string) => Promise<string>): Promise<{ readonly down: readonly string[] }> {
    const here = await store.load();
    if (here.apps.length > 0) throw new Error("Restore onto a Pond with no apps");
    const kept = upgradeState(saved);
    const apps = kept.apps.map(withoutCopies);
    // Read and put in before anything is kept: a backup that lacks some leaves a Pond with no apps, to restore again.
    for (const app of apps) if (app.keepsData === true) await data.import(dataVolumeName(app.name), await records(app.name));
    const restored: State = {
      ...here,
      owner: kept.owner,
      people: kept.people,
      ...(kept.providers === undefined ? {} : { providers: kept.providers }),
      apps,
      spent: addUsage(kept.spent, here.spent),
      calls: [...kept.calls, ...here.calls],
    };
    await store.save(restored);
    return runRestored(restored);
  }

  /** Runs sign-in and each restored app, going on to the next when one doesn't start. */
  async function runRestored(state: State): Promise<{ readonly down: readonly string[] }> {
    let ready = await syncSignIn(state);
    const down: string[] = [];
    for (const { name } of state.apps) {
      const app = existingApp(ready, name);
      const running = runningVersion(app);
      if (running === undefined) continue;
      try {
        ready = await runApp(ready, app, await builtToRun(app, running));
      } catch {
        down.push(name);
      }
    }
    await store.save(ready);
    return { down };
  }

  /** Closes the phone's doors once the apps run without them. The apps carry on at their localhost addresses. */
  async function phoneTurnedOff(): Promise<void> {
    const state = await store.load();
    if (state.phoneHost === null) return;
    const open = [phoneSidePort(signInPortOf(state)), ...state.apps.filter((app) => app.head !== null).map((app) => phoneSidePort(app.hostPort))];
    const next = open.reduce(closing, { ...state, phoneHost: null });
    await store.save(next);
    const ready = await runAll(next);
    if (ready !== next) await store.save(ready);
  }

  const engine: Engine = {
    async create(description, { model: chosen = null, watch = UNWATCHED, files: attached = [] } = {}) {
      const started = Date.now();
      const taken = (await store.load()).apps.map((app) => app.name);
      const model = models(chosen);
      const attachments = await keep(attached);
      const generation = await generate({ description, taken, files: attached }, model, watch);
      return record(description, generation, { base: null, by: { kind: "model", name: model.name }, model: chosen, started, runs: true, attachments }, watch);
    },

    async change(name, request, watch = UNWATCHED, attached = []) {
      return changed(name, request, request, watch, attached);
    },

    async fix(name, watch = UNWATCHED) {
      existingApp(await store.load(), name);
      const errors = errorsIn(await observer.logs(mayflyName(name), "app", LOG_LINES));
      if (errors.length === 0) throw new Error(`\`${name}\` logged no errors to fix`);
      return changed(name, FIX_REQUEST, "/fix", watch, [errorsFile(errors)]);
    },

    async retry(name, watch = UNWATCHED) {
      const app = existingApp(await store.load(), name);
      // Apps kept before the last request was remembered have their model's last version's.
      const request = app.lastRequest ?? app.versions.findLast((version) => version.by.kind === "model")?.request;
      if (request === undefined) throw new Error(`\`${name}\` has no request to retry`);
      return changed(name, request, "/retry", watch, await loaded(app.lastAttachments ?? []));
    },

    async undo(name, watch = UNWATCHED) {
      const { previous, head, backups = [] } = existingApp(await store.load(), name);
      if (previous === undefined) throw new Error(`\`${name}\` has no previous deployment`);
      // The records from before the version it goes back from fitted the version before then, so they're offered if today's don't.
      const offer = backups.findLast(({ before }) => "version" in before && before.version === head)?.id;
      return deployed(name, previous, "/undo", watch, offer === undefined ? {} : { offer });
    },

    async undoWithBackup(name, backup, watch = UNWATCHED) {
      const { previous } = existingApp(await store.load(), name);
      if (previous === undefined) throw new Error(`\`${name}\` has no previous deployment`);
      return deployed(name, previous, `Undo with backup \`${backup}\``, watch, { backup });
    },

    async stopped() {
      const services = await engine.health();
      return services.filter((service) => service.kind === "app" && !runs(service)).map((service) => service.name);
    },

    async running() {
      const services = await engine.health();
      return services.filter((service) => service.kind === "app" && runs(service)).map((service) => service.name);
    },

    async start(name, watch = UNWATCHED) {
      return recording(name, "/start", [], () => changing(() => startedAgain(name, watch, "/start")));
    },

    async runAgain(name, watch = UNWATCHED) {
      return changing(() => startedAgain(name, watch, undefined));
    },

    async ask(name, question, watch = UNWATCHED, attached = []) {
      existingApp(await store.load(), name);
      const attachments = await keep(attached);
      return recording(name, `/ask ${question}`, attachments, async () => {
        const started = Date.now();
        const app = existingApp(await store.load(), name);
        const model = models(app.model);
        const meter = metered(model);
        const asked = [{ role: "user" as const, content: withFiles(questionFor({ name, routes: startingPoint(app)?.routes ?? "" }, question), attached) }];
        const { text } = await stoppably((signal) => meter.model.complete(ASK_PROMPT, asked, listenFor(watch), signal));
        const calls = meter.spending().map(({ at, took, spent }): ModelCall => ({ at, took, app: name, provider: model.provider, model: model.name, spent, question: true }));
        // Loaded again, as anything else that changed while the model answered stays.
        return changing(async () => {
          const state = await store.load();
          const now = existingApp(state, name);
          const turns: Turn[] = [
            { from: "person", text: `/ask ${question}`, at: started, ...withAttachments(attachments) },
            { from: "mayfly", text: text.trim(), versions: [], took: Date.now() - started, at: Date.now() },
          ];
          const next = charge(withApp(state, { ...now, conversation: [...now.conversation, ...turns] }), calls);
          await store.save(next);
          return appView(existingApp(next, name));
        });
      });
    },

    async rename(name, to, watch = UNWATCHED) {
      return recording(name, `/rename ${to}`, [], () => changing(async () => {
        const started = Date.now();
        const state = await store.load();
        const app = existingApp(state, name);
        const newName = usableName(state, name, to);
        // Names go in backticks, which shells show as names rather than words.
        const note = `Renamed \`${name}\` to \`${newName}\` so sign in again to use it`;
        const conversation: Turn[] = [...app.conversation, { from: "person", text: `/rename ${newName}`, at: started }, { from: "mayfly", text: note, versions: [], took: Date.now() - started, at: Date.now() }];
        const renamed: App = { ...app, name: newName, conversation };
        const next: State = {
          ...state,
          apps: state.apps.map((kept) => (kept.name === name ? renamed : kept)),
          calls: state.calls.map((call) => (call.app === name ? { ...call, app: newName } : call)),
        };
        const running = runningVersion(app);
        // The pod, the sign-in client and its cookie all carry the name, so the app stops under the old one and starts under the new.
        if (running === undefined) await store.save(await syncSignIn(next));
        else {
          watch({ kind: "building" });
          const image = await builder.build(newName, running.routes);
          watch({ kind: "deploying" });
          if (app.keepsData === true) await movedData({ state, app, image: running.image }, { state: next, app: renamed, image });
          else {
            await deployer.remove(objectsOf({ state, app, image: running.image }));
            await store.save(await signInAndRun(next, renamed, image));
          }
        }
        await builder.forget(name);
        return appView(renamed);
      }));
    },

    star(name, starred) {
      return changing(async () => {
        const state = await store.load();
        await store.save(withApp(state, { ...existingApp(state, name), starred }));
      });
    },

    useModel(name, model) {
      return changing(() => modelChosen(name, model));
    },

    async save(name, from, routes, message, watch = UNWATCHED) {
      return recording(name, message || "Manual edit", [], async () => {
        const started = Date.now();
        const state = withOwner(await store.load());
        const app = existingApp(state, name);
        if (findVersion(app, from) === undefined) throw new Error(`\`${name}\` has no version \`${from}\``);
        watch({ kind: "building" });
        const image = await builder.build(name, routes);
        watch({ kind: "trying" });
        const trial = await builder.trial(image, app.keepsData === true ? dataVolumeName(name) : null);
        if (!trial.ok) watch({ kind: "failed", problem: trial.problem });
        const outcome = outcomeOf(trial, image);
        const attempt: Attempt = { routes, summary: "", spent: NO_USAGE, at: Date.now(), ...outcome };
        const by: Author = { kind: "person", name: state.owner.email };
        return record(message || "Manual edit", { name, attempts: [attempt], calls: [] }, { base: from, by, model: null, started, runs: false }, watch);
      });
    },

    async deploy(name, id, watch = UNWATCHED) {
      return deployed(name, id, `Deploy version \`${id}\``, watch);
    },

    async attachment(name, id) {
      const app = existingApp(await store.load(), name);
      const found = app.conversation.flatMap((turn) => (turn.from === "person" ? (turn.attachments ?? []) : [])).find((file) => file.id === id);
      if (found === undefined) throw new Error(`\`${name}\` has no file \`${id}\``);
      return { name: found.name, type: found.type, data: await files.get(id) };
    },

    async written(name, id) {
      const version = findVersion(existingApp(await store.load(), name), id);
      if (version === undefined) throw new Error(`\`${name}\` has no version \`${id}\``);
      return { routes: version.routes, thinking: version.thinking ?? "" };
    },

    async list() {
      return (await store.load()).apps.map(appView);
    },

    remove(name) {
      return changing(() => removed(name));
    },

    restore(name, id, watch = UNWATCHED) {
      const said = `Restore backup \`${id}\``;
      return recording(name, said, [], () => changing(() => restored(name, id, said, watch)));
    },

    restoreAll(saved, records) {
      return changing(() => restoredAll(saved, records));
    },

    async exportData(name) {
      const app = existingApp(await store.load(), name);
      if (app.keepsData !== true) throw new Error(`\`${name}\` keeps no data`);
      return data.export(dataVolumeName(name));
    },

    async phoneAccess() {
      return (await store.load()).phoneHost;
    },

    async turnOnPhone() {
      const network = await phoneNetwork.status();
      if (network.state !== "ready") throw new Error(phoneNotReady(network));
      return changing(async () => {
        const next = { ...(await store.load()), phoneHost: network.host };
        // Saved first: if Podman fails partway, it's on, and turning it off or on again puts everything right.
        await store.save(next);
        const ready = await runAll(next);
        if (ready !== next) await store.save(ready);
        return network.host;
      });
    },

    turnOffPhone() {
      return changing(phoneTurnedOff);
    },

    phoneTrouble() {
      return doors.trouble();
    },

    openDoor(port, to) {
      return changing(async () => {
        await phoneNetwork.serve(port, to);
        const state = await store.load();
        const kept = state.stillServed ?? [];
        if (kept.includes(port)) await store.save({ ...state, stillServed: kept.filter((other) => other !== port) });
      });
    },

    closeDoor(port) {
      return changing(async () => store.save(closing(await store.load(), port)));
    },

    async offerPairing(owner = false) {
      const { code, offer } = offerPairing(Date.now(), owner);
      pairing = offer;
      return { code, expires: offer.expires };
    },

    async offerHomeScreen() {
      const { code, offer } = offerPairing(Date.now(), true, HOME_SCREEN_LIFETIME_MS);
      homeScreen = offer;
      return code;
    },

    pair(code, name) {
      const offered = (): PairingOffer | null => [pairing, homeScreen].find((offer) => codeWorks(offer, code, Date.now())) ?? null;
      // Refused before the queue, so a phone guessing codes holds nothing up.
      if (offered() === null) return Promise.reject(new Error(CODE_REFUSED));
      return changing(async () => {
        // Checked and spent in one step, so two phones can't both use one code.
        const offer = offered();
        const { state, token } = withPhone(await store.load(), offer, code, name, Date.now());
        if (offer === pairing) pairing = null;
        else homeScreen = null;
        await store.save(state);
        return token;
      });
    },

    async pairedPhone(token) {
      const phone = phoneWith(await store.load(), token);
      return phone === undefined || forgotten.has(phone.id) ? null : phoneView(phone);
    },

    async phones() {
      return (await store.load()).phones.filter((phone) => !forgotten.has(phone.id)).map(phoneView);
    },

    forgetPhone(id) {
      forgotten.add(id);
      return changing(async () => store.save(withoutPhone(await store.load(), id)));
    },

    newRecoveryCode() {
      return changing(async () => {
        const { code, state } = newRecoveryCode(await store.load());
        await store.save(state);
        return code;
      });
    },

    async recoveryCodeSet() {
      return (await store.load()).recoveryHash !== undefined;
    },

    async recoveryWorks(code) {
      return recoveryWorks(await store.load(), code);
    },

    async recover(code, name) {
      // Refused before the queue, as a wrong pairing code is.
      if (!recoveryWorks(await store.load(), code)) throw new Error(RECOVERY_REFUSED);
      return changing(async () => {
        // Checked again and spent in one step, so two devices can't both use it.
        const loaded = await store.load();
        if (!recoveryWorks(loaded, code)) throw new Error(RECOVERY_REFUSED);
        const { state, token } = withDevice(withoutRecovery(loaded), name, Date.now(), true);
        await store.save(state);
        return token;
      });
    },

    async owner() {
      const state = await store.load();
      if (state.owner !== null) return state.owner;
      return changing(async () => {
        // Loaded again: another change may have made the owner meanwhile.
        const next = withOwner(await store.load());
        await store.save(next);
        return next.owner;
      });
    },

    async spent() {
      return (await store.load()).spent;
    },

    async ledger() {
      return (await store.load()).calls;
    },

    async changeEmail(email) {
      const address = email.trim();
      if (!EMAIL.test(address)) throw new Error("Enter a valid email address");
      return updateOwner((owner, state) => {
        // Sign-in would hold two passwords for one email, and keep the person's.
        const person = findPerson(state, address);
        if (person !== undefined) throw new Error(`\`${person.email}\` is someone you share apps with`);
        return { ...owner, email: address, username: address.split("@")[0] ?? address };
      });
    },

    newPassword(chosen) {
      return changing(async () => {
        const state = withOwner(await store.load());
        // Each app keeps its own session, which a new password ends too: a new cookie secret, and the apps run again with it.
        const owner = { ...state.owner, password: chosen === undefined ? newPassword() : chosenPassword(chosen) };
        const next: State = { ...state, owner, apps: state.apps.map((app) => ({ ...app, cookieSecret: newSecret() })) };
        await store.save(next);
        const ready = anyRunning(next) ? await runAll(next) : next;
        if (ready !== next) await store.save(ready);
        return owner;
      });
    },

    async people() {
      return (await store.load()).people.map((person) => person.email);
    },

    async person(email) {
      const person = findPerson(await store.load(), email);
      if (person === undefined) throw new Error(`No one called \`${email}\` is here`);
      return person;
    },

    addPerson(email) {
      return changing(async () => {
        const { state, person } = withPerson(withOwner(await store.load()), email);
        await applyAccess(state, [], true);
        return person;
      });
    },

    newPersonPassword(email, chosen) {
      return changing(async () => {
        const { state, person } = withNewPassword(await store.load(), email, chosen);
        await applyAccess(state, sharedWith(state, person.email), true);
        return person;
      });
    },

    removePerson(email) {
      return changing(async () => {
        const before = await store.load();
        const shared = sharedWith(before, email);
        await applyAccess(withoutPerson(before, email), shared, true);
      });
    },

    async signIn() {
      const state = await store.load();
      return { providers: providersOf(state).map(providerView), callback: identity.callback(signInPortOf(state), state.phoneHost) };
    },

    addProvider(input) {
      return changing(async () => {
        const { state, provider } = withProvider(withOwner(await store.load()), input);
        await applyAccess(state, [], true);
        return providerView(provider);
      });
    },

    removeProvider(id) {
      return changing(async () => applyAccess(withoutProvider(await store.load(), id), [], true));
    },

    share(name, email, shared) {
      return changing(async () => {
        const before = await store.load();
        const state = sharing(before, existingApp(before, name).name, email, shared);
        await applyAccess(state, [name], false);
        return appView(existingApp(state, name));
      });
    },

    stop() {
      for (const stopping of stoppable) stopping.abort();
    },

    async health() {
      const running = (await store.load()).apps.filter((app) => app.head !== null);
      const services: Omit<ServiceHealth, "containers">[] = [
        ...running.map((app) => ({ name: app.name, kind: "app" as const, pod: mayflyName(app.name) })),
        ...(running.length > 0 ? [{ name: "Sign-in", kind: "sign-in" as const, pod: identity.pod }] : []),
      ];
      const pods = await observer.health(services.map((service) => service.pod));
      return services.map((service) => ({ ...service, containers: pods.find((pod) => pod.pod === service.pod)?.containers ?? [] }));
    },

    clearLeftovers() {
      return changing(async () => {
        await builder.forgetTrials();
        const state = await store.load();
        const known = new Set([identity.pod, ...state.apps.map((app) => mayflyName(app.name))]);
        for (const pod of (await observer.mayflyObjects()).pods) if (!known.has(pod)) await deployer.removePod(pod);
      });
    },

    async strayVolumes() {
      const state = await store.load();
      const known = new Set([identity.volume, ...state.apps.flatMap((app) => [dataVolumeName(app.name), ...(app.backups ?? []).map((backup) => backupVolumeName(backup.id))])]);
      return (await observer.mayflyObjects()).volumes.filter((volume) => holdsRecords(volume) && !known.has(volume));
    },

    async logs(pod, container) {
      const ours = [...(await store.load()).apps.map((app) => mayflyName(app.name)), identity.pod];
      if (!ours.includes(pod) || !CONTAINER.test(container)) throw new Error(`Mayfly does not read the logs of ${pod}`);
      return observer.logs(pod, container, LOG_LINES);
    },
  };
  return engine;
}

/** An app as a backup brings it back: without the copies of its records, which stayed on the Pond it came from. */
function withoutCopies({ backups: _stayed, conversation, ...app }: App): App {
  return { ...app, conversation: conversation.map((turn) => (turn.from === "mayfly" && turn.withBackup !== undefined ? (({ withBackup: _gone, ...rest }) => rest)(turn) : turn)) };
}

/** The apps shared with someone. */
function sharedWith(state: State, email: string): string[] {
  const person = findPerson(state, email);
  return person === undefined ? [] : state.apps.filter((app) => peopleOf(app).includes(person.email)).map((app) => app.name);
}

/** Whether any app has a version deployed. */
function anyRunning(state: State): boolean {
  return state.apps.some((app) => app.head !== null);
}

/** A version that failed its trial on the records before running again. */
class TrialFailed extends Error {}

/** The tag of an image, which for an app's is the hash of its code and the runtime. */
function tagOf(image: string): string {
  return image.slice(image.lastIndexOf(":") + 1);
}

/** Records a version doesn't fit, and the backup to offer instead, if there's one. */
class DoesNotFit extends Error {
  readonly offer: string | undefined;

  constructor(problem: string, offer: string | undefined) {
    super(problem);
    this.offer = offer;
  }
}

/** An app as it runs, or is about to: in what state, on which image. */
interface Placed {
  readonly state: State;
  readonly app: App;
  readonly image: string;
}

/** Where a deploy's records come from: a backup's in place of the app's, or the app's, with a backup to offer if they don't fit. */
interface Records {
  readonly backup?: string;
  readonly offer?: string;
}

/** A generation, and the calls to the model it took. */
type Generated = Generation & { readonly calls: readonly ModelCall[] };

/** Who made a request's versions, what they started from, and when; and for a new app, the model it was made with. */
interface Made {
  readonly base: string | null;
  readonly by: Author;
  readonly model: string | null;
  readonly started: number;
  /** Whether an attempt that passes replaces the running version, or is only kept. */
  readonly runs: boolean;
  /** The files the person attached to the request. */
  readonly attachments?: readonly Attachment[];
  /** What the person said, when it isn't the request itself: the command that asked for it, such as `/fix`. */
  readonly said?: string;
}

/** Where a change starts: the running code, or for an app that never ran, its latest attempt that had any. */
function startingPoint(app: App): Version | undefined {
  return runningVersion(app) ?? app.versions.findLast((version) => version.routes !== "");
}

/** The backup a step added, as backedUp returns the same app when it made none. */
function newBackup(before: App, after: App): Backup | undefined {
  return after === before ? undefined : after.backups?.at(-1);
}

/** What an app keeps once a version runs: its records, from the first version that declares any, for good. */
function keeping(version: Version): Pick<App, "keepsData"> {
  return version.problem === null && version.keepsData === true ? { keepsData: true } : {};
}

/** A turn's attachments, when it has any. */
function withAttachments(attachments: readonly Attachment[]): { readonly attachments?: readonly Attachment[] } {
  return attachments.length === 0 ? {} : { attachments };
}

/** Whether every container of a pod runs. A pod with none does not. */
function runs({ containers }: Pick<ServiceHealth, "containers">): boolean {
  return containers.length > 0 && containers.every((container) => container.state === "running");
}

/** A name another app does not have, and that the contract allows. */
function usableName(state: State, name: string, to: string): string {
  if (to === name) throw new Error(`\`${name}\` is already called that`);
  if (findApp(state, to) !== undefined) throw new Error(`There is already an app called \`${to}\``);
  if (to === SIGN_IN) throw new Error(`\`${to}\` is the name of Mayfly's sign-in`);
  try {
    return parseAppName(to);
  } catch {
    throw new Error(`\`${to}\` can't be an app's name: use up to 40 lowercase letters or digits with hyphens between them`);
  }
}

function existingApp(state: State, name: string): App {
  const app = findApp(state, name);
  if (app === undefined) throw new Error(`No app is called \`${name}\``);
  return app;
}

function withOwner(state: State): State & { readonly owner: Owner } {
  const owner = state.owner ?? { email: "owner@mayfly.local", username: "owner", password: newPassword() };
  return { ...state, owner };
}

/** A new app gets its own port and secrets, which it keeps for good, so its URL and sessions survive changes. */
function newApp(state: State, name: string, model: string | null): App {
  const port = { hostPort: freePort(state), clientSecret: newSecret(), cookieSecret: newSecret() };
  return { name, ...port, model, starred: false, versions: [], head: null, conversation: [], spent: NO_USAGE };
}

function freePort(state: State): number {
  return nextFreePort(state, FIRST_PORT - 1);
}

/** The first port after this one that no app has. */
function nextFreePort(state: State, after: number): number {
  const taken = new Set(state.apps.map((app) => app.hostPort));
  let port = after + 1;
  while (taken.has(port)) port++;
  return port;
}

/** The attempts as versions, each starting from the one before, and the first from the base. */
function chain(attempts: readonly Attempt[], request: string, { base, by }: Made): Version[] {
  const versions: Version[] = [];
  for (const [index, attempt] of attempts.entries()) {
    versions.push({ id: randomBytes(4).toString("hex"), parent: versions.at(-1)?.id ?? base, request, by, attempt: index + 1, ...attempt });
  }
  return versions;
}

// A failure in one line with the way on. The problems, written for the model, stay with the versions for developers.
function replyFor(app: App, versions: readonly Version[], runs: boolean): string {
  const last = versions.at(-1);
  if (last?.problem === null && !runs) return SAVED;
  if (last?.problem === null) return last.summary || (app.head === null ? MADE : CHANGED);
  const failed = versions.length === 1 ? "The trial failed" : `All ${versions.length} attempts failed`;
  const unchanged = app.head === null ? "" : " so the running version stays";
  // A hand edit has no request to try again.
  return `${failed}${unchanged}${runs ? " and `/retry` tries again" : ""}`;
}

/** Enters the calls in the ledger, and counts what each spent against the total and its app. */
function charge(state: State, calls: readonly ModelCall[]): State {
  return calls.reduce((charged, call) => {
    const app = call.app === null ? undefined : findApp(charged, call.app);
    const counted = app === undefined ? charged : withApp(charged, { ...app, spent: addUsage(app.spent, call.spent) });
    return { ...counted, spent: addUsage(counted.spent, call.spent), calls: [...counted.calls, call] };
  }, state);
}

function phoneView({ tokenHash: _tokenHash, ...view }: PairedPhone): PhoneView {
  return view;
}

function appView(app: App): AppView {
  const versions = app.versions.map(({ routes, image: _image, thinking = "", ...view }) => ({
    ...view,
    lines: routes.split("\n").length - 1,
    thinkingWords: thinking.split(/\s+/).filter(Boolean).length,
  }));
  return { name: app.name, url: appUrl(app.hostPort), model: app.model, starred: app.starred, head: app.head, versions, conversation: app.conversation, spent: app.spent, people: peopleOf(app), keepsData: app.keepsData === true, backups: app.backups ?? [] };
}

/** The same queue, doing something after each piece of work, whether it failed or not. */
function afterEach(queue: ReturnType<typeof oneAtATime>, then: () => Promise<void>): ReturnType<typeof oneAtATime> {
  return (work) =>
    queue(async () => {
      try {
        return await work();
      } finally {
        await then();
      }
    });
}

/** Runs each piece of work after the last has ended, failed or not. */
function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const next = last.catch(() => {}).then(work);
    last = next;
    return next;
  };
}

/** The files attached in an app's conversation, and to the request it remembers, by id. */
function filesOf(app: App): string[] {
  const attached = [...app.conversation.flatMap((turn) => (turn.from === "person" ? (turn.attachments ?? []) : [])), ...(app.lastAttachments ?? [])];
  return [...new Set(attached.map((file) => file.id))];
}
