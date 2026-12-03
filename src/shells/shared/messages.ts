import type { AppView, PhoneView, ServiceHealth, SignInView } from "../../engine/engine.ts";
import type { NewProvider } from "../../engine/providers.ts";
import type { ModelCall } from "../../engine/state.ts";
import type { Step } from "../../engine/step.ts";
import type { Usage } from "../../engine/usage.ts";
import type { Examination } from "./doctor.ts";
import type { Download, Offer } from "./local-models.ts";
import type { MailAccountView } from "./mail-account.ts";
import type { AlertsView, AlertSubscription, BackupInput, BackupView, PondView } from "./pond-status.ts";
import type { ModelSetting } from "./settings.ts";

/** A model as the page shows it: its settings, its name, whether its key is saved, never the key, and for one Mayfly runs itself, its download until it is here. */
export type ModelView = ModelSetting & { readonly label: string; readonly hasApiKey: boolean; readonly download?: Download };

/** A request in a conversation. An app of null starts a new app. */
export interface Work {
  readonly app: string | null;
  readonly request: string;
  /** For a new app, the model to write it, or the default one. */
  readonly model?: string;
  /** Files the person attached. */
  readonly files?: readonly Upload[];
}

/** A file on its way from the page: its name, type, and contents in base64. */
export interface Upload {
  readonly name: string;
  readonly type: string;
  readonly data: string;
}

/** A request Mayfly is working on, and what it has done so far. */
export interface Progress extends Work {
  /** Making a new app, changing one, answering a question about it, deploying one of its versions, saving a hand edit to it, renaming it, starting it again, removing it, or restoring a backup of its records. */
  readonly kind: "create" | "change" | "ask" | "deploy" | "save" | "rename" | "start" | "remove" | "restore";
  /** When Mayfly started on it, in milliseconds since the epoch. */
  readonly since: number;
  readonly steps: readonly Step[];
}

/** Something Mayfly did, kept for its activity log. */
export interface Activity {
  readonly at: number;
  readonly level: "info" | "error";
  readonly text: string;
}

/** An email Mayfly can send or draft for the owner: a welcome or a new password, with the password, or a shared app's link. */
export type MailAbout = { readonly about: "welcome" | "new-password"; readonly email: string } | { readonly about: "shared"; readonly email: string; readonly app: string };

