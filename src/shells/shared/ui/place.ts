// Where Mayfly runs changes a few things on the page. On a Pond, phone access, the phone page and starting stopped apps are always on,
// every device it pairs is the owner's, and what the computer keeps in Podman Desktop the Pond keeps on its own disk.
import type { ToUi } from "../messages.ts";

type State = Extract<ToUi, { type: "state" }>;

const ON_A_POND: Readonly<Record<string, string>> = {
  "phone-heading": "Devices",
  "devices-note": "Every device you pair does all you can here so pair only your own",
  "pair-owner": "Pair a device",
  "pairing-hint": "Scan it with the device's camera within 5 minutes",
  "api-key-hint": "Kept on this Pond and sent only to this endpoint",
  "runs-here": "On this Pond",
  "mail-password-hint": "An app password kept on this Pond and sent only to this server",
  "share-tailscale": "Share this Pond in Tailscale",
  "tailscale-hint": "Each person needs this Pond shared with them in Tailscale",
};
// The switches a Pond keeps on, and the button that pairs a phone for making apps alone.
const NOT_ON_A_POND = ["phone-access-row", "phone-note", "phone-creation-row", "phone-creation-note", "autostart-row", "autostart-hint", "pair-phone"];

let placed: State["place"] | undefined;

/** Sets the page up for where Mayfly runs, once: it never moves. */
export function renderPlace({ place }: State): void {
  if (place === placed) return;
  placed = place;
  const pond = place === "pond";
  for (const id of NOT_ON_A_POND) element(id).hidden = pond;
  element("devices-note").hidden = !pond;
  element("pair-owner").hidden = !pond;
  if (!pond) return;
  element("paired-phones").setAttribute("aria-label", "Paired devices");
  for (const [id, words] of Object.entries(ON_A_POND)) relabel(element(id), words);
}

// A button keeps its icon: only its words change.
function relabel(target: HTMLElement, words: string): void {
  const text = [...target.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== "");
  if (text === undefined) target.append(words);
  else text.textContent = words;
}

function element(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}
