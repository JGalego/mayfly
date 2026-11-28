import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { APP_PORT, DATA_CHECK, DATA_DIR, HEALTH_CHECK, HOME_PAGE_TIMEOUT_MS, NODE } from "../../core/contract.ts";
import { dataProblem, type DataReport } from "../../core/data-fit.ts";
import { homePageProblem, type HomePage } from "../../core/home-page.ts";
import type { Builder, Trial } from "../../engine/ports.ts";
import { podman, run } from "./cli.ts";
import { copyData } from "./podman-data.ts";
import { SANDBOX } from "./sandbox.ts";

const STARTUP_TIMEOUT_MS = 15_000;
const POLL_MS = 500;
// With underscores, which no app's name has, so nothing of an app's is ever taken for a trial's.
const TRIAL = "mayfly_trial_";

// Who the trial says is signed in, the way the auth proxy would.
const TRIAL_USER = { "x-forwarded-user": "trial", "x-forwarded-email": "trial@mayfly.local", "x-forwarded-groups": "owner" };

/** Builds app images on the runtime image and tries them out, on local Podman. */
export function podmanBuilder(runtimeImage: string): Builder {
  return { build: (name, routes) => build(runtimeImage, name, routes), trial, forget, forgetTrials };
}

/** Where an app's images go, one tag per version's code. */
function repository(name: string): string {
  return `localhost/mayfly-app-${name}`;
}

async function build(runtimeImage: string, name: string, routes: string): Promise<string> {
  // Tagged by its code and the runtime under it, so the same routes give the same image, and a new runtime a new one, which is tried.
  const image = `${repository(name)}:${createHash("sha256").update(`${runtimeImage}\n`).update(routes).digest("hex").slice(0, 12)}`;
  const context = await mkdtemp(join(tmpdir(), "mayfly-build-"));
  try {
    await writeFile(join(context, "Containerfile"), `FROM ${runtimeImage}\nCOPY routes.ts /app/routes.ts\n`);
    await writeFile(join(context, "routes.ts"), routes);
    // Readable by the app's user whatever the umask; COPY keeps the mode and makes root the owner.
    await chmod(join(context, "routes.ts"), 0o644);
    await podman(["build", "--quiet", "--pull=missing", "--source-date-epoch", "0", "--rewrite-timestamp", "--tag", image, context]);
    return image;
  } finally {
    await rm(context, { recursive: true, force: true });
  }
}

async function forget(name: string): Promise<void> {
  const listed = await podman(["images", "--filter", `reference=${repository(name)}`, "--format", "{{.Repository}}:{{.Tag}}"]);
  // Another app built from the same code shares the image, and the listing gives its names too: those stay.
  const images = listed.split("\n").filter((image) => image.startsWith(`${repository(name)}:`));
  // An image Podman will not remove, say one a container still uses, is left: it costs little, and it stops nothing.
  if (images.length > 0) await run(["rmi", ...images]);
}

async function forgetTrials(): Promise<void> {
  const containers = await trialObjects(["ps", "--all"], "{{.Names}}");
  if (containers.length > 0) await podman(["rm", "--force", "--time", "0", ...containers]);
  const volumes = await trialObjects(["volume", "ls"], "{{.Name}}");
  if (volumes.length > 0) await podman(["volume", "rm", "--force", ...volumes]);
}

async function trialObjects(list: readonly string[], format: string): Promise<string[]> {
  return (await podman([...list, "--format", format, "--filter", `name=^${TRIAL}`])).split("\n").filter(Boolean);
}

// The trial runs the model's code before anyone has looked at it, sandboxed, on a throwaway copy of the app's records.
async function trial(image: string, records: string | null): Promise<Trial> {
  const tried = await tryOn(image, records);
  if (tried.ok || tried.misfit === true || !tried.onRecords) return withoutWhere(tried);
  // Its logs on people's records stay out, as they may show them. On none they can't, so the model still learns why.
  const bare = await tryOn(image, null);
  const after = bare.ok ? ON_NONE_IT_RUNS : `On no records:\n\n${bare.problem}`;
  return { ok: false, problem: `${tried.problem}\n\n${after}` };
}

