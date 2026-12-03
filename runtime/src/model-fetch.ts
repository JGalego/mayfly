// Downloads a model's file into a folder, telling how far it is as a line of JSON each second: `model-fetch.ts <url> <folder> <size> <sha256>`.
// It runs none of an app's code.
import { download } from "./model-download.ts";

const [url, folder, size, sha256] = process.argv.slice(2);
if (url === undefined || folder === undefined || size === undefined || sha256 === undefined) throw new Error("Usage: model-fetch.ts <url> <folder> <size> <sha256>");
let told = 0;
const tell = (received: number): void => {
  if (received < Number(size) && Date.now() - told < 1000) return;
  told = Date.now();
  console.log(JSON.stringify({ received }));
};
await download({ url, folder, size: Number(size), sha256 }, tell).catch((error: unknown) => {
  // The last line says why, in words Mayfly shows. A cause names what Node couldn't do, such as reach the server.
  const { message, cause } = error as Error;
  console.error(cause instanceof Error ? `${message}: ${cause.message}` : message);
  process.exit(1);
});
