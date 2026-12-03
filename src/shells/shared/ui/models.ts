import type { ModelCheck } from "../doctor.ts";
import type { FromUi, ModelView, ToUi } from "../messages.ts";
import { endpointOf, isProvider, PROVIDERS } from "../settings.ts";
import { findingMark } from "./doctor-view.ts";
import { focusKeys, h, keepTime } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";

type State = Extract<ToUi, { type: "state" }>;

const provider = element<HTMLSelectElement>("provider");
const endpoint = element<HTMLInputElement>("endpoint");
const modelName = element<HTMLInputElement>("model-name");
const called = element<HTMLInputElement>("model-called");
const apiKey = element<HTMLInputElement>("api-key");

/** The model the form edits: an id, "" for a new one, or undefined while the form is closed. */
let editing: string | undefined;
/** A save the extension has not answered yet. The form closes when it accepts, and stays open when it refuses. */
let saving = false;
/** Asks for the models Hugging Face hosts, once the form wants them. */
let askForOffered = (): void => {};

/** Wires the Models section of Settings to the extension. */
export function setUpModels(post: (message: FromUi) => void, redraw: () => void): void {
  provider.replaceChildren(...Object.entries(PROVIDERS).map(([value, label]) => new Option(label, value)));
  provider.addEventListener("change", () => {
    modelName.value = "";
    showProviderFields();
  });
  askForOffered = () => post({ type: "offered-models" });
  element("add-model").addEventListener("click", () => {
    openForm(undefined);
    redraw();
  });
  element("cancel-model").addEventListener("click", () => {
    editing = undefined;
    redraw();
  });
  element("model-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (editing === undefined || !isProvider(provider.value)) return;
    saving = true;
    // The key stays in the field until the save goes through, so a refused one can be tried again as it was.
    post({ type: "save-model", model: { id: editing, provider: provider.value, baseUrl: endpoint.value, model: modelName.value, name: called.value }, apiKey: apiKey.value });
  });
}

/** Opens the form on a model, or on a new one. */
export function openForm(model: ModelView | undefined): void {
  editing = model?.id ?? "";
  provider.value = model?.provider ?? "openai";
  endpoint.value = model?.baseUrl ?? "";
  modelName.value = model?.model ?? "";
  called.value = model?.name ?? "";
  apiKey.value = "";
  apiKey.placeholder = model?.hasApiKey === true ? "Leave blank to keep the saved key" : "";
  element("model-form-title").textContent = model === undefined ? "Add a model" : `Change ${model.label}`;
  showProviderFields();
}

/** The models Hugging Face hosts, which the model field suggests as the person types. */
export function offerModels(ids: readonly string[]): void {
  element("offered-models").replaceChildren(...ids.map((id) => new Option(id, id)));
}

/** The extension answered a save: with the new state when it kept the model, with an error when it did not. Says whether a save was kept. */
export function savedModel(kept: boolean): boolean {
  if (!saving) return false;
  saving = false;
  if (!kept) return false;
  editing = undefined;
  apiKey.value = "";
  return true;
}

/** Each model as a card, with how its key fared when the doctor tried it, or undefined while it tries. */
export function renderModels(state: State, checks: readonly ModelCheck[] | undefined, post: (message: FromUi) => void, redraw: () => void): void {
  const card = (model: ModelView): HTMLLIElement => modelCard(model, model.id === state.defaultModel, keyCheck(model, checks), post, redraw);
  element("model-list").replaceChildren(...state.models.map(card));
  element("model-form").hidden = editing === undefined;
  element("add-model").hidden = editing !== undefined;
}

function modelCard(model: ModelView, isDefault: boolean, check: HTMLElement[], post: (message: FromUi) => void, redraw: () => void): HTMLLIElement {
  const where = hostOf(endpointOf(model));
  const name = h("p", "model-label", h("span", "model-title", model.name ?? model.model), ...(isDefault ? [h("span", "badge", "Default")] : []));
  name.title = model.label;
  // A name hides which model it is, so the facts say.
  const facts = h("p", "quiet model-where", [...(model.name === undefined ? [] : [model.model]), where].join(" · "));
  facts.title = model.provider === "openai-compatible" ? model.baseUrl : where;
  const actions = [
    ...(isDefault ? [] : [button("star", "Make default", () => post({ type: "default-model", id: model.id }))]),
    button("pencil", "Change", () => {
      openForm(model);
      redraw();
    }),
    ...(isDefault ? [] : [button("trash", "Remove", () => post({ type: "remove-model", id: model.id }), true)]),
  ];
  return h("li", "model-card", monogram(where), h("div", "model-facts", name, facts, ...check), focusKeys(h("div", "model-actions", ...actions), `model:${model.id}`));
}

/** The provider's first letter on a tint of its own, so each provider looks the same wherever it shows. */
function monogram(host: string): HTMLElement {
  const word = host.replace(/^(api|www|router)\./, "").split(/[.:]/)[0] ?? host;
  const badge = h("span", "monogram", (word[0] ?? "?").toUpperCase());
  badge.setAttribute("aria-hidden", "true");
  badge.style.setProperty("--hue", String([...word].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7)));
  return badge;
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

// A word for how the model fared. Why, when it didn't, shows on hover.
const FARED: Record<ModelCheck["status"], string> = { pass: "Ready", warn: "Not listed", fail: "Not working" };

function keyCheck(model: ModelView, checks: readonly ModelCheck[] | undefined): HTMLElement[] {
  const check = checks?.find(({ id }) => id === model.id);
  if (check === undefined) return [h("p", "model-check quiet", keepTime(h("span", "finding-mark spinner")), "Checking…")];
  const fared = h("p", `model-check ${check.status}`, findingMark(check.status), FARED[check.status]);
  if (check.status !== "pass") fared.title = check.detail;
  return [fared];
}

function button(name: IconName, label: string, act: () => void, destructive = false): HTMLButtonElement {
  const control = h("button", destructive ? "secondary destructive with-icon" : "secondary with-icon", icon(name), label);
  control.type = "button";
  control.addEventListener("click", act);
  return control;
}

function showProviderFields(): void {
  const compatible = provider.value === "openai-compatible";
  for (const field of document.querySelectorAll<HTMLElement>(".compatible-only")) field.hidden = !compatible;
  endpoint.required = compatible;
  const hugging = provider.value === "huggingface";
  if (hugging) {
    modelName.setAttribute("list", "offered-models");
    askForOffered();
  } else modelName.removeAttribute("list");
  modelName.placeholder = hugging ? "Qwen/Qwen3.5-9B" : "gpt-6.2-sol";
  element("model-name-hint").textContent = hugging ? "Type to search the models Hugging Face hosts" : "As the provider lists it";
  element("api-key-label").textContent = hugging ? "Hugging Face token" : "API key";
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
