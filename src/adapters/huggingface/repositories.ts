import { isModelPath, parseModelFile, parseRepo, type ModelFile } from "../../core/model-file.ts";
import { HUB } from "./addresses.ts";

/** What a repository offers Mayfly to run: its model files, smallest first, and the licence it is under, if it names one. */
export interface Repository {
  readonly license?: string;
  readonly files: readonly ModelFile[];
}

interface Info {
  readonly sha: string;
  readonly gated?: false | string;
  readonly cardData?: { readonly license?: unknown };
}

/** An entry of a repository's tree. A file kept apart, as every large one is, says its size and checksum under lfs. */
interface Entry {
  readonly type: string;
  readonly path: string;
  readonly lfs?: { readonly oid: string; readonly size: number };
}

/** The model files in a public repository, each pinned to the commit it is at now. */
export async function modelsIn(repo: string, hub = HUB): Promise<Repository> {
  const name = parseRepo(repo);
  const { sha, gated, cardData } = (await ask(`${hub}/api/models/${name}`, name)) as Info;
  if (gated !== undefined && gated !== false) throw new Error("Mayfly downloads only models open to everyone");
  const entries = (await ask(`${hub}/api/models/${name}/tree/${encodeURIComponent(sha)}?recursive=true`, name)) as Entry[];
  const files = entries.flatMap((entry) => fileOf(name, sha, entry)).sort((a, b) => a.size - b.size);
  if (files.length === 0) throw new Error(`\`${name}\` has no GGUF file Mayfly can run`);
  return { files, ...(typeof cardData?.license === "string" ? { license: cardData.license } : {}) };
}

/** Where a file is downloaded from, at the commit it was pinned to. */
export function fileAddress({ repo, revision, path }: ModelFile, hub = HUB): string {
  return `${hub}/${repo}/resolve/${revision}/${path}`;
}

function fileOf(repo: string, revision: string, { type, path, lfs }: Entry): ModelFile[] {
  if (type !== "file" || lfs === undefined || !isModelPath(path)) return [];
  return [parseModelFile({ repo, revision, path, size: lfs.size, sha256: lfs.oid })];
}

async function ask(url: string, repo: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => {
    throw new Error("Mayfly can't reach Hugging Face");
  });
  if (response.ok) return response.json();
  await response.body?.cancel();
  // Without a token, it says the same of a repository that isn't there as of one that is private.
  if (response.status === 401 || response.status === 404) throw new Error(`Hugging Face has no open model called \`${repo}\``);
  throw new Error(`Hugging Face answered with an error (${response.status})`);
}
