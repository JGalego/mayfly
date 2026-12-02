// Puts an export of an app's records, read from stdin, in place of those in its data folder, to restore a backup: `data-import.ts <folder>`. It runs none of the app's code.
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { DATA_FILE, importStore } from "./store.ts";

const [folder] = process.argv.slice(2);
if (folder === undefined) throw new Error("Usage: data-import.ts <folder>");
await importStore(join(folder, basename(DATA_FILE)), createInterface({ input: process.stdin, crlfDelay: Infinity }));
