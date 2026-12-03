import { fileAddress, modelsIn } from "../../adapters/huggingface/repositories.ts";
import { podmanModels } from "../../adapters/podman/podman-models.ts";
import { localModels, type LocalModels } from "./local-models.ts";
import { RUNTIME_IMAGE } from "./runtime-image.ts";

/** The models Mayfly runs itself, as both shells have them: from Hugging Face, on Podman. */
export function modelsHere(): LocalModels {
  return localModels(podmanModels(RUNTIME_IMAGE), { models: (repo) => modelsIn(repo), address: (file) => fileAddress(file) });
}
