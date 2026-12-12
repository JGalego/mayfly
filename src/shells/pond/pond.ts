import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { dexIdentity } from "../../adapters/dex/dex-identity.ts";
import { hostedModels } from "../../adapters/huggingface/hosted.ts";
import { fileStore } from "../../adapters/files/file-store.ts";
import { readJson, writeJson } from "../../adapters/json-file/json-file.ts";
import { jsonFileStore } from "../../adapters/json-file/json-file-store.ts";
import { podmanBuilder } from "../../adapters/podman/podman-builder.ts";
import { podmanData } from "../../adapters/podman/podman-data.ts";
import { imageExists, podmanDeployer, podmanObserver, versions } from "../../adapters/podman/podman.ts";
import { send, verify } from "../../adapters/smtp/smtp.ts";
import { tailscaleNetwork } from "../../adapters/tailscale/tailscale.ts";
import { sendPush } from "../../adapters/web-push/web-push.ts";
import { createEngine, phoneNotReady, type Engine } from "../../engine/engine.ts";
import type { PhoneNetwork } from "../../engine/ports.ts";
import { createController, type ControllerPorts } from "../shared/controller.ts";
import { examine } from "../shared/doctor.ts";
import { LOGO } from "../shared/mail-html.ts";
import type { FromUi } from "../shared/messages.ts";
import type { LocalModels } from "../shared/local-models.ts";
import { configuredModel, probe } from "../shared/model-provider.ts";
import { downloadModels } from "../shared/model-settings.ts";
import { modelsHere } from "../shared/models-here.ts";
import { openPages } from "../shared/pages.ts";
import { phoneCreation, phonePageUrl } from "../shared/phone-creation.ts";
import { pageFiles, startPhoneServer, type PhoneServer } from "../shared/phone-server.ts";
import type { PondPorts } from "../shared/pond-status.ts";
import { RUNTIME_IMAGE } from "../shared/runtime-image.ts";
import { FIRST_MODELS, modelFor, type Models } from "../shared/settings.ts";
import { pondAlerts, type Alerts } from "./alerts.ts";
import { startControl } from "./control.ts";
import { pondBackups } from "./backup.ts";
import { pondHelper } from "./helper.ts";
import { appTroubles, pondTroubles } from "./troubles.ts";
import { controlSocket, dataFolder } from "./paths.ts";
import { secretsFile, type SecretsFile } from "./secrets.ts";

// How often Mayfly looks whether Tailscale is ready to serve the owner's page, until it does.
const NETWORK_MS = 15_000;
// How often Mayfly looks for something to tell the owner's devices, once one has turned alerts on.
const ALERTS_MS = 60_000;
// A Pond keeps these on: its page is the owner's only way in, and its apps run whether anyone is looking.
const KEPT_ON: ReadonlySet<FromUi["type"]> = new Set(["phone", "phone-creation", "autostart"]);
// The page at the Pond's address is the owner's, so every device that opens it is the owner's.
const OWNERS_ONLY = "A Pond pairs only devices of yours";

/** Where the bundle's own files are: the pages, the logo and the icon. */
export interface Media {
  readonly folder: string;
  /** The version of Mayfly this is, so the apps run again when it changes. */
  readonly version: string;
}

