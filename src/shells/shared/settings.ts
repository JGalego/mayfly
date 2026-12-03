import { ROUTER } from "../../adapters/huggingface/addresses.ts";

/** Who writes the apps: OpenAI, Hugging Face, or any other service that speaks OpenAI's API. */
export const PROVIDERS = { openai: "OpenAI", huggingface: "Hugging Face", "openai-compatible": "OpenAI-compatible" } as const;

export type Provider = keyof typeof PROVIDERS;

/** A model Mayfly can write apps with: who provides it, where, and its name there. */
export interface ModelSetting {
  readonly id: string;
  readonly provider: Provider;
  /** Used only by an OpenAI-compatible provider. The others' endpoints are fixed. */
  readonly baseUrl: string;
  readonly model: string;
  /** What the person calls it, if they named it. Versions and usage keep its label, which says what it is. */
  readonly name?: string;
}

/** Every model the person set up, and the one new apps use. */
export interface Models {
  readonly models: readonly ModelSetting[];
  readonly default: string;
}

const FIXED: Partial<Record<Provider, string>> = { openai: "https://api.openai.com/v1", huggingface: ROUTER };

const OPENAI: ModelSetting = { id: "openai", provider: "openai", baseUrl: "", model: "gpt-6.2-sol" };

/** What Mayfly starts with: OpenAI's gpt-6.2-sol. */
export const FIRST_MODELS: Models = { models: [OPENAI], default: OPENAI.id };

/** Where the model's requests go, and so the only place its API key is sent. */
export function endpointOf(setting: Pick<ModelSetting, "provider" | "baseUrl">): string {
  return FIXED[setting.provider] ?? setting.baseUrl;
}

/** The model as people know it: "OpenAI · gpt-6.2-sol", or with the server for another provider. */
export function labelOf(setting: ModelSetting): string {
  return `${providerOf(setting)} · ${setting.model}`;
}

/** What the page calls a model: the name the person gave it, or its label. */
export function nameOf(setting: ModelSetting): string {
  return setting.name ?? labelOf(setting);
}

/** Who provides a model: OpenAI, Hugging Face, or the server another provider runs on. */
export function providerOf({ provider, baseUrl }: Pick<ModelSetting, "provider" | "baseUrl">): string {
  if (provider !== "openai-compatible") return PROVIDERS[provider];
  return URL.canParse(baseUrl) ? new URL(baseUrl).host : baseUrl;
}

/** What a provider asks for, as it calls it. */
export function keyOf({ provider }: Pick<ModelSetting, "provider">): string {
  return provider === "huggingface" ? "a Hugging Face token" : "an API key";
}

/** The model with this id, or the default one. */
export function modelFor({ models, default: fallback }: Models, id: string | null): ModelSetting {
  return models.find((setting) => setting.id === id) ?? models.find((setting) => setting.id === fallback) ?? OPENAI;
}

export function isProvider(value: unknown): value is Provider {
  return typeof value === "string" && Object.hasOwn(PROVIDERS, value);
}