/** What the page asks the extension to do. */
export type FromUi =
  | { readonly type: "ready" }
  | ({ readonly type: "send" } & Work)
  | { readonly type: "open"; readonly name: string }
  /** A link in a reply, which the extension opens only if it leads to a web page. */
  | { readonly type: "open-link"; readonly url: string }
  | { readonly type: "remove"; readonly name: string }
  | { readonly type: "copy"; readonly what: "email" | "password" }
  /** Shows a password in the page, for typing it on another device: the owner's, or that of the person named. */
  | { readonly type: "show-password"; readonly email?: string }
  /** With a model Mayfly is to run itself, the path of the file chosen. */
  | { readonly type: "save-model"; readonly model: ModelSetting; readonly apiKey: string; readonly path?: string }
  /** Tries again to download the file of a model Mayfly runs itself. */
  | { readonly type: "fetch-model"; readonly id: string }
  /** The files of a repository, to choose the one to run here. */
  | { readonly type: "model-files"; readonly repo: string }
  | { readonly type: "remove-model"; readonly id: string }
  /** The models Hugging Face hosts, for the form to choose from. */
  | { readonly type: "offered-models" }
  | { readonly type: "default-model"; readonly id: string }
  | { readonly type: "use-model"; readonly app: string; readonly model: string }
  | { readonly type: "star"; readonly app: string; readonly starred: boolean }
  | { readonly type: "owner-email"; readonly email: string }
  /** A new password for the owner, or for someone by email: random, or the one typed. */
  | { readonly type: "new-password"; readonly email?: string; readonly password?: string }
  | { readonly type: "add-person"; readonly email: string }
  | { readonly type: "remove-person"; readonly email: string }
  /** Sends an email from the owner's mail account, or without one, drafts it in their mail app for them to send. */
  | ({ readonly type: "email" } & MailAbout)
  /** The account Mayfly sends email from. A blank password keeps the saved one, for the same server and username. */
  | { readonly type: "save-mail"; readonly account: MailAccountView; readonly password: string }
  | { readonly type: "remove-mail" }
  /** Lets someone open an app, or no longer. */
  | { readonly type: "share"; readonly app: string; readonly email: string; readonly shared: boolean }
  /** A provider people may sign in through, as the owner registered Mayfly with it. */
  | { readonly type: "add-provider"; readonly provider: NewProvider }
  | { readonly type: "remove-provider"; readonly id: string }
  /** What the Pond says of itself, for Settings. Only a Pond has any. */
  | { readonly type: "pond" }
  /** Turns the owner's shell on with these public keys, one a line, or off. Only a Pond has one. */
  | { readonly type: "pond-shell"; readonly keys: string }
  | { readonly type: "pond-shell-off" }
  /** Updates the Pond now, in place of tonight. */
  | { readonly type: "pond-update" }
  | { readonly type: "pond-power"; readonly action: "restart" | "shutdown" }
  /** Where the Pond's backups go and what unlocks them, tried with a backup at once. */
  | { readonly type: "pond-backup"; readonly settings: BackupInput }
  | { readonly type: "pond-backup-now" }
  /** Brings the latest backup in the storage given onto a Pond with no apps. */
  | { readonly type: "pond-backup-restore"; readonly settings: BackupInput }
  | { readonly type: "pond-backup-off" }
  /** Sends the Pond's alerts to this browser, or to the address given no longer. */
  | { readonly type: "pond-alerts-on"; readonly subscription: AlertSubscription }
  | { readonly type: "pond-alerts-off"; readonly endpoint: string }
  | { readonly type: "developer"; readonly on: boolean }
  | { readonly type: "health" }
  | { readonly type: "ledger" }
  | { readonly type: "doctor" }
  | { readonly type: "activity" }
  | { readonly type: "logs"; readonly pod: string; readonly container: string }
  | { readonly type: "code"; readonly app: string; readonly version: string }
  | { readonly type: "ask"; readonly app: string; readonly question: string; readonly files?: readonly Upload[] }
  /** A file from an app's conversation, for the page to show. */
  | { readonly type: "attachment"; readonly app: string; readonly id: string }
  | { readonly type: "fix" | "retry" | "undo" | "start"; readonly app: string }
  | { readonly type: "autostart"; readonly on: boolean }
  /** Lets the phone open the apps through Tailscale, or no longer. */
  | { readonly type: "phone"; readonly on: boolean }
  /** Serves the phone page for making apps, or no longer, which forgets every paired phone. */
  | { readonly type: "phone-creation"; readonly on: boolean }
  /** Shows a one-time code for a phone to pair with, or on a Pond, an owner's device. */
  | { readonly type: "pair-phone"; readonly owner?: true }
  /** Makes a new recovery code, which only the device that asked sees, once. */
  | { readonly type: "recovery-code" }
  | { readonly type: "forget-phone"; readonly id: string }
  /** Whether the page has the focus, which it loses when Podman Desktop's window goes to the background. */
  | { readonly type: "focus"; readonly on: boolean }
  /** Sent by the extension, not the page, when Podman Desktop starts and the person wants stopped apps started. */
  | { readonly type: "start-stopped" }
  /** Stops the model's work under way. */
  | { readonly type: "stop" }
  /** Sent by the extension, not the page, the first time Podman answers after Mayfly updates. */
  | { readonly type: "updated" }
  | { readonly type: "rename"; readonly app: string; readonly name: string }
  | { readonly type: "deploy"; readonly app: string; readonly version: string }
  /** Undoes with a backup's records, which the conversation offers when the app's own don't fit the version before. */
  | { readonly type: "undo-with-backup"; readonly app: string; readonly id: string }
  /** Puts back the records of one of an app's backups. */
  | { readonly type: "restore"; readonly app: string; readonly id: string }
  /** Asks where to save an app's records, as JSON. */
  | { readonly type: "export-data"; readonly app: string }
  | { readonly type: "save"; readonly app: string; readonly from: string; readonly routes: string; readonly message: string };

/** A new recovery code, which the owner's device that asked shows once. */
export interface RecoveryCode {
  readonly type: "recovery-code";
  readonly code: string;
}