/** Runs Mayfly on a Pond: headless, for the owner's devices over Tailscale, and for setup and the health check on a local socket. */
export async function startPond({ folder, version }: Media, env: NodeJS.ProcessEnv = process.env): Promise<{ stop(): Promise<void> }> {
  const data = dataFolder(env);
  const secrets = secretsFile(join(data, "secrets.json"));
  const settings = await settingsFile(join(data, "settings.json"));
  const phoneNetwork = tailscaleNetwork();
  const store = jsonFileStore(join(data, "state.json"));
  const local = modelsHere();
  const engine = createEngine({
    store,
    deployer: podmanDeployer,
    observer: podmanObserver,
    identity: dexIdentity(await readFile(join(folder, "logo.svg"), "utf8")),
    models: (id) => configuredModel(modelFor(settings.models(), id), secrets.keys, local),
    builder: podmanBuilder(RUNTIME_IMAGE),
    data: podmanData(RUNTIME_IMAGE),
    files: fileStore(join(data, "files")),
    phoneNetwork,
  });
  // Every night before the update, the Pond's timer asks for one, and the owner can ask for one: of Mayfly's own files, and of what
  // each app keeps.
  const backups = pondBackups({
    sources: { data, apps: () => engine.list(), records: (app) => engine.exportData(app) },
    secrets: secrets.backup,
    restore: async (backup) => {
      const brought = await engine.restoreAll(backup.state, backup.records);
      await secrets.restore(backup.secrets);
      await settings.restore(backup.settings);
      // Their files aren't in a backup: a restored Pond downloads them again.
      downloadModels(settings.models(), local);
      return brought;
    },
  });
  const pages = openPages();
  let server: PhoneServer | undefined;
  const alerts = await pondAlerts({
    file: join(data, "push.json"),
    sources: { pond: () => pondTroubles(pond.status), apps: () => appTroubles(engine) },
    asker: async () => {
      const token = server?.asking();
      return token === undefined ? undefined : (await engine.pairedPhone(token))?.id;
    },
    phones: async () => (await engine.phones()).map((phone) => phone.id),
    send: (to, words, keys) => sendPush(to, words, keys, { fetch, now: Date.now }),
  });
  // The owner's shell, updating now and the power: what the Pond's root helper does when asked, and the Pond's status.
  const pond = pondHelper({ backup: backups, alerts });
  const page = phoneCreation({
    startServer: async (candidates) => {
      server = await startPhoneServer(
        {
          handle: (message) => handle(message),
          pages,
          phones: {
            pair: async (code, name) => paired(await engine.pair(code, name)),
            device: async (token) => ((await engine.pairedPhone(token))?.owner === true ? "owner" : null),
            recover: async (code, name) => paired(await engine.recover(code, name)),
            homeScreen: () => engine.offerHomeScreen(),
          },
          file: pageFiles(join(folder, "owner")),
          ownerPage: true,
        },
        candidates,
      );
      return server;
    },
    network: { serve: (port, to) => engine.openDoor(port, to), stop: (port) => engine.closeDoor(port) },
  });
  const controller = createController(await controllerPorts({ engine, secrets, settings, local, phoneNetwork, page, pond, tell: () => server }, pages.post, folder));
  // Every device is the owner's: who asked only decides whether a new app opens in Mayfly's tab, which a Pond hasn't.
  const handle = (message: unknown): Promise<void> => {
    const { type, owner } = (message ?? {}) as { type?: unknown; owner?: unknown };
    if (typeof type === "string" && KEPT_ON.has(type as FromUi["type"])) return pages.post({ type: "error", text: "A Pond keeps this on" });
    if (type === "pair-phone" && owner !== true) return pages.post({ type: "error", text: OWNERS_ONLY });
    return controller(message, "phone");
  };
  // Settings lists the device at once, and stops showing the code it spent.
  const paired = (token: string): string => {
    void controller({ type: "ready" });
    return token;
  };
  const online = keepOnline(engine, phoneNetwork, page);
  const control = await startControl(controlSocket(env), {
    healthy: async () => (await engine.phoneAccess().then(() => true, () => false)),
    ownerPairing: async () => {
      const host = await online.now();
      if (typeof host !== "string") return host;
      const { code, expires } = await engine.offerPairing(true);
      return { url: `${phonePageUrl(host)}#pair=${code}`, expires };
    },
    recoveryWorks: (code) => engine.recoveryWorks(code),
    ownerPaired: async () => (await engine.phones()).some((device) => device.owner === true),
    saveState: () => store.keepCopy(),
    backUp: () => backups.now(),
  });
  await forgetPhonesForMakingApps(engine);
  await engine.clearLeftovers().catch(() => undefined);
  await runAgainIfUpdated(join(data, "apps-ran-with.json"), version, controller);
  await controller({ type: "start-stopped" });
  downloadModels(settings.models(), local);
  const watch = keepWatch(alerts);
  return {
    async stop() {
      watch.stop();
      online.stop();
      await control.close();
      await page.close();
    },
  };
}

/** Forgets the phones paired for making apps alone, as the Pond's first release paired them: its page is now the owner's, and theirs is gone. */
async function forgetPhonesForMakingApps(engine: Engine): Promise<void> {
  for (const phone of await engine.phones()) if (phone.owner !== true) await engine.forgetPhone(phone.id);
}