const ON_NONE_IT_RUNS = "On no records it starts and its home page answers, so it fails on what the stored records hold.";

type Tried = Trial & { readonly onRecords: boolean };

async function tryOn(image: string, records: string | null): Promise<Tried> {
  const container = `${TRIAL}${randomUUID().slice(0, 8)}`;
  const copy = `${container}_data`;
  try {
    const onRecords = records !== null && (await copyData(image, records, copy));
    await podman(["run", "--detach", "--name", container, ...SANDBOX, "--volume", `${copy}:${DATA_DIR}:U`, "--env", `PORT=${APP_PORT}`, image]);
    return { ...(await visit(container, onRecords)), onRecords };
  } finally {
    await run(["rm", "--force", "--time", "0", container]);
    await run(["volume", "rm", "--force", copy]);
  }
}

function withoutWhere({ onRecords: _onRecords, ...trial }: Tried): Trial {
  return trial;
}

// What a version prints on people's records may show them, and a failure's problem goes to the model.
async function visit(container: string, onRecords: boolean): Promise<Trial> {
  const failure = (reason: string): Promise<Trial> => (onRecords ? Promise.resolve(withoutLogs(reason)) : withLogs(container, reason));
  if (!(await becomesHealthy(container))) return failure("It did not start: its health check never passed.");
  const data = await checkData(container, onRecords);
  if (data.problem !== null) return { ok: false, problem: data.problem, ...(data.misfit ? { misfit: true } : {}) };
  const problem = homePageProblem(await requestHome(container));
  return problem === null ? { ok: true, keepsData: data.keepsData } : failure(problem);
}

/** Whether the code declares kinds of record, and whether every stored one fits them, as the runtime checks in the container. */
async function checkData(container: string, onRecords: boolean): Promise<{ readonly keepsData: boolean; readonly problem: string | null; readonly misfit: boolean }> {
  const { code, stdout, stderr } = await run(["exec", container, ...DATA_CHECK]);
  // Its error can quote a stored value.
  if (code !== 0) return { keepsData: false, problem: onRecords ? "Its stored records couldn't be checked." : `Its stored records couldn't be checked:\n\n${stderr.trim()}`, misfit: false };
  // The app's code may print as it loads, ahead of the report.
  const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "") as DataReport;
  const problem = dataProblem(report);
  return { keepsData: report.kinds.length > 0, problem, misfit: problem !== null };
}

async function becomesHealthy(container: string): Promise<boolean> {
  for (let waited = 0; waited < STARTUP_TIMEOUT_MS; waited += POLL_MS) {
    if ((await run(["exec", container, ...HEALTH_CHECK])).code === 0) return true;
    if (!(await isRunning(container))) return false;
    await sleep(POLL_MS);
  }
  return false;
}

async function isRunning(container: string): Promise<boolean> {
  return (await podman(["inspect", "--format", "{{.State.Running}}", container])).trim() === "true";
}

// Visits the home page from inside the container, since the trial has no network to reach it from outside. The model's code
// decides how long it takes, so the visit gives up in time, body and all; then it answered nothing.
async function requestHome(container: string): Promise<HomePage> {
  const headers = JSON.stringify(TRIAL_USER);
  const script = `fetch("http://127.0.0.1:${APP_PORT}/", { headers: ${headers}, signal: AbortSignal.timeout(${HOME_PAGE_TIMEOUT_MS}) }).then(async (r) => process.stdout.write(JSON.stringify({ status: r.status, type: r.headers.get("content-type") ?? "", body: await r.text() })))`;
  const { code, stdout } = await run(["exec", container, NODE, "--eval", script]);
  return code === 0 ? (JSON.parse(stdout) as HomePage) : { status: 0, type: "", body: "" };
}

async function withLogs(container: string, reason: string): Promise<Trial> {
  const { stdout, stderr } = await run(["logs", "--tail", "40", container]);
  return { ok: false, problem: `${reason}\n\nIts logs:\n${`${stdout}${stderr}`.trim() || "(none)"}` };
}

function withoutLogs(reason: string): Trial {
  return { ok: false, problem: `${reason}\n\nIts logs are left out, as it ran on people's records.` };
}