/** What only the device that asked hears, where the page runs in a browser: an address to open, text for its clipboard, a file to save, or a recovery code. */
export type ForAsker = { readonly type: "open-url"; readonly url: string } | { readonly type: "copy-text"; readonly text: string } | { readonly type: "download"; readonly name: string; readonly contents: string } | RecoveryCode;

/** What the extension tells the page. Never a secret, but for a password the person asks to see. */
export type ToUi =
  | {
      readonly type: "state";
      readonly apps: readonly AppView[];
      readonly owner: string;
      /** Everyone the owner can share apps with, by email. */
      readonly people: readonly string[];
      /** The providers people may sign in through, never with their secrets, and where they send people back to. */
      readonly signIn: SignInView;
      readonly models: readonly ModelView[];
      /** The model new apps use. */
      readonly defaultModel: string;
      readonly spent: Usage;
      readonly working: Progress | null;
      /** Whether to show what developers want: code, versions, history, health and logs. */
      readonly developer: boolean;
      /** Whether to start the apps Podman is not running when Podman Desktop starts. */
      readonly autostart: boolean;
      /** The computer's name the phone opens apps on, or null while phone access is off. */
      readonly phoneHost: string | null;
      /** What the private network last failed to do for the phone, until it does it. */
      readonly phoneTrouble: string | null;
      /** The account Mayfly sends email from, or null while it drafts emails in the owner's mail app. */
      readonly mail: MailAccountView | null;
      /** Whether the phone page is served, for making apps from a paired phone. */
      readonly phoneCreation: boolean;
      readonly phones: readonly PhoneView[];
      /** Where Mayfly runs: in Podman Desktop on the person's computer, or on a Pond, which they reach from their devices. */
      readonly place: "computer" | "pond";
      /** Whether the owner has a recovery code that works, which only a Pond has. */
      readonly recovery: boolean;
    }
  | { readonly type: "progress"; readonly working: Progress }
  | { readonly type: "created"; readonly name: string }
  /** An app's new name, so the page follows it. */
  | { readonly type: "renamed"; readonly from: string; readonly to: string }
  /** A file from an app's conversation: its name, type, and contents in base64. */
  | { readonly type: "attachment"; readonly app: string; readonly id: string; readonly name: string; readonly mediaType: string; readonly data: string }
  /** The version a hand edit was saved as, so the editor carries on from it. */
  | { readonly type: "saved"; readonly app: string; readonly version: string }
  | { readonly type: "health"; readonly services: readonly ServiceHealth[] }
  | { readonly type: "ledger"; readonly calls: readonly ModelCall[] }
  | ({ readonly type: "doctor" } & Examination)
  | { readonly type: "activity"; readonly entries: readonly Activity[] }
  | { readonly type: "logs"; readonly pod: string; readonly container: string; readonly lines: readonly string[] }
  | { readonly type: "offered-models"; readonly ids: readonly string[] }
  | ({ readonly type: "model-files" } & Offer)
  | { readonly type: "code"; readonly app: string; readonly version: string; readonly routes: string; readonly thinking: string }
  | { readonly type: "notice"; readonly text: string }
  /** A form's save went through, so the page can close it: until then it keeps what was typed. */
  | { readonly type: "form-saved"; readonly form: "model" | "mail" | "password" | "email" | "provider" | "shell" | "backup" }
  /** How the Pond is doing, or null when this Mayfly runs on a computer, or the Pond has not said. */
  | { readonly type: "pond"; readonly pond: PondView | null; readonly backup: BackupView | null; readonly alerts: AlertsView | null }
  /** The phone page's link with a pairing code, for the computer to show as a QR code until it expires. */
  | { readonly type: "pairing"; readonly url: string; readonly expires: number }
  /** Asks the owner whether to email someone about what just changed for them. */
  | ({ readonly type: "offer-email" } & MailAbout)
  /** A password the person asked to see: the owner's, or that of the person named. */
  | { readonly type: "password"; readonly password: string; readonly email?: string }
  | RecoveryCode
  /** Recorded when the app's conversation already says it, so the page need not. */
  | { readonly type: "error"; readonly text: string; readonly recorded?: true };
