import { spawn } from "node:child_process";
import { posix, win32 } from "node:path";
import { PortTaken } from "../../engine/ports.ts";

// Where Podman's installers put it. A process started before Podman was installed, such as Podman Desktop
// on first run, has none of these on its PATH. Podman Desktop looks in the same places.
const INSTALL_DIRS: Partial<Record<NodeJS.Platform, (env: NodeJS.ProcessEnv) => readonly string[]>> = {
  // For everyone, or, installed without admin rights, for this user alone.
  win32: (env) => ["C:\\Program Files\\RedHat\\Podman", ...(env.LOCALAPPDATA === undefined ? [] : [win32.join(env.LOCALAPPDATA, "Programs", "Podman")])],
  darwin: () => ["/opt/podman/bin", "/usr/local/bin", "/opt/homebrew/bin", "/opt/local/bin"],
};

// Long enough to pull an image over a slow connection. A Podman that stops answering would otherwise hold up Mayfly's work for good.
const TIMEOUT_MS = 10 * 60_000;

export interface Result {
  /** null when Podman was stopped for taking too long. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** What to watch a run of podman with: each line it prints as it comes, and a signal that stops it. */
export interface Watch {
  readonly line?: (line: string) => void;
  readonly signal?: AbortSignal;
}

/** Runs podman and reports how it went, without throwing, unless a signal stops it. */
export function run(args: readonly string[], input = "", timeoutMs = TIMEOUT_MS, { line, signal: stop }: Watch = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const env = withInstallDirs(process.env, process.platform);
    const child = spawn("podman", args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, killSignal: "SIGKILL", ...(stop === undefined ? {} : { signal: stop }) });
    let stdout = "";
    let stderr = "";
    // Decoded as a stream, so a character split across two chunks stays whole.
    let partial = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (line === undefined) return;
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      lines.forEach(line);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    // Killed outright: Podman passes a gentler signal on to the container, which may never act on it.
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? notFound() : error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: signal === null ? code : null, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

/** Runs podman and returns what it printed, or throws with its error. */
export async function podman(args: readonly string[], input = "", timeoutMs = TIMEOUT_MS): Promise<string> {
  const { code, stdout, stderr } = await run(args, input, timeoutMs);
  if (code === null) throw new Error("Podman stopped answering so restart it and try again");
  if (code !== 0) throw failure(args, stderr);
  return stdout;
}

/** Podman's error, said plainly when the person can fix it: a port on the host that another program holds. */
export function failure(args: readonly string[], stderr: string): Error {
  // Rootless Podman and the Podman machine's port forwarder both say "listen tcp <address>:<port>: bind: …".
  const port = /listen tcp\S* \S*:(\d+): bind:/.exec(stderr)?.[1];
  if (port !== undefined) return new PortTaken(Number(port));
  // On Windows and macOS, Podman runs containers in a machine it reaches over a socket.
  if (/Cannot connect to Podman|unable to connect to Podman socket/.test(stderr)) return new Error("Start the Podman machine in Podman Desktop's Dashboard and try again");
  return new Error(`podman ${args.join(" ")} failed: ${stderr.trim()}`);
}

/** The environment with Podman's install folders at the end of its PATH, whatever case the platform spells PATH in. */
export function withInstallDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const dirs = INSTALL_DIRS[platform]?.(env) ?? [];
  if (dirs.length === 0) return env;
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: [env[key], ...dirs].filter(Boolean).join((platform === "win32" ? win32 : posix).delimiter) };
}

function notFound(): Error {
  return new Error("Set up Podman in Podman Desktop's Dashboard and try again");
}
