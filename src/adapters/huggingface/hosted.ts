import { KeyNeeded, listModels } from "../openai-compatible/openai-compatible-model.ts";
import { HUB, ROUTER } from "./addresses.ts";

/** The models the router runs, by repository. It lists them to anyone. */
export function hostedModels(): Promise<string[]> {
  return listModels({ baseUrl: ROUTER });
}

/** Throws unless Hugging Face knows this token. Its router lists its models to anyone, so listing them proves nothing. */
export async function checkToken(token: string | undefined, hub = HUB): Promise<void> {
  if (token === undefined) throw new KeyNeeded();
  const response = await fetch(`${hub}/api/whoami-v2`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }).catch(() => {
    throw new Error("Mayfly can't reach Hugging Face");
  });
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) throw new Error("Hugging Face refused the token");
  if (!response.ok) throw new Error(`Hugging Face answered with an error (${response.status})`);
}
