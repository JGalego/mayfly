// What a Pond tells the owner of itself, and what they may ask of it: its lights, updating now, restarting and shutting down, and the
// shell, which they turn on with a public key and off again. Only a Pond has any of it.
import type { FromUi, ToUi } from "../messages.ts";
import type { BackupView, PondLight, PondView } from "../pond-status.ts";
import { alertsFailed, receiveAlerts, setUpAlerts, startAlerts } from "./alerts.ts";
import { nameChip, withChips } from "./chips.ts";
import { findingMark } from "./doctor-view.ts";
import { h } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";

type Post = (message: FromUi) => void;
type State = Extract<ToUi, { type: "state" }>;

// The Pond writes how it is doing every ten seconds.
const EVERY_MS = 10_000;
// A shell turned on or off takes the Pond's next report to show, and a few more seconds if it waits for the tailnet.
const WAIT_MS = 40_000;
const MARK: Readonly<Record<PondLight, "pass" | "warn" | "fail">> = { ok: "pass", wait: "warn", bad: "fail" };
const POWER: Readonly<Record<"restart" | "shutdown", { readonly title: string; readonly what: string; readonly go: string; readonly done: IconName }>> = {
  restart: { title: "Restart this Pond?", what: "Its apps stop for a minute and come back by themselves", go: "Restart", done: "refresh" },
  shutdown: { title: "Shut down this Pond?", what: "It stays off until you start it where it runs", go: "Shut down", done: "stop" },
};

/** What the Pond last said, or null when it has said nothing, or undefined before it was asked. */
let pond: PondView | null | undefined;
/** How the backups are doing, as the Pond last said. */
let backups: BackupView | null | undefined;
/** Whether a backup the owner asked for is under way, until the Pond says it ended. */
let backing = false;
/** The same for a restore, which only a Pond with no apps offers. */
let restoring = false;
let empty = false;
/** Whether the owner asked for the shell on or off, until the Pond's report agrees. */
let wanted: { readonly on: boolean; readonly at: number } | undefined;
let placed = false;

export function setUpPond(post: Post): void {
  setUpAlerts(post);
  const keys = element<HTMLTextAreaElement>("pond-shell-keys");
  element("pond-shell-form").addEventListener("submit", (event) => {
    event.preventDefault();
    wanted = { on: true, at: Date.now() };
    post({ type: "pond-shell", keys: keys.value });
    renderPond();
  });
  element("pond-shell-off").addEventListener("click", () => {
    wanted = { on: false, at: Date.now() };
    post({ type: "pond-shell-off" });
    renderPond();
  });
  element("pond-update").addEventListener("click", () => post({ type: "pond-update" }));
  element("backup-form").addEventListener("submit", (event) => {
    event.preventDefault();
    backing = true;
    post({ type: "pond-backup", settings: typed() });
    renderPond();
  });
  element("restore-backup").addEventListener("click", () => {
    if (!element<HTMLFormElement>("backup-form").reportValidity()) return;
    restoring = true;
    post({ type: "pond-backup-restore", settings: typed() });
    renderPond();
  });
  element("backup-now").addEventListener("click", () => {
    backing = true;
    post({ type: "pond-backup-now" });
    renderPond();
  });
  element("backup-off").addEventListener("click", () => post({ type: "pond-backup-off" }));
  for (const action of ["restart", "shutdown"] as const) element(`pond-${action}`).addEventListener("click", () => askPower(action, post));
  window.setInterval(() => document.visibilityState === "visible" && !element("pond").hidden && post({ type: "pond" }), EVERY_MS);
}

/** Shows the Pond's sections where Mayfly runs on one, and asks how it is doing the first time. */
export function renderPondPlace({ place, apps }: State, post: Post): void {
  empty = apps.length === 0;
  const onAPond = place === "pond";
  element("pond").hidden = !onAPond;
  element("pond-alerts").hidden = !onAPond;
  element("pond-shell").hidden = !onAPond;
  element("pond-backups").hidden = !onAPond;
  if (onAPond && !placed) {
    post({ type: "pond" });
    startAlerts();
  }
  placed = onAPond;
  if (onAPond) renderBackups();
}

/** The Pond answered how it is doing. */
export function receivePond(message: Extract<ToUi, { type: "pond" }>): void {
  pond = message.pond;
  backups = message.backup;
  backing = false;
  // A restore takes longer than the Pond's next report, which says whether it still runs.
  restoring &&= message.backup?.running === true;
  receiveAlerts(message.alerts);
  renderPond();
}

/** The Pond took the shell's keys, or let them go: the form clears, since a public key needs no keeping from view. */
export function savedShell(): void {
  element<HTMLTextAreaElement>("pond-shell-keys").value = "";
}

