import type { FromUi } from "../messages.ts";

/** What the page asks that the browser does itself, inside the tap, where it may open a window: an app, or a link to a web page. */
export type Opening = { readonly kind: "app"; readonly name: string } | { readonly kind: "link"; readonly url: string };

export function opening(message: FromUi): Opening | undefined {
  if (message.type === "open") return { kind: "app", name: message.name };
  if (message.type === "open-link") return { kind: "link", url: message.url };
  return undefined;
}

/** The pairing code in a link pasted from another device, or undefined for what is no such link. */
export function pairingCode(text: string): string | undefined {
  return /^https:\/\/\S+#pair=([\w-]+)$/.exec(text.trim())?.[1];
}

/** Whether Mayfly answers this with text for the clipboard, which the browser takes only while the tap lasts, so it's armed first. */
export function fillsClipboard(message: FromUi): boolean {
  return message.type === "copy" || (message.type === "new-password" && message.email === undefined && message.password === undefined);
}

/** Whether the browser may open an address Mayfly or a model gave: a web page, or an email to draft. Nothing that runs or reads a file. */
export function mayOpen(url: string): "page" | "mail" | false {
  const protocol = URL.canParse(url) ? new URL(url).protocol : "";
  if (protocol === "https:" || protocol === "http:") return "page";
  return protocol === "mailto:" ? "mail" : false;
}
