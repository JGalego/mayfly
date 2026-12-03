import { fileName } from "../../../core/model-file.ts";
import type { Download, Offer } from "../local-models.ts";

// How much of a model is usually kept: small, and still close to the whole.
const USUAL = /Q4_K_M|Q4_0/i;

export interface Choice {
  readonly path: string;
  readonly words: string;
  /** Too big for this machine, so it can't be chosen. */
  readonly off: boolean;
}

/** Each file as the form lists it, and the one to start on: the one the model has, else the usual one, else the largest that fits. */
export function fileChoices(files: Offer["files"], had = ""): { readonly choices: readonly Choice[]; readonly chosen: string } {
  const choices = files.map(({ path, size, fits }) => ({ path, words: [fileName(path), sizeText(size), ...(fits ? [] : ["too big"])].join(" · "), off: !fits }));
  const fitting = files.filter((file) => file.fits);
  const chosen = fitting.find((file) => file.path === had) ?? fitting.find((file) => USUAL.test(file.path)) ?? fitting.at(-1);
  return { choices, chosen: chosen?.path ?? "" };
}

export function sizeText(bytes: number): string {
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

export function downloadText(download: Download): string {
  if ("problem" in download) return "Download failed";
  return `Downloading ${Math.min(Math.floor((download.received / download.total) * 100), 99)}%`;
}
