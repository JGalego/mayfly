import { checkToken } from "../../adapters/huggingface/hosted.ts";
import { KeyNeeded, listModels, openAiCompatibleModel } from "../../adapters/openai-compatible/openai-compatible-model.ts";
import type { ModelProvider } from "../../engine/ports.ts";
import type { ModelProbe } from "./doctor.ts";
import { endpointOf, keyOf, labelOf, nameOf, providerOf, type ModelSetting } from "./settings.ts";

/** API keys, each kept for the endpoint it was given for, so changing the endpoint never sends a key somewhere it was not given for. */
export interface KeyStore {
  get(endpoint: string): Promise<string | undefined>;
  has(endpoint: string): Promise<boolean>;
  save(endpoint: string, key: string): Promise<void>;
  delete(endpoint: string): Promise<void>;
}

// The key is read on each call, so a newly saved one works without restarting anything.
export function configuredModel(setting: ModelSetting, keys: KeyStore): ModelProvider {
  return {
    name: labelOf(setting),
    called: nameOf(setting),
    provider: providerOf(setting),
    // Without a key when none is saved, as local providers often need none. One that does says so, and the person hears where to add it.
    async complete(system, messages, listener, signal) {
      const baseUrl = endpointOf(setting);
      const apiKey = await keys.get(baseUrl);
      try {
        return await openAiCompatibleModel({ baseUrl, ...(apiKey ? { apiKey } : {}), model: setting.model }).complete(system, messages, listener, signal);
      } catch (error) {
        if (error instanceof KeyNeeded) throw new Error(`\`${nameOf(setting)}\` needs ${keyOf(setting)} in Settings → Models`);
        throw error;
      }
    },
  };
}

/** A model the doctor can try: its key is checked by listing the provider's models, which costs nothing. */
export async function probe(setting: ModelSetting, keys: KeyStore): Promise<ModelProbe> {
  const baseUrl = endpointOf(setting);
  const apiKey = await keys.get(baseUrl);
  const list = (): Promise<string[]> => listModels({ baseUrl, ...(apiKey ? { apiKey } : {}) });
  if (setting.provider !== "huggingface") return { id: setting.id, model: setting.model, list };
  // A model may name who runs it after a colon, which the router's list doesn't.
  return { id: setting.id, model: setting.model.replace(/:.*/, ""), list: () => checkToken(apiKey).then(list) };
}
