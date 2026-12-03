import { randomUUID } from "node:crypto";
import { parseRepo } from "../../core/model-file.ts";
import type { LocalModels } from "./local-models.ts";
import type { ModelView } from "./messages.ts";
import { endpointOf, fileOf, isProvider, nameOf, type Models, type ModelSetting } from "./settings.ts";

const MAX_MODEL_NAME = 200;
const MAX_NAME = 40;

/** Where the models are kept, and the API keys, each for the endpoint it was given for. */
export interface ModelPorts {
  readonly settings: { models(): Models; saveModels(models: Models): Promise<void> };
  readonly keys: { has(endpoint: string): Promise<boolean>; save(endpoint: string, key: string): Promise<void>; delete(endpoint: string): Promise<void> };
  /** The models Mayfly runs itself. */
  readonly local: Pick<LocalModels, "pin" | "download" | "downloading" | "forget">;
}

/**
 * Adds a model, or changes one, and keeps its key if one came with it. One Mayfly runs itself comes with the path of the file chosen,
 * which Mayfly pins and downloads. Returns what is wrong with it, if anything.
 */
export async function saveModel(setting: ModelSetting, apiKey: string, { settings, keys, local }: ModelPorts, path?: string): Promise<string | undefined> {
  const cleaned = cleanedUp(setting);
  const current = settings.models();
  const wrong = problemWith(cleaned) ?? problemWithKey(apiKey);
  if (wrong !== undefined) return wrong;
  const pinned = cleaned.provider === "local" ? await withFile(cleaned, path, current.models, local) : cleaned;
  if (typeof pinned === "string") return pinned;
  const problem = nameTaken(pinned, current.models);
  if (problem !== undefined) return problem;
  const saved = { ...pinned, id: pinned.id === "" ? randomUUID() : pinned.id };
  const exists = current.models.some((model) => model.id === saved.id);
  const models = exists ? current.models.map((model) => (model.id === saved.id ? saved : model)) : [...current.models, saved];
  await settings.saveModels({ ...current, models });
  if (apiKey !== "" && saved.provider !== "local") await keys.save(endpointOf(saved), apiKey);
  await forgetUnusedKeys(current.models, models, keys);
  await forgetUnusedFiles(current.models, models, local);
  const file = fileOf(saved);
  if (file !== undefined) void local.download(file);
  return undefined;
}

