import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { HARDENED } from "./hardening.ts";
import { buildModelKey, buildModelPod, MODEL_SERVER_IMAGE } from "./model-pod.ts";
import type { Container } from "./kube.ts";

const FILE = { repo: "ggml-org/SmolLM3-3B-GGUF", revision: "a".repeat(40), path: "SmolLM3-Q4_K_M.gguf", size: 1_920_000_000, sha256: "cd".repeat(32) };
const pod = buildModelPod({ file: FILE, hostPort: 18090, memory: 6 * 2 ** 30, cpus: 4 });
const server = pod.spec.containers[0] as Container;
const args = (server.args ?? []).join(" ");

describe("the pod Mayfly runs a model in", () => {
  it("is named apart from every app", () => {
    assert.equal(pod.metadata.name, "mayfly.model");
  });

  it("runs a llama.cpp server pinned by digest, hardened like everything else", () => {
    assert.equal(server.image, MODEL_SERVER_IMAGE);
    assert.match(MODEL_SERVER_IMAGE, /^ghcr\.io\/ggml-org\/llama\.cpp:server-b\d+@sha256:[0-9a-f]{64}$/);
    assert.deepEqual(server.securityContext, HARDENED);
  });

  it("reads the model from its own volume, which it can't write", () => {
    assert.deepEqual(server.volumeMounts, [{ name: "model", mountPath: "/models", readOnly: true }]);
    assert.deepEqual(pod.spec.volumes, [{ name: "model", persistentVolumeClaim: { claimName: `mayfly.model-${"cd".repeat(8)}` } }]);
    assert.match(args, /--model \/models\/model\.gguf/);
  });

  it("fetches nothing, serves no page of its own, and unloads the model when idle", () => {
    assert.match(args, /--offline/);
    assert.match(args, /--no-ui/);
    assert.match(args, /--sleep-idle-seconds 600/);
  });

  it("holds one conversation at a time, long enough for the prompt and a whole app", () => {
    assert.match(args, /--ctx-size 32768 --parallel 1 --cache-ram 0/);
  });

  it("listens on loopback only", () => {
    assert.deepEqual(server.ports, [{ containerPort: 8080, hostPort: 18090, hostIP: "127.0.0.1" }]);
  });

  it("takes its key from a secret, never from the spec", () => {
    assert.deepEqual(server.env, [{ name: "LLAMA_API_KEY", valueFrom: { secretKeyRef: { name: "mayfly.model-key", key: "key" } } }]);
    assert.deepEqual(buildModelKey("s3cret").stringData, { key: "s3cret" });
  });

  it("is held to the memory it is given, on every core", () => {
    assert.deepEqual(server.resources, { limits: { cpu: "4", memory: "6144Mi" } });
  });
});
