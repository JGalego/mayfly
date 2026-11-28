import type { AppView } from "../../../engine/engine.ts";
import type { Backup } from "../../../engine/state.ts";
import { nameChip } from "./chips.ts";
import { focusKeys, h } from "./dom.ts";
import { when } from "./format.ts";
import { icon } from "./icons.ts";

const CONFIRM_MS = 4000;

export interface DataActions {
  readonly exportData: () => void;
  readonly restore: (id: string) => void;
  /** Draws the tab again, as arming a button changes it. */
  readonly redraw: () => void;
}

// The button clicked once, by what it does and to which backup, waiting for the second click.
let armed: { readonly id: string; readonly timer: number } | undefined;

/** The Data tab: saving the app's records to a file, and the backups that put them back, newest first. Restoring waits for other work. */
export function dataView(app: AppView, idle: boolean, actions: DataActions): Node[] {
  const save = h("button", "secondary with-icon", icon("file"), "Export");
  save.type = "button";
  save.setAttribute("aria-label", `Save the data of ${app.name} as JSON`);
  save.addEventListener("click", actions.exportData);
  const backups = app.backups.toReversed();
  const list = backups.length === 0 ? h("p", "quiet", "Backups show here once a new version runs") : h("ul", "backup-list", ...backups.map((backup) => backupCard(backup, idle, actions)));
  return [h("div", "data-head", h("p", "quiet", "Restoring a backup keeps the records it replaces as a backup"), save), list];
}

function backupCard(backup: Backup, idle: boolean, actions: DataActions): HTMLElement {
  const key = `restore:${backup.id}`;
  const waiting = armed?.id === key;
  const restore = h("button", waiting ? "secondary destructive with-icon armed" : "secondary destructive with-icon", icon("undo"), waiting ? "Confirm restore" : "Restore");
  restore.type = "button";
  restore.disabled = !idle;
  restore.addEventListener("click", () => (waiting ? (disarm(), actions.restore(backup.id)) : arm(key, actions.redraw)));
  const facts = h("div", "backup-facts", h("span", "", nameChip(backup.id), " ", when(backup.at)), h("span", "quiet", ...before(backup)));
  return h("li", "backup-card", facts, focusKeys(restore, `restore:${backup.id}`));
}

/**
 * Under an undo the app's records didn't fit: going back with the backup from before the version it went back from, which they
 * fitted. It asks first, as the app's records change.
 */
export function undoOffer(backup: string, head: string, undo: () => void, redraw: () => void): HTMLElement {
  const key = `undo:${backup}`;
  const waiting = armed?.id === key;
  const go = h("button", waiting ? "secondary destructive with-icon armed" : "secondary destructive with-icon", icon("undo"), ...(waiting ? ["Confirm undo"] : ["Undo with backup ", nameChip(backup)]));
  go.type = "button";
  go.addEventListener("click", () => (waiting ? (disarm(), undo()) : arm(key, redraw)));
  return h("div", "undo-offer", h("p", "quiet", "It puts back the data from before version ", nameChip(head), " and keeps today's as a backup"), focusKeys(go, `undo:${backup}`));
}

/** The button clicked once that waits for the second click, for whoever draws it to know. */
export function armedBackup(): string | undefined {
  return armed?.id;
}

function arm(id: string, redraw: () => void): void {
  disarm();
  armed = { id, timer: window.setTimeout(() => (disarm(), redraw()), CONFIRM_MS) };
  redraw();
}

function before({ before: next }: Backup): (Node | string)[] {
  return "version" in next ? ["From before version ", nameChip(next.version)] : ["From before restoring ", nameChip(next.restore)];
}

function disarm(): void {
  if (armed !== undefined) window.clearTimeout(armed.timer);
  armed = undefined;
}
