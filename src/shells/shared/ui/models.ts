import { fileName } from "../../../core/model-file.ts";
import type { ModelCheck } from "../doctor.ts";
import type { FromUi, ModelView, ToUi } from "../messages.ts";
import { endpointOf, isProvider, PROVIDERS, SUGGESTED, type Provider } from "../settings.ts";
import { findingMark } from "./doctor-view.ts";
import { focusKeys, h, keepTime } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";
import { downloadText, fileChoices, sizeText } from "./model-files.ts";

type State = Extract<ToUi, { type: "state" }>;
type Offered = Extract<ToUi, { type: "model-files" }>;

const provider = element<HTMLSelectElement>("provider");
const endpoint = element<HTMLInputElement>("endpoint");
const modelName = element<HTMLInputElement>("model-name");
const called = element<HTMLInputElement>("model-called");
const apiKey = element<HTMLInputElement>("api-key");
const runs = element<HTMLSelectElement>("runs");
const modelFile = element<HTMLSelectElement>("model-file");

/** The model the form edits: an id, "" for a new one, or undefined while the form is closed. */
let editing: string | undefined;
/** A save the extension has not answered yet. The form closes when it accepts, and stays open when it refuses. */
let saving = false;
/** Asks the extension for what the form needs as it is filled in. */
let ask = (_message: FromUi): void => {};
/** The repository whose files the form waits for or shows, and the path of the one the model being changed has. */
let wanted = { repo: "", path: "" };

/** Wires the Models section of Settings to the extension. */
export function setUpModels(post: (message: FromUi) => void, redraw: () => void): void {
  // A model run here is chosen as Hugging Face, and then where it runs.
  provider.replaceChildren(...Object.entries(PROVIDERS).filter(([value]) => value !== "local").map(([value, label]) => new Option(label, value)));
  element("suggested-models").replaceChildren(...SUGGESTED.map((repo) => new Option(repo, repo)));
  ask = post;
  for (const choice of [provider, runs]) {
    choice.addEventListener("change", () => {
      modelName.value = "";
      showProviderFields();
    });
  }
  modelName.addEventListener("change", askForFiles);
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
    const chosen = chosenProvider();
    if (editing === undefined || chosen === undefined) return;
    saving = true;
    const here = chosen === "local";
    // The key stays in the field until the save goes through, so a refused one can be tried again as it was.
    const model = { id: editing, provider: chosen, baseUrl: here ? "" : endpoint.value, model: modelName.value, name: called.value };
    post({ type: "save-model", model, apiKey: here ? "" : apiKey.value, ...(here && modelFile.value !== "" ? { path: modelFile.value } : {}) });
  });
}

/** Opens the form on a model, or on a new one. */
export function openForm(model: ModelView | undefined): void {
  editing = model?.id ?? "";
  const here = model?.provider === "local";
  provider.value = here ? "huggingface" : (model?.provider ?? "openai");
  runs.value = here ? "local" : "huggingface";
  wanted = { repo: "", path: model?.file?.path ?? "" };
  endpoint.value = model?.baseUrl ?? "";
  modelName.value = model?.model ?? "";
  called.value = model?.name ?? "";
  apiKey.value = "";
  apiKey.placeholder = model?.hasApiKey === true ? "Leave blank to keep the saved key" : "";
  element("model-form-title").textContent = model === undefined ? "Add a model" : `Change ${model.label}`;
  showProviderFields();
}

/** The files of the repository the form asked for, to choose from. Those of one typed over since are of no use. */
export function offerFiles({ repo, license, files }: Offered): void {
  if (repo !== wanted.repo) return;
  const { choices, chosen } = fileChoices(files, wanted.path);
  modelFile.replaceChildren(...choices.map(({ path, words, off }) => Object.assign(new Option(words, path), { disabled: off })));
  modelFile.value = chosen;
  const licence = license === undefined ? "It names no licence" : `Licence: ${license}`;
  fileHint(chosen === "" ? "Nothing here fits this machine's memory" : licence);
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
  const card = (model: ModelView): HTMLLIElement => modelCard(model, model.id === state.defaultModel, model.provider === "local" ? hereCheck(model) : keyCheck(model, checks), post, redraw);
  element("model-list").replaceChildren(...state.models.map(card));
  element("model-form").hidden = editing === undefined;
  element("add-model").hidden = editing !== undefined;
}