/** Something failed, which ends whatever the owner asked of the Pond: its buttons are theirs again. */
export function pondFailed(): void {
  wanted = undefined;
  backing = false;
  restoring = false;
  alertsFailed();
  renderPond();
}

/** The Pond kept where the backups go, or forgot it: what was typed goes from the page, the keys above all. */
export function savedBackup(): void {
  for (const id of ["backup-endpoint", "backup-bucket", "backup-access-key", "backup-secret-key", "backup-password"]) element<HTMLInputElement>(id).value = "";
}

function renderPond(): void {
  const shell = pond?.shell;
  const hasKeys = (shell?.keys.length ?? 0) > 0;
  if (wanted !== undefined && (wanted.on === hasKeys || Date.now() - wanted.at > WAIT_MS)) wanted = undefined;
  const waiting = wanted !== undefined;

  element("pond-checks").replaceChildren(...(pond === null || pond === undefined ? [h("li", "quiet", pond === null ? "The Pond has not said how it is doing" : "Asking the Pond…")] : pond.checks.map(({ name, light, text }) => h("li", `finding ${MARK[light]}`, findingMark(MARK[light]), h("div", "", h("p", "finding-name", name), h("p", "quiet", ...withChips(text)))))));
  element("pond-quiet").hidden = pond?.stale !== true;

  element("pond-shell-form").hidden = hasKeys && !waiting;
  element("pond-shell-on-view").hidden = !hasKeys;
  const turnOn = element<HTMLButtonElement>("pond-shell-on");
  turnOn.disabled = waiting && wanted?.on === true;
  turnOn.replaceChildren(icon("key"), waiting && wanted?.on === true ? "Turning on…" : "Turn on");
  const turnOff = element<HTMLButtonElement>("pond-shell-off");
  turnOff.disabled = waiting && wanted?.on === false;
  turnOff.replaceChildren(icon("close"), waiting && wanted?.on === false ? "Turning off…" : "Turn off");
  element("pond-shell-keys-list").replaceChildren(...(shell?.keys ?? []).map((key) => h("li", "model-card", h("div", "model-facts", h("p", "quiet", key)))));
  renderBackups();
  element("pond-shell-reach").replaceChildren(...(shell?.running !== true ? ["Waiting for the shell to start"] : reach(shell.command, pond?.host ?? null)));
}

/** How to reach the shell: as root for the whole Pond, or as mayfly, which runs the apps, to look after them without being root. */
function reach(command: string | null, host: string | null): (Node | string)[] {
  if (command === null || host === null) return ["Running"];
  return ["Connect with ", nameChip(command), " or for your apps alone with ", nameChip(`ssh mayfly@${host}`)];
}

function renderBackups(): void {
  const on = backups?.configured === true;
  element("backup-form").hidden = on;
  element("backup-on").hidden = !on;
  const save = element<HTMLButtonElement>("save-backup");
  save.disabled = backing || restoring;
  save.replaceChildren(icon("check"), backing ? "Backing up…" : "Save and back up");
  const restore = element<HTMLButtonElement>("restore-backup");
  restore.hidden = !empty;
  restore.disabled = backing || restoring;
  restore.replaceChildren(icon("refresh"), restoring ? "Restoring…" : "Restore from it");
  const now = element<HTMLButtonElement>("backup-now");
  now.disabled = backing || backups?.running === true;
  now.replaceChildren(icon("download"), backing || backups?.running === true ? "Backing up…" : "Back up now");
  const where = on && backups?.endpoint != null && backups.bucket != null ? ["To ", nameChip(backups.bucket), " at ", nameChip(backups.endpoint), " every night "] : [];
  const last = backups?.last;
  const how = last == null ? (on ? "and none yet" : "Not set up") : last.problem === null ? `and the last one was on ${new Date(last.at).toLocaleString()}` : `and the last one failed: ${last.problem}`;
  element("backup-state").replaceChildren(...where, how);
}

/** Asks before going ahead, since what the Pond does next takes its apps away for a while. */
function askPower(action: "restart" | "shutdown", post: Post): void {
  const { title, what, go, done } = POWER[action];
  const dialog = element<HTMLDialogElement>("power-dialog");
  element("power-title").textContent = title;
  element("power-what").textContent = what;
  element("confirm-power").replaceChildren(icon(done), go);
  dialog.returnValue = "";
  dialog.addEventListener("close", () => dialog.returnValue === "go" && post({ type: "pond-power", action }), { once: true });
  dialog.showModal();
}

/** The storage the owner typed, and what unlocks it. */
function typed() {
  return { endpoint: value("backup-endpoint"), bucket: value("backup-bucket"), accessKey: value("backup-access-key"), secretKey: value("backup-secret-key"), password: value("backup-password") };
}

function value(id: string): string {
  return element<HTMLInputElement>(id).value;
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
