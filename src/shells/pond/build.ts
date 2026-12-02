// Builds Mayfly for a Pond into pond/dist: one ES module with every dependency inside, which Node 24 runs as it is, and beside it
// the owner's page, the logo and the icon. Run with `npm run build:pond`.
import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { notices } from "../shared/notices.ts";
import { imagesFile } from "./images.ts";
import { ownerIndex } from "../shared/owner/owner-index.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shared = fileURLToPath(new URL("../shared/", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = `${root}pond/dist/`;
const media = `${out}media/`;
const { version } = JSON.parse(await readFile(`${root}extension/package.json`, "utf8")) as { version: string };

await rm(out, { recursive: true, force: true });

const pond = await build({
  entryPoints: [`${here}main.ts`],
  outfile: `${out}mayfly-pond.mjs`,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // The CommonJS packages bundled in, nodemailer among them, ask for Node's own modules with require.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  define: { MAYFLY_VERSION: JSON.stringify(version) },
  metafile: true,
});

const page = { bundle: true, platform: "browser", format: "iife", target: "es2022", metafile: true } as const;
const owner = await build({ ...page, entryPoints: { owner: `${shared}owner/owner.ts`, sw: `${shared}owner/sw.ts` }, outdir: `${media}owner` });

for (const folder of [media, `${media}owner/`]) {
  await mkdir(folder, { recursive: true });
  await copyFile(`${root}assets/logo.svg`, `${folder}logo.svg`);
  await copyFile(`${root}extension/icon.png`, `${folder}icon.png`);
}
await copyFile(`${shared}ui/ui.css`, `${media}owner/ui.css`);
for (const file of ["owner.css", "manifest.webmanifest"]) await copyFile(`${shared}owner/${file}`, `${media}owner/${file}`);
await writeFile(`${media}owner/index.html`, ownerIndex(await readFile(`${shared}ui/index.html`, "utf8"), await readFile(`${shared}owner/unpaired.html`, "utf8")));
// The images this Mayfly pins, for the Pond to pull before it switches to it.
await writeFile(`${out}images.json`, imagesFile());
await copyFile(`${root}LICENSE`, `${out}LICENSE`);
await writeFile(`${out}THIRD-PARTY-NOTICES.txt`, await notices(root, [pond.metafile, owner.metafile]));
