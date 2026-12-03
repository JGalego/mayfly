import { fitsOn, type ModelFile } from "../../core/model-file.ts";
import type { ModelHost, Served } from "../../engine/ports.ts";

/** What stands between a model on this machine and its use: its download under way, or why it failed. */
export type Download = { readonly received: number; readonly total: number } | { readonly problem: string };

/** The files of a repository the person may choose from, and which of them this machine can run. */
export interface Offer {
  readonly repo: string;
  readonly license?: string;
  readonly files: readonly { readonly path: string; readonly size: number; readonly fits: boolean }[];
}

/** Where models come from. */
export interface Hub {
  models(repo: string): Promise<{ readonly license?: string; readonly files: readonly ModelFile[] }>;
  address(file: ModelFile): string;
}

/** The models Mayfly runs itself: chosen, downloaded, run and removed. */
export interface LocalModels {
  offer(repo: string): Promise<Offer>;
  /** The file chosen, pinned as the repository has it now. */
  pin(repo: string, path: string): Promise<ModelFile>;
  /** Brings a model here, unless it is or is on its way. Ends once it has, or has failed, which downloading then says. */
  download(file: ModelFile): Promise<void>;
  downloading(file: ModelFile): Download | undefined;
  /** Runs a model, bringing it here first if it has gone. */
  serve(file: ModelFile, signal?: AbortSignal): Promise<Served>;
  forget(file: ModelFile): Promise<void>;
  /** Told whenever a download moves on. */
  watch(listener: () => void): void;
}

// A download moves many times a second. Those watching hear at most this often, and always how it ended.
const PROGRESS_MS = 1000;

interface Job {
  readonly done: Promise<void>;
  readonly stop: AbortController;
}

export function localModels(host: ModelHost, hub: Hub): LocalModels {
  const jobs = new Map<string, Job>();
  const states = new Map<string, Download>();
  const listeners: (() => void)[] = [];
  let told = 0;
  const changed = (): void => {
    told = Date.now();
    listeners.forEach((listener) => listener());
  };
  const download = (file: ModelFile): Promise<void> => {
    const running = jobs.get(file.sha256);
    if (running !== undefined) return running.done;
    const stop = new AbortController();
    states.set(file.sha256, { received: 0, total: file.size });
    const progress = (received: number): void => {
      states.set(file.sha256, { received, total: file.size });
      if (Date.now() - told >= PROGRESS_MS) changed();
    };
    // Started now, and not a turn later, so a fetch that fails at once is caught the same way.
    const fetched = async (): Promise<void> => host.fetch(file, hub.address(file), progress, stop.signal);
    const done = fetched()
      .then(
        () => void states.delete(file.sha256),
        (error: unknown) => void states.set(file.sha256, { problem: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => {
        jobs.delete(file.sha256);
        changed();
      });
    jobs.set(file.sha256, { done, stop });
    changed();
    return done;
  };
  return {
    async offer(repo) {
      const [{ license, files }, memory] = await Promise.all([hub.models(repo), host.memory()]);
      return { repo, ...(license === undefined ? {} : { license }), files: files.map(({ path, size }) => ({ path, size, fits: fitsOn(size, memory) })) };
    },
    async pin(repo, path) {
      const file = (await hub.models(repo)).files.find((offered) => offered.path === path);
      if (file === undefined) throw new Error(`\`${repo}\` has no file \`${path}\``);
      if (!fitsOn(file.size, await host.memory())) throw new Error(`\`${nameOfFile(file)}\` is too big for this machine's memory`);
      return file;
    },
    download,
    downloading: (file) => states.get(file.sha256),
    async serve(file, signal) {
      const state = states.get(file.sha256);
      // A request waits while Mayfly sees the model is here, not for hours of downloading.
      if (state !== undefined && "received" in state && state.received > 0) throw new Error(`\`${nameOfFile(file)}\` is still downloading`);
      await unlessStopped(download(file), signal);
      const after = states.get(file.sha256);
      if (after !== undefined && "problem" in after) throw new Error(`\`${nameOfFile(file)}\` didn't download: ${after.problem}`);
      return host.serve(file, signal);
    },
    async forget(file) {
      const running = jobs.get(file.sha256);
      running?.stop.abort();
      await running?.done;
      states.delete(file.sha256);
      await host.forget(file);
      changed();
    },
    watch: (listener) => void listeners.push(listener),
  };
}

function nameOfFile({ path }: ModelFile): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function unlessStopped(done: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return done;
  return new Promise((resolve, reject) => {
    const stopped = (): void => reject(signal.reason as Error);
    if (signal.aborted) return stopped();
    signal.addEventListener("abort", stopped, { once: true });
    void done.then(resolve, reject).finally(() => signal.removeEventListener("abort", stopped));
  });
}
