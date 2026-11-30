// The owner's recovery code, which a Pond has: whether there is one, a way to make a new one, and the code once, when it's made.
import type { FromUi, ToUi } from "../messages.ts";

type State = Extract<ToUi, { type: "state" }>;

export function setUpRecovery(post: (message: FromUi) => void): void {
  element("new-recovery-code").addEventListener("click", () => post({ type: "recovery-code" }));
  element("copy-recovery-code").addEventListener("click", () => void navigator.clipboard?.writeText(element("recovery-code-text").textContent ?? ""));
  // Gone from the page once it's closed: it shows only once.
  element<HTMLDialogElement>("recovery-dialog").addEventListener("close", () => (element("recovery-code-text").textContent = ""));
}

export function renderRecovery({ place, recovery }: State): void {
  element("recovery").hidden = place !== "pond";
  element("recovery-hint").textContent = recovery ? "Pairs a device of yours when every other is gone and a new one replaces it" : "Make one to get back in when every device of yours is gone";
  const button = element("new-recovery-code");
  const words = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
  if (words !== undefined) words.textContent = recovery ? "New recovery code" : "Make a recovery code";
}

export function showRecoveryCode(code: string): void {
  element("recovery-code-text").textContent = code;
  const dialog = element<HTMLDialogElement>("recovery-dialog");
  if (!dialog.open) dialog.showModal();
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