/** Puts the apps and the owner's page on the tailnet as soon as Tailscale can serve them, and keeps looking until it can. */
function keepOnline(engine: Engine, network: PhoneNetwork, page: { start(): Promise<void> }): { now(): Promise<string | { readonly problem: string }>; stop(): void } {
  const tryNow = async (): Promise<string | { readonly problem: string }> => {
    try {
      const host = (await engine.phoneAccess()) ?? (await turnOn(engine, network));
      if (typeof host !== "string") return host;
      await page.start();
      return host;
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  };
  // The timer and setup may ask at once: they share one try.
  let trying: ReturnType<typeof tryNow> | undefined;
  const now = (): ReturnType<typeof tryNow> => {
    trying ??= tryNow().finally(() => {
      trying = undefined;
    });
    return trying;
  };
  void now();
  const timer = setInterval(() => void now(), NETWORK_MS);
  return { now, stop: () => clearInterval(timer) };
}

function keepWatch(alerts: Alerts): { stop(): void } {
  const timer = setInterval(() => void alerts.check().catch((error: unknown) => console.error("Couldn't look for alerts", error)), ALERTS_MS);
  return { stop: () => clearInterval(timer) };
}

async function turnOn(engine: Engine, network: PhoneNetwork): Promise<string | { readonly problem: string }> {
  const status = await network.status();
  if (status.state !== "ready") return { problem: phoneNotReady(status) };
  return engine.turnOnPhone();
}

// Running apps keep the objects they started with, so a fix to how Mayfly runs apps reaches them only once they run again.
async function runAgainIfUpdated(path: string, version: string, controller: (message: FromUi) => Promise<void>): Promise<void> {
  if (((await readJson(path)) as { version?: string } | undefined)?.version === version) return;
  await controller({ type: "updated" });
  await writeJson(path, { version });
}

interface Services {
  readonly engine: Engine;
  readonly secrets: SecretsFile;
  readonly settings: SettingsFile;
  readonly local: LocalModels;
  readonly phoneNetwork: PhoneNetwork;
  readonly pond: PondPorts;
  readonly page: { start(): Promise<void> };
  /** The page's server, which tells the device that asked what's for it alone. */
  readonly tell: () => PhoneServer | undefined;
}

async function controllerPorts({ engine, secrets, settings, local, phoneNetwork, page, pond, tell }: Services, post: ControllerPorts["post"], folder: string): Promise<ControllerPorts> {
  const icon = await readFile(join(folder, "icon.png"));
  return {
    engine,
    post,
    // The devices hear how work ended in the conversation. A Pond has no screen to notify.
    notify: () => undefined,
    openExternal: async (url) => tell()?.tell({ type: "open-url", url }),
    copy: async (text) => tell()?.tell({ type: "copy-text", text }),
    saveFile: async (name, contents) => (tell()?.tell({ type: "download", name, contents }) === true ? name : undefined),
    doctor: (told) =>
      examine(
        {
          podman: versions,
          runtimeReady: () => imageExists(RUNTIME_IMAGE),
          signIn: async () => (await engine.health()).find((service) => service.kind === "sign-in")?.containers.map((container) => container.state) ?? [],
          models: () => Promise.all(settings.models().models.map((setting) => probe(setting, secrets.keys, local))),
          phoneHost: () => engine.phoneAccess(),
          phoneNetwork: () => phoneNetwork.status(),
          strayVolumes: () => engine.strayVolumes(),
          place: "pond",
        },
        told,
      ),
    settings: {
      models: settings.models,
      saveModels: settings.saveModels,
      developer: settings.developer,
      saveDeveloper: settings.saveDeveloper,
      autostart: () => true,
      saveAutostart: async () => undefined,
      phoneCreation: () => true,
      savePhoneCreation: async () => undefined,
    },
    // Served from the start, and never stopped: it's the only way in.
    phonePage: { start: () => page.start(), stop: async () => undefined },
    keys: secrets.keys,
    hostedModels,
    local,
    mail: { ...secrets.mail, verify, send: (account, message) => send(account, { ...message, images: [{ ...LOGO, content: icon }] }) },
    place: "pond",
    showRecoveryCode: async (code) => tell()?.tell({ type: "recovery-code", code }),
    pond,
  };
}

interface SettingsFile {
  models(): Models;
  saveModels(models: Models): Promise<void>;
  developer(): boolean;
  saveDeveloper(on: boolean): Promise<void>;
  /** Brings back the choices a backup holds, in place of a new Pond's. */
  restore(kept: unknown): Promise<void>;
}

/** The owner's choices, in a file beside the state, and in memory so the page always has them at hand. */
async function settingsFile(path: string): Promise<SettingsFile> {
  let saved = ((await readJson(path)) as { models?: Models; developer?: boolean } | undefined) ?? {};
  const save = async (next: typeof saved): Promise<void> => {
    saved = next;
    await writeJson(path, next);
  };
  return {
    models: () => saved.models ?? FIRST_MODELS,
    saveModels: (models) => save({ ...saved, models }),
    developer: () => saved.developer ?? false,
    saveDeveloper: (on) => save({ ...saved, developer: on }),
    restore: (kept) => save({ ...saved, ...(kept as typeof saved | undefined) }),
  };
}
