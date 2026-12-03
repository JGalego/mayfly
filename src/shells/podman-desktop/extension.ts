import * as api from "@podman-desktop/api";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { dexIdentity } from "../../adapters/dex/dex-identity.ts";
import { hostedModels } from "../../adapters/huggingface/hosted.ts";
import { readJson, writeJson } from "../../adapters/json-file/json-file.ts";
import { jsonFileStore } from "../../adapters/json-file/json-file-store.ts";
import { fileStore } from "../../adapters/files/file-store.ts";
import { podmanBuilder } from "../../adapters/podman/podman-builder.ts";
import { send, verify } from "../../adapters/smtp/smtp.ts";
import { imageExists, podmanDeployer, podmanObserver, versions } from "../../adapters/podman/podman.ts";
import { podmanData } from "../../adapters/podman/podman-data.ts";
import { tailscaleNetwork } from "../../adapters/tailscale/tailscale.ts";
import { createEngine, type Engine } from "../../engine/engine.ts";
import type { PhoneNetwork } from "../../engine/ports.ts";
import { createController, type ControllerPorts } from "../shared/controller.ts";
import { examine } from "../shared/doctor.ts";
import type { LocalModels } from "../shared/local-models.ts";
import type { MailAccount } from "../shared/mail-account.ts";
import { LOGO } from "../shared/mail-html.ts";
import { configuredModel, probe, type KeyStore } from "../shared/model-provider.ts";
import { downloadModels, type ModelPorts } from "../shared/model-settings.ts";
import { modelsHere } from "../shared/models-here.ts";
import { openPages } from "../shared/pages.ts";
import { phoneCreation, type PhoneCreation } from "../shared/phone-creation.ts";
import { pageFiles, startPhoneServer } from "../shared/phone-server.ts";
import { RUNTIME_IMAGE } from "../shared/runtime-image.ts";
import { FIRST_MODELS, isProvider, modelFor, type Models } from "../shared/settings.ts";

type Panel = ReturnType<typeof api.window.createWebviewPanel>;

export async function activate(context: api.ExtensionContext): Promise<void> {
  const keys = keyStore(context.secrets);
  const models = await modelStore(join(context.storagePath, "models.json"));
  const logo = await readFile(api.Uri.joinPath(context.extensionUri, "media", "logo.svg").fsPath, "utf8");
  const phoneNetwork = tailscaleNetwork();
  const local = modelsHere();
  const engine = createEngine({
    store: jsonFileStore(join(context.storagePath, "state.json")),
    deployer: podmanDeployer,
    observer: podmanObserver,
    identity: dexIdentity(logo),
    models: (id) => configuredModel(modelFor(models.models(), id), keys, local),
    builder: podmanBuilder(RUNTIME_IMAGE),
    data: podmanData(RUNTIME_IMAGE),
    files: fileStore(join(context.storagePath, "files")),
    phoneNetwork,
  });
  // One controller for every page, so work goes on when the tab closes, and each page shows it as it happens.
  const pages = openPages();
  let panel: Panel | undefined;
  // The phone page hands what a phone asks to the controller, which turns the page on and off.
  const phonePage = phoneCreation({
    startServer: (candidates) =>
      startPhoneServer(
        {
          handle: (message) => handle(message, "phone"),
          pages,
          phones: {
            async pair(code, name) {
              const token = await engine.pair(code, name);
              // Settings lists the phone at once, and stops showing the code it spent.
              void handle({ type: "ready" });
              return token;
            },
            // A phone, whatever it was paired as: on the computer, the owner has Mayfly's tab.
            device: async (token) => ((await engine.pairedPhone(token)) === null ? null : "phone"),
          },
          file: pageFiles(api.Uri.joinPath(context.extensionUri, "media", "phone").fsPath),
        },
        candidates,
      ),
    // Through the engine, which takes the page off the private network once it answers, if it doesn't now.
    network: { serve: (port, to) => engine.openDoor(port, to), stop: (port) => engine.closeDoor(port) },
  });
  // Frees the page's port when Podman Desktop closes or reloads Mayfly.
  context.subscriptions.push({ dispose: () => void phonePage.close() });
  const handle = createController(await controllerPorts(context, { engine, keys, models, local, phoneNetwork, phonePage }, pages.post, () => panel?.active === true));
  const show = async (): Promise<void> => {
    if (panel !== undefined) return panel.reveal();
    const opened = await openPanel(context);
    const close = pages.open((message) => opened.webview.postMessage(message));
    context.subscriptions.push(opened.webview.onDidReceiveMessage(handle));
    opened.onDidDispose(() => {
      close();
      panel = undefined;
    });
    panel = opened;
  };
  context.subscriptions.push(api.commands.registerCommand("mayfly.open", show));
  await show();
  if (settings().get<boolean>("phoneCreation") === true && (await engine.phoneAccess()) !== null) {
    phonePage.start().catch((error: unknown) => api.window.showNotification({ title: "Mayfly", body: `The phone page didn't start: ${error instanceof Error ? error.message : String(error)}`, type: "error" }));
  }
  // Before any work: what work cut short left can hold an app's port.
  whenPodmanAnswers(context, () => {
    downloadModels(models.models(), local);
    void engine.clearLeftovers().catch(() => undefined).then(() => startApps(context, handle));
  });
}

