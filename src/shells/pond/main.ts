// Mayfly on a Pond, as the mayfly user's service runs it: the bundle beside its media folder, which the build puts there.
import { fileURLToPath } from "node:url";
import { startPond } from "./pond.ts";

declare const MAYFLY_VERSION: string | undefined;

const pond = await startPond({ folder: fileURLToPath(new URL("media/", import.meta.url)), version: typeof MAYFLY_VERSION === "string" ? MAYFLY_VERSION : "development" });
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void pond.stop().finally(() => process.exit(0)));
}
