import { homedir } from "node:os";
import { join } from "node:path";

/** Where Mayfly keeps its state on a Pond: the folder systemd gives its unit, which survives updates and rollbacks under /var. */
export function dataFolder(env: NodeJS.ProcessEnv = process.env): string {
  return env.STATE_DIRECTORY ?? join(homedir(), ".local", "state", "mayfly");
}

/** The socket setup and the health check reach Mayfly on: in the folder systemd makes for the unit, which only its user and root can enter. */
export function controlSocket(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.RUNTIME_DIRECTORY ?? join(env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`, "mayfly"), "control.sock");
}