/** Runs the running apps again if Mayfly updated since they last ran, then starts the stopped ones if the person wants. */
async function startApps(context: api.ExtensionContext, handle: Handler): Promise<void> {
  await runAgainIfUpdated(context, handle);
  if (settings().get<boolean>("autostart") === true) await handle({ type: "start-stopped" });
}

// Running apps keep the objects they started with, so a fix to how Mayfly runs apps reaches them only once they run again.
async function runAgainIfUpdated(context: api.ExtensionContext, handle: Handler): Promise<void> {
  const ranWith = join(context.storagePath, "apps-ran-with.json");
  const { version } = (await readJson(api.Uri.joinPath(context.extensionUri, "package.json").fsPath)) as { version: string };
  if (((await readJson(ranWith)) as { version?: string } | undefined)?.version === version) return;
  await handle({ type: "updated" });
  await writeJson(ranWith, { version });
}

type Handler = ReturnType<typeof createController>;

/** Does something once Podman answers: now, or when Podman Desktop next reports a container connection started, as its machine boots. */
function whenPodmanAnswers(context: api.ExtensionContext, act: () => void): void {
  void versions().then((found) => {
    if (found?.server != null) return act();
    const listening = api.provider.onDidUpdateContainerConnection((event) => {
      if (event.status !== "started") return;
      listening.dispose();
      act();
    });
    context.subscriptions.push(listening);
  });
}

/** Mayfly's tab in Podman Desktop. */
async function openPanel(context: api.ExtensionContext): Promise<Panel> {
  const media = api.Uri.joinPath(context.extensionUri, "media");
  const panel = api.window.createWebviewPanel("mayfly", "Mayfly", { localResourceRoots: [media] });
  // The navigation bar shows this file by its path: the same logo as the page, sharp at any size.
  panel.iconPath = api.Uri.joinPath(media, "logo.svg");
  context.subscriptions.push(panel);
  panel.webview.html = await pageFor(panel.webview, media);
  return panel;
}

interface Services {
  readonly engine: Engine;
  readonly keys: KeyStore;
  readonly models: ModelStore;
  readonly local: LocalModels;
  readonly phoneNetwork: PhoneNetwork;
  readonly phonePage: PhoneCreation;
}

