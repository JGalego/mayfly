import { HARDENED, LOOPBACK } from "./hardening.ts";
import type { Pod, Secret } from "./kube.ts";
import { modelVolumeName, type ModelFile } from "./model-file.ts";

// Pinned by digest, and moved deliberately: llama.cpp builds many times a day.
export const MODEL_SERVER_IMAGE = "ghcr.io/ggml-org/llama.cpp:server-b12949@sha256:df64ba4823d816624f4e14e6e79da6d1f876925905a7a4fb72a1ec868d5b5959";
/** One model runs at a time. A dot keeps its name from any app's. */
export const MODEL_POD = "mayfly.model";
export const MODEL_CONTAINER = "llama";
/** Where a model's file is on its volume. */
export const MODEL_PATH = "/models/model.gguf";
const KEY_SECRET = "mayfly.model-key";
// Where the image's server listens.
const PORT = 8080;
// Room for the prompt, an app's code and the longest reply Mayfly asks for.
const CONTEXT = 32_768;
// Long enough to read a reply and ask for a change without waiting for the model to load again.
const IDLE_SECONDS = 600;

export interface ModelPodInput {
  readonly file: ModelFile;
  /** The loopback port Mayfly asks the model on. */
  readonly hostPort: number;
  /** The most memory it may take, in bytes. */
  readonly memory: number;
  readonly cpus: number;
}

/** A model behind llama.cpp's server, which speaks OpenAI's chat completions API to whoever has its key. */
export function buildModelPod({ file, hostPort, memory, cpus }: ModelPodInput): Pod {
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: MODEL_POD },
    spec: {
      containers: [
        {
          name: MODEL_CONTAINER,
          image: MODEL_SERVER_IMAGE,
          imagePullPolicy: "IfNotPresent",
          args: [
            "--model", MODEL_PATH,
            "--offline",
            "--no-ui",
            "--ctx-size", String(CONTEXT),
            "--parallel", "1",
            "--cache-ram", "0",
            "--sleep-idle-seconds", String(IDLE_SECONDS),
          ],
          env: [{ name: "LLAMA_API_KEY", valueFrom: { secretKeyRef: { name: KEY_SECRET, key: "key" } } }],
          ports: [{ containerPort: PORT, hostPort, hostIP: LOOPBACK }],
          volumeMounts: [{ name: "model", mountPath: "/models", readOnly: true }],
          securityContext: HARDENED,
          resources: { limits: { cpu: String(cpus), memory: `${Math.floor(memory / 2 ** 20)}Mi` } },
        },
      ],
      volumes: [{ name: "model", persistentVolumeClaim: { claimName: modelVolumeName(file) } }],
    },
  };
}

/** The key Mayfly asks the model with. */
export function buildModelKey(key: string): Secret {
  return { apiVersion: "v1", kind: "Secret", metadata: { name: KEY_SECRET }, stringData: { key } };
}
