import type { ProviderView } from "../../../engine/providers.ts";
import type { FromUi } from "../messages.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";

type Post = (message: FromUi) => void;

const name = element<HTMLInputElement>("provider-name");
const issuer = element<HTMLInputElement>("provider-issuer");
const clientId = element<HTMLInputElement>("provider-client-id");
const clientSecret = element<HTMLInputElement>("provider-client-secret");

let adding = false;
/** A provider Mayfly is adding. The form closes once it's kept, and stays open, as typed, when it isn't. */
let saving = false;

/** Wires the Sign-in section of Settings → People to Mayfly. */
export function setUpProviders(post: Post, redraw: () => void): void {
  element("add-provider").addEventListener("click", () => {
    adding = true;
    redraw();
    name.focus();
  });
  element("cancel-provider").addEventListener("click", () => {
    adding = false;
    clear();
    redraw();
  });
  element("provider-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saving = true;
    post({ type: "add-provider", provider: { name: name.value, issuer: issuer.value, clientId: clientId.value, clientSecret: clientSecret.value } });
    redraw();
  });
}

/** Mayfly answered: with the provider kept, or with why it wasn't. */
export function savedProvider(kept: boolean): void {
  if (!saving) return;
  saving = false;
  if (!kept) return;
  adding = false;
  clear();
}

/** The providers people may sign in through, where they send people back to, and the way to add one. */
export function renderProviders({ providers, callback }: { readonly providers: readonly ProviderView[]; readonly callback: string }, post: Post): void {
  element("providers").replaceChildren(...providers.map((provider) => providerCard(provider, post)));
  element("providers").hidden = providers.length === 0;
  element("provider-callback").textContent = callback;
  element("provider-form").hidden = !adding;
  element("add-provider").hidden = adding;
  const save = element<HTMLButtonElement>("save-provider");
  save.disabled = saving;
  save.replaceChildren(icon("check"), saving ? "Adding…" : "Save");
}

function providerCard({ id, name: called, issuer: at }: ProviderView, post: Post): HTMLLIElement {
  const remove = h("button", "secondary destructive with-icon", icon("trash"), "Remove");
  remove.type = "button";
  remove.addEventListener("click", () => post({ type: "remove-provider", id }));
  return h("li", "model-card", h("div", "model-facts", h("p", "model-label", called), h("p", "quiet", at)), h("div", "model-actions", remove));
}

// The secret above all: it stays in the page no longer than it takes to send.
function clear(): void {
  for (const field of [name, issuer, clientId, clientSecret]) field.value = "";
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