/** What the controller works with. Looking says whether the person has Mayfly's tab in front of them. */
async function controllerPorts(context: api.ExtensionContext, { engine, keys, models, local, phoneNetwork, phonePage }: Services, post: ControllerPorts["post"], looking: () => boolean): Promise<ControllerPorts> {
  const logo = await readFile(api.Uri.joinPath(context.extensionUri, "icon.png").fsPath);
  return {
    engine,
    post,
    // Only when the person is not looking at Mayfly, on another page or in another window: there, the conversation already says it.
    notify: ({ text, failed, seen }) => {
      if (!looking() || !seen) api.window.showNotification({ title: "Mayfly", body: text, type: failed ? "error" : "info" });
    },
    openExternal: (url) => api.env.openExternal(api.Uri.parse(url)),
    copy: (text) => api.env.clipboard.writeText(text),
    saveFile: async (name, contents) => {
      const chosen = await api.window.showSaveDialog({ defaultUri: api.Uri.file(join(homedir(), name)), saveLabel: "Save", filters: [{ name: "JSON", extensions: ["json"] }] });
      if (chosen === undefined) return undefined;
      await writeFile(chosen.fsPath, contents);
      return basename(chosen.fsPath);
    },
    doctor: (tell) =>
      examine(
        {
        podman: versions,
        runtimeReady: () => imageExists(RUNTIME_IMAGE),
        signIn: async () => (await engine.health()).find((service) => service.kind === "sign-in")?.containers.map((container) => container.state) ?? [],
        models: () => Promise.all(models.models().models.map((setting) => probe(setting, keys, local))),
        phoneHost: () => engine.phoneAccess(),
        phoneNetwork: () => phoneNetwork.status(),
        strayVolumes: () => engine.strayVolumes(),
        },
        tell,
      ),
    settings: {
      ...models,
      // Peek behind the curtain was developer mode's first name; whoever turned it on keeps it on.
      developer: () => settings().get<boolean>("developerMode") ?? settings().get<boolean>("peek") ?? false,
      saveDeveloper: (on) => settings().update("developerMode", on),
      autostart: () => settings().get<boolean>("autostart") ?? false,
      saveAutostart: (on) => settings().update("autostart", on),
      phoneCreation: () => settings().get<boolean>("phoneCreation") ?? false,
      savePhoneCreation: (on) => settings().update("phoneCreation", on),
    },
    phonePage,
    keys,
    hostedModels,
    local,
    mail: mailAccount(context.secrets, logo),
    place: "computer",
  };
}

/** The page from media/, with its files turned into webview URIs and its CSP allowing only them. */
async function pageFor(webview: api.Webview, media: api.Uri): Promise<string> {
  const page = await readFile(api.Uri.joinPath(media, "index.html").fsPath, "utf8");
  return page
    .replaceAll("{{cspSource}}", webview.cspSource)
    .replaceAll(/(src|href)="([\w.-]+)"/g, (_, attribute: string, file: string) => {
      return `${attribute}="${webview.asWebviewUri(api.Uri.joinPath(media, file)).toString()}"`;
    });
}

// Each key is stored under its endpoint.
function keyStore(secrets: api.SecretStorage): KeyStore {
  const secretFor = (endpoint: string): string => `mayfly.apiKey ${endpoint}`;
  return {
    get: (endpoint) => secrets.get(secretFor(endpoint)),
    has: async (endpoint) => Boolean(await secrets.get(secretFor(endpoint))),
    save: (endpoint, key) => secrets.store(secretFor(endpoint), key),
    delete: (endpoint) => secrets.delete(secretFor(endpoint)),
  };
}

const MAIL_ACCOUNT = "mayfly.mail";

// The account is kept whole in secret storage, so its password stays with the server it was given for.
function mailAccount(secrets: api.SecretStorage, logo: Uint8Array): ControllerPorts["mail"] {
  return {
    account: async () => {
      const saved = await secrets.get(MAIL_ACCOUNT);
      return saved === undefined ? undefined : (JSON.parse(saved) as MailAccount);
    },
    save: (account) => secrets.store(MAIL_ACCOUNT, JSON.stringify(account)),
    remove: () => secrets.delete(MAIL_ACCOUNT),
    verify,
    send: (account, message) => send(account, { ...message, images: [{ ...LOGO, content: logo }] }),
  };
}

type ModelStore = ModelPorts["settings"];

function settings(): api.Configuration {
  return api.configuration.getConfiguration("mayfly");
}

/** The models, kept in a file beside the state, and in memory so the page always has them at hand. */
async function modelStore(path: string): Promise<ModelStore> {
  let models = ((await readJson(path)) as Models | undefined) ?? modelsFromOldSettings();
  return {
    models: () => models,
    async saveModels(next) {
      models = next;
      await writeJson(path, next);
    },
  };
}

// The model someone chose before Mayfly kept a list of them, from Podman Desktop's settings, becomes the first.
function modelsFromOldSettings(): Models {
  const settings = api.configuration.getConfiguration("mayfly");
  const provider = settings.get<string>("model.provider");
  const model = settings.get<string>("model.name");
  if (!isProvider(provider) || !model) return FIRST_MODELS;
  return { models: [{ id: "first", provider, baseUrl: settings.get<string>("model.baseUrl") ?? "", model }], default: "first" };
}