/** The model with the file it runs: the one it has, when that is the one chosen, or the one chosen, pinned now. Or what stands in the way. */
async function withFile(setting: ModelSetting, path: string | undefined, models: readonly ModelSetting[], local: ModelPorts["local"]): Promise<ModelSetting | string> {
  const had = models.find((model) => model.id === setting.id && model.provider === "local" && model.model === setting.model)?.file;
  if (had !== undefined && (path === undefined || path === had.path)) return { ...setting, file: had };
  if (path === undefined) return "Choose a file to download";
  try {
    const { repo: _repo, ...file } = await local.pin(setting.model, path);
    return { ...setting, file };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Removes the files no model runs any more. */
async function forgetUnusedFiles(before: readonly ModelSetting[], after: readonly ModelSetting[], local: ModelPorts["local"]): Promise<void> {
  const used = new Set(after.map((model) => fileOf(model)?.sha256));
  const gone = new Map(before.flatMap((model) => fileOf(model) ?? []).filter((file) => !used.has(file.sha256)).map((file) => [file.sha256, file]));
  for (const file of gone.values()) await local.forget(file);
}

/** Downloads the files of the models Mayfly runs itself that aren't here, such as after a restore or a download cut short. */
export function downloadModels({ models }: Models, local: Pick<LocalModels, "download">): void {
  for (const file of models.flatMap((model) => fileOf(model) ?? [])) void local.download(file);
}

/** Forgets a model. Apps it wrote carry on with the default one. */
export async function removeModel(id: string, { settings, keys, local }: ModelPorts): Promise<string | undefined> {
  const current = settings.models();
  if (id === current.default) return "Make another model the default before removing this one";
  const models = current.models.filter((model) => model.id !== id);
  await settings.saveModels({ ...current, models });
  await forgetUnusedKeys(current.models, models, keys);
  await forgetUnusedFiles(current.models, models, local);
  return undefined;
}

/** Deletes the keys of endpoints no model uses any more, so one added there later doesn't use a key it wasn't given. */
async function forgetUnusedKeys(before: readonly ModelSetting[], after: readonly ModelSetting[], keys: ModelPorts["keys"]): Promise<void> {
  const used = new Set(after.map(endpointOf));
  for (const endpoint of new Set(before.map(endpointOf))) if (!used.has(endpoint)) await keys.delete(endpoint);
}

export async function makeDefault(id: string, { settings }: ModelPorts): Promise<void> {
  const current = settings.models();
  if (current.models.some((model) => model.id === id)) await settings.saveModels({ ...current, default: id });
}

/** The models as the page shows them: never a key, only whether one is saved. */
export async function modelViews({ settings, keys, local }: ModelPorts): Promise<ModelView[]> {
  return Promise.all(
    settings.models().models.map(async (model) => {
      const file = fileOf(model);
      const download = file === undefined ? undefined : local.downloading(file);
      return { ...model, label: nameOf(model), hasApiKey: file === undefined && (await keys.has(endpointOf(model))), ...(download === undefined ? {} : { download }) };
    }),
  );
}

// Settings come from the page, so they are checked for their shape before anything keeps them.
export function readModel(value: unknown): ModelSetting | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, provider, baseUrl, model, name } = value as Record<string, unknown>;
  const valid = typeof id === "string" && isProvider(provider) && typeof baseUrl === "string" && typeof model === "string" && (name === undefined || typeof name === "string");
  return valid ? { id, provider, baseUrl, model, ...(name === undefined ? {} : { name }) } : undefined;
}

// A blank name is no name: the model goes back to being called by its label.
function cleanedUp({ name, ...setting }: ModelSetting): ModelSetting {
  const trimmed = name?.trim() ?? "";
  return { ...setting, baseUrl: setting.baseUrl.trim(), model: setting.model.trim(), ...(trimmed === "" ? {} : { name: trimmed }) };
}

function problemWith({ provider, baseUrl, model, name }: ModelSetting): string | undefined {
  if (provider === "openai-compatible" && !isWebUrl(baseUrl)) return "Give the endpoint as a URL like `http://localhost:11434/v1`";
  if (model === "") return "Name the model to use";
  if (model.length > MAX_MODEL_NAME) return `Keep the model's name under ${MAX_MODEL_NAME} characters`;
  if (provider === "local" && !isRepo(model)) return "Name the repository such as `owner/model`";
  if (name !== undefined && name.length > MAX_NAME) return `Keep the name under ${MAX_NAME} characters`;
  return undefined;
}

// A key goes in a header, which takes only plain ASCII: a zero-width space or a curly quote from a copy would fail every call.
function problemWithKey(key: string): string | undefined {
  return /^[\x21-\x7e]*$/.test(key) ? undefined : "Paste the key again as it has a character no key has";
}

// /model finds a model by what the page calls it, so no two can share that.
function nameTaken(setting: ModelSetting, models: readonly ModelSetting[]): string | undefined {
  const wanted = nameOf(setting).toLowerCase();
  const other = models.find((model) => model.id !== setting.id && nameOf(model).toLowerCase() === wanted);
  return other === undefined ? undefined : `Another model is already called \`${nameOf(other)}\``;
}

function isRepo(text: string): boolean {
  try {
    return parseRepo(text) === text;
  } catch {
    return false;
  }
}

function isWebUrl(text: string): boolean {
  return URL.canParse(text) && ["http:", "https:"].includes(new URL(text).protocol);
}
