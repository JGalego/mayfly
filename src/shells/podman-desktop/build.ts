// Builds the Podman Desktop extension into extension/ the way Podman Desktop loads it: one CommonJS
// file with every dependency inside, and the page's files in media/. Run with `npm run build:extension`.
import { build } from "esbuild";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { notices } from "../shared/notices.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
// The pages both shells serve.
const shared = fileURLToPath(new URL("../shared/", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = `${root}extension/`;

await rm(`${out}dist`, { recursive: true, force: true });
await rm(`${out}media`, { recursive: true, force: true });

const extension = await build({
  entryPoints: [`${here}extension.ts`],
  outfile: `${out}dist/extension.js`,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  // Podman Desktop provides the API module at run time.
  external: ["@podman-desktop/api"],
  metafile: true,
});

const page = await build({
  entryPoints: [`${shared}ui/ui.ts`],
  outfile: `${out}media/ui.js`,
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  metafile: true,
});

// The phone's page, which the extension serves on loopback: its own folder, with the tab's styles and the Mayfly icon.
const phone = await build({
  entryPoints: { phone: `${shared}phone/phone.ts`, sw: `${shared}phone/sw.ts` },
  outdir: `${out}media/phone`,
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  metafile: true,
});

await mkdir(`${out}media`, { recursive: true });
for (const file of ["index.html", "ui.css"]) await copyFile(`${shared}ui/${file}`, `${out}media/${file}`);
await copyFile(`${root}assets/logo.svg`, `${out}media/logo.svg`);
for (const file of ["index.html", "phone.css", "manifest.webmanifest"]) await copyFile(`${shared}phone/${file}`, `${out}media/phone/${file}`);
await copyFile(`${shared}ui/ui.css`, `${out}media/phone/ui.css`);
await copyFile(`${root}assets/logo.svg`, `${out}media/phone/logo.svg`);
await copyFile(`${out}icon.png`, `${out}media/phone/icon.png`);
await copyFile(`${root}LICENSE`, `${out}dist/LICENSE`);
await writeFile(`${out}dist/THIRD-PARTY-NOTICES.txt`, await notices(root, [extension.metafile, page.metafile, phone.metafile]));