function modelCard(model: ModelView, isDefault: boolean, check: HTMLElement[], post: (message: FromUi) => void, redraw: () => void): HTMLLIElement {
  const here = model.provider === "local";
  const where = here ? "huggingface.co" : hostOf(endpointOf(model));
  const name = h("p", "model-label", h("span", "model-title", model.name ?? model.model), ...(isDefault ? [h("span", "badge", "Default")] : []));
  name.title = model.label;
  // A name hides which model it is, so the facts say.
  const file = model.file;
  const said = file === undefined ? [...(model.name === undefined ? [] : [model.model]), where] : [fileName(file.path), sizeText(file.size)];
  const facts = h("p", "quiet model-where", said.join(" · "));
  facts.title = file?.path ?? (model.provider === "openai-compatible" ? model.baseUrl : where);
  const failed = model.download !== undefined && "problem" in model.download;
  const actions = [
    ...(failed ? [button("download", "Download", () => post({ type: "fetch-model", id: model.id }))] : []),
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

// A model run here says how its download goes, which the state keeps, and needs no key tried.
function hereCheck({ download }: ModelView): HTMLElement[] {
  if (download === undefined) return [h("p", "model-check pass", findingMark("pass"), "Ready")];
  if (!("problem" in download)) return [h("p", "model-check quiet", keepTime(h("span", "finding-mark spinner")), downloadText(download))];
  const failed = h("p", "model-check fail", findingMark("fail"), downloadText(download));
  failed.title = download.problem;
  return [failed];
}

function button(name: IconName, label: string, act: () => void, destructive = false): HTMLButtonElement {
  const control = h("button", destructive ? "secondary destructive with-icon" : "secondary with-icon", icon(name), label);
  control.type = "button";
  control.addEventListener("click", act);
  return control;
}

/** The provider the form is filled in for: a Hugging Face model that runs here is Mayfly's own. */
function chosenProvider(): Provider | undefined {
  const chosen = provider.value === "huggingface" ? runs.value : provider.value;
  return isProvider(chosen) ? chosen : undefined;
}

// The model field of each provider: what it suggests, an example, and what to type.
const MODEL_FIELD: Record<Provider, { readonly list: string; readonly example: string; readonly hint: string }> = {
  openai: { list: "", example: "gpt-6.2-sol", hint: "As the provider lists it" },
  "openai-compatible": { list: "", example: "gpt-6.2-sol", hint: "As the provider lists it" },
  huggingface: { list: "offered-models", example: "Qwen/Qwen3.5-9B", hint: "Type to search the models Hugging Face hosts" },
  local: { list: "suggested-models", example: SUGGESTED[0], hint: "A repository on Hugging Face with GGUF files" },
};

function showProviderFields(): void {
  const chosen = chosenProvider() ?? "openai";
  const here = chosen === "local";
  show(".compatible-only", chosen === "openai-compatible");
  show(".hugging-only", provider.value === "huggingface");
  show(".local-only", here);
  show(".keyed-only", !here);
  endpoint.required = chosen === "openai-compatible";
  modelFile.required = here;
  const field = MODEL_FIELD[chosen];
  if (field.list === "") modelName.removeAttribute("list");
  else modelName.setAttribute("list", field.list);
  modelName.placeholder = field.example;
  element("model-name-hint").textContent = field.hint;
  element("api-key-label").textContent = chosen === "huggingface" ? "Hugging Face token" : "API key";
  element("runs-hint").textContent = here ? "Mayfly downloads the model and runs it in Podman" : "Requests go to Hugging Face and who it has run the model";
  if (chosen === "huggingface") ask({ type: "offered-models" });
  if (here) askForFiles();
}

// The files are the repository's to say, so the form asks once one is named.
function askForFiles(): void {
  if (chosenProvider() !== "local") return;
  const repo = modelName.value.trim();
  wanted = { repo, path: wanted.path };
  modelFile.replaceChildren();
  fileHint(repo === "" ? "Name a repository to see its files" : "Looking…");
  if (repo !== "") ask({ type: "model-files", repo });
}

/** The extension couldn't say what files the repository has: the error shows above, and the form stops saying it looks. */
export function noFiles(): void {
  if (modelFile.options.length === 0) fileHint("Name a repository to see its files");
}

function fileHint(words: string): void {
  element("model-file-hint").textContent = words;
}

function show(selector: string, shown: boolean): void {
  for (const field of document.querySelectorAll<HTMLElement>(selector)) field.hidden = !shown;
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
