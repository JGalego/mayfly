import type { ModelSetting } from "../settings.ts";

// The domains each provider's API answers on. An address on one of them, or under it, is that provider's.
const DOMAINS = {
  openai: ["openai.com"],
  huggingface: ["huggingface.co", "huggingface.cloud"],
  anthropic: ["anthropic.com"],
  azure: ["openai.azure.com", "services.ai.azure.com", "cognitiveservices.azure.com"],
  cerebras: ["cerebras.ai"],
  cohere: ["cohere.ai", "cohere.com"],
  deepinfra: ["deepinfra.com"],
  deepseek: ["deepseek.com"],
  fireworks: ["fireworks.ai"],
  gemini: ["generativelanguage.googleapis.com"],
  groq: ["groq.com"],
  mistral: ["mistral.ai"],
  moonshot: ["moonshot.ai", "moonshot.cn"],
  nvidia: ["api.nvidia.com"],
  ollama: ["ollama.com"],
  openrouter: ["openrouter.ai"],
  perplexity: ["perplexity.ai"],
  qwen: ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"],
  sambanova: ["sambanova.ai"],
  together: ["together.ai", "together.xyz"],
  xai: ["x.ai"],
} as const;

// Run at home, a server has no domain to tell it by: the port it takes unless told otherwise does.
const PORTS: Readonly<Record<string, Brand>> = { "11434": "ollama", "1234": "lmstudio" };

/** Whose logo a model shows: a provider's, or "other" for a server Mayfly can't tell. */
export type Brand = keyof typeof DOMAINS | "lmstudio" | "other";

export function brandOf({ provider, baseUrl }: Pick<ModelSetting, "provider" | "baseUrl">): Brand {
  if (provider === "openai") return "openai";
  if (provider !== "openai-compatible") return "huggingface";
  if (!URL.canParse(baseUrl)) return "other";
  const { hostname, port } = new URL(baseUrl);
  const known = (Object.keys(DOMAINS) as (keyof typeof DOMAINS)[]).find((brand) => DOMAINS[brand].some((domain) => hostname === domain || hostname.endsWith(`.${domain}`)));
  return known ?? PORTS[port] ?? "other";
}
