import { DEX_IMAGE } from "../../adapters/dex/dex.ts";
import { AUTH_PROXY_IMAGE } from "../../core/auth-proxy-container.ts";
import { MODEL_SERVER_IMAGE } from "../../core/model-pod.ts";
import { RUNTIME_IMAGE } from "../shared/runtime-image.ts";

/**
 * Every image this Mayfly runs that isn't built on the Pond: the runtime apps are built on, the sign-in service, the proxy in front
 * of each app, and the server of a model run on the box, by digest. A build of Mayfly for a Pond lists them in images.json beside it, so the Pond can pull them before it
 * switches to this Mayfly, and its apps still run if the internet goes after the update.
 */
export const PINNED_IMAGES: readonly string[] = [RUNTIME_IMAGE, DEX_IMAGE, AUTH_PROXY_IMAGE, MODEL_SERVER_IMAGE];

/** The text of images.json: the list, one a line in a JSON array, so a diff of two builds reads one image a line. */
export function imagesFile(images: readonly string[] = PINNED_IMAGES): string {
  return `[\n${images.map((image) => `  ${JSON.stringify(image)}`).join(",\n")}\n]\n`;
}
