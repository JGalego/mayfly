import { randomBytes } from "node:crypto";
import { MODEL_FETCH } from "../../core/contract.ts";
import { LOOPBACK } from "../../core/hardening.ts";
import { toKubeYaml } from "../../core/kube-yaml.ts";
import { fitsOn, memorySpare, modelVolumeName, type ModelFile } from "../../core/model-file.ts";
import { buildModelKey, buildModelPod, MODEL_CONTAINER, MODEL_POD, MODEL_SERVER_IMAGE } from "../../core/model-pod.ts";
import { PortTaken, type ModelHost, type Served } from "../../engine/ports.ts";
import { podman, run } from "./cli.ts";
import { imageExists, removeVolume } from "./podman.ts";

// Where Mayfly asks the model, or the next one free: below the ports its own page takes, and so below every app's.
const FIRST_PORT = 18080;
const PORTS = 10;
const FOLDER = "/models";
// A large model over a slow line, and then onto a slow disk.
const DOWNLOAD_MS = 24 * 60 * 60_000;
// Longer than a large model takes to load from a slow disk.
const LOAD_MS = 10 * 60_000;
const LOOK_MS = 1000;
// A server that stops this often as it starts won't start.
const GIVEN_UP = 2;
const CONTAINER = `${MODEL_POD}-${MODEL_CONTAINER}`;

/** Models kept on Podman volumes, downloaded by the runtime image and run by llama.cpp's server. */
export function podmanModels(runtimeImage: string): ModelHost {
  let serving: (Served & { readonly sha256: string }) | undefined;
  // One thing at a time changes the server's pod.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(act: () => Promise<T>): Promise<T> => {
    const next = turn.then(act, act);
    turn = next.catch(() => undefined);
    return next;
  };
  const stop = async (): Promise<void> => {
    serving = undefined;
    await podman(["pod", "rm", "--force", "--ignore", MODEL_POD]);
  };
  return {
    fetch: (file, url, tell, signal) => fetchModel(runtimeImage, file, url, tell, signal),
    serve: (file, signal) =>
      inTurn(async () => {
        if (serving?.sha256 === file.sha256 && (await isUp(serving.baseUrl))) return serving;
        await stop();
        try {
          const served = await start(file);
          await untilReady(served.baseUrl, signal);
          return (serving = { ...served, sha256: file.sha256 });
        } catch (error) {
          await stop();
          throw error;
        }
      }),
    forget: (file) =>
      inTurn(async () => {
        await run(["rm", "--force", fetcher(file)]);
        if (await runs(file)) await stop();
        await removeVolume(modelVolumeName(file));
      }),
    memory: async () => (await machine()).memory,
  };
}

async function fetchModel(image: string, file: ModelFile, url: string, tell: (received: number) => void, signal: AbortSignal): Promise<void> {
  // First, so a model that is ready can run with no internet.
  if (!(await imageExists(MODEL_SERVER_IMAGE))) await run(["pull", "--quiet", MODEL_SERVER_IMAGE], "", DOWNLOAD_MS, { signal }).then(succeeded);
  const name = fetcher(file);
  const args = [
    "run", "--rm", "--replace", "--name", name,
    "--read-only", "--user", "65534:65534", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "256m", "--pids-limit", "128",
    "--volume", `${modelVolumeName(file)}:${FOLDER}:U`,
    "--entrypoint", JSON.stringify(MODEL_FETCH),
    image, url, FOLDER, String(file.size), file.sha256,
  ];
  try {
    succeeded(await run(args, "", DOWNLOAD_MS, { signal, line: (line) => progressIn(line, tell) }));
  } finally {
    // Stopping the command leaves its container running, in a Podman machine above all.
    if (signal.aborted) await run(["rm", "--force", name]);
  }
}

// What went wrong is the last thing said.
function succeeded({ code, stderr }: { readonly code: number | null; readonly stderr: string }): void {
  if (code !== 0) throw new Error(stderr.trim().split("\n").at(-1) || "The download stopped");
}

function progressIn(line: string, tell: (received: number) => void): void {
  const received = /^\{"received":(\d+)\}$/.exec(line)?.[1];
  if (received !== undefined) tell(Number(received));
}

function fetcher(file: ModelFile): string {
  return `${modelVolumeName(file)}-fetch`;
}

async function start(file: ModelFile): Promise<Served> {
  const { memory, cpus } = await machine();
  if (!fitsOn(file.size, memory)) throw new Error(`\`${file.path}\` is too big for this machine's memory`);
  const apiKey = randomBytes(24).toString("hex");
  for (let port = FIRST_PORT; ; port++) {
    const objects = [buildModelKey(apiKey), buildModelPod({ file, hostPort: port, memory: memorySpare(memory), cpus })];
    try {
      // Not on the apps' network, so no app can reach the model.
      await podman(["kube", "play", "--replace", "-"], toKubeYaml(objects));
      return { baseUrl: `http://${LOOPBACK}:${port}/v1`, apiKey };
    } catch (error) {
      if (!(error instanceof PortTaken) || port >= FIRST_PORT + PORTS - 1) throw error;
    }
  }
}

async function untilReady(baseUrl: string, signal: AbortSignal | undefined): Promise<void> {
  const deadline = Date.now() + LOAD_MS;
  while (!(await isUp(baseUrl))) {
    signal?.throwIfAborted();
    const { stdout } = await run(["inspect", "--format", "{{.RestartCount}}", CONTAINER]);
    if (Number(stdout) >= GIVEN_UP) throw new Error(`The model didn't start: ${await lastWords()}`);
    if (Date.now() > deadline) throw new Error("The model took too long to load");
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
}

// It answers 503 while the model loads.
async function isUp(baseUrl: string): Promise<boolean> {
  return fetch(new URL("/health", baseUrl), { signal: AbortSignal.timeout(5000) }).then((response) => response.ok, () => false);
}

async function lastWords(): Promise<string> {
  const { stdout, stderr } = await run(["logs", "--tail", "20", CONTAINER]);
  const lines = `${stdout}\n${stderr}`.split("\n").filter(Boolean);
  return lines.findLast((line) => /error|fail/i.test(line)) ?? lines.at(-1) ?? "its server said nothing";
}

/** Whether the server's pod has this file's volume. */
async function runs(file: ModelFile): Promise<boolean> {
  return (await run(["ps", "--all", "--filter", `volume=${modelVolumeName(file)}`, "--format", "{{.Names}}"])).stdout.split("\n").includes(CONTAINER);
}

/** The machine Podman runs containers on, which on Windows and macOS is its own. */
async function machine(): Promise<{ memory: number; cpus: number }> {
  const [memory, cpus] = (await podman(["info", "--format", "{{.Host.MemTotal}} {{.Host.CPUs}}"])).trim().split(" ").map(Number);
  if (!memory || !cpus) throw new Error("Podman didn't say how much memory it has");
  return { memory, cpus };
}
