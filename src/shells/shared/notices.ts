import type { Metafile } from "esbuild";
import { readdir, readFile } from "node:fs/promises";

// What is copied into this repo from others, and the file with the licence that came with it.
const COPIED: Readonly<Record<string, string>> = { "src/shells/shared/ui/brand-marks.ts": "src/shells/shared/ui/brand-marks.LICENSE" };

/** The licence of every package bundled in, and of what is copied in, since their licences ask for it to ship with their code. */
export async function notices(root: string, metafiles: readonly Metafile[]): Promise<string> {
  const packages = new Set<string>();
  const copied = new Set<string>();
  for (const { inputs } of metafiles) {
    for (const input of Object.keys(inputs)) {
      const licence = Object.entries(COPIED).find(([file]) => input.endsWith(file))?.[1];
      if (licence !== undefined) copied.add(licence);
      const name = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
      if (name !== undefined) packages.add(name);
    }
  }
  const texts = [];
  for (const name of [...packages].sort()) {
    const folder = `${root}node_modules/${name}`;
    const file = (await readdir(folder)).find((entry) => /^licen[cs]e/i.test(entry));
    if (file === undefined) throw new Error(`${name} is bundled in but has no licence file to ship with it`);
    texts.push(`${name}\n\n${(await readFile(`${folder}/${file}`, "utf8")).trim()}`);
  }
  for (const licence of copied) texts.push((await readFile(`${root}${licence}`, "utf8")).trim());
  return `${texts.join("\n\n---\n\n")}\n`;
}
