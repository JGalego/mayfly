// Stands in for Podman Desktop, so Mayfly's tab runs as the owner's page in a browser: what the page asks goes to Mayfly over the
// private network, and what Mayfly says comes back as the messages Podman Desktop would deliver.
import type { ForAsker, FromUi, ToUi } from "../messages.ts";
import { isPaired, openLink, pair, tokenOf, type Link, type LinkPorts, type LinkStatus } from "../phone/link.ts";
import { fillsClipboard, mayOpen, opening, pairingCode } from "./asks.ts";
import { readyForHomeScreen } from "./home-screen.ts";

const PAIRING = /^#pair=([\w-]+)$/;
// Outlasts the page loading again for the Home Screen, so the recovery code is still shown once.
const JUST_PAIRED = "mayfly.just-paired";
// Long enough for Mayfly to answer, short enough that a copy that never comes doesn't linger.
const COPY_WAIT_MS = 10_000;
// How long the page may take to reach Mayfly before it says it's connecting, so one that connects at once doesn't flash it.
const CONNECTING_AFTER_MS = 1000;

declare global {
  // Where the tab's page finds Podman Desktop.
  var acquirePodmanDesktopApi: () => { postMessage(message: FromUi): void };
}

const ports: LinkPorts = { fetch: (input, init) => fetch(input, init), storage: localStorage };
let link: Link | undefined;
let apps: readonly { readonly name: string; readonly url: string }[] = [];
/** The text for a copy the owner asked for, which the clipboard waits on. */
let copying: ((text: string) => void) | undefined;
/** Shows that the page is connecting to Mayfly, a moment after it starts to. */
let connecting: number | undefined;
/** Whether this device just paired, so on a Pond with no recovery code it shows the owner one, once, right away. */
let justPaired = false;

globalThis.acquirePodmanDesktopApi = () => ({ postMessage: ask });

/** Pairs the device if it came with a code, then hears Mayfly, or shows how to pair it. */
export async function startBridge(): Promise<void> {
  document.getElementById("recover-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void recover();
  });
  const home = new URLSearchParams(location.search).get("home");
  const standalone = window.matchMedia("(display-mode: standalone)").matches;
  // The Home Screen app's code, which only it may spend: the page it was added from is paired already.
  const code = PAIRING.exec(location.hash)?.[1] ?? (home !== null && standalone && !isPaired(ports) ? home : undefined);
  if (code !== undefined) {
    // Off the address at once: the code works once, and should stay in no history or bookmark.
    history.replaceState(null, "", location.pathname + location.search);
    try {
      await pair(code, ports);
    } catch {
      return unpaired("That code has expired so pair it again from Settings");
    }
    sessionStorage.setItem(JUST_PAIRED, "yes");
  }
  if (!isPaired(ports)) return unpaired();
  if (!standalone && (await readyForHomeScreen(home, tokenOf(ports)))) return;
  if (standalone && location.search !== "") history.replaceState(null, "", location.pathname);
  justPaired = sessionStorage.getItem(JUST_PAIRED) !== null;
  sessionStorage.removeItem(JUST_PAIRED);
  listen();
}

function listen(): void {
  document.body.classList.remove("unpaired");
  link = openLink(ports, (message) => hear(message as unknown as ToUi | ForAsker), status);
  // A phone puts a page to sleep without closing its stream, so it connects again on waking.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") link?.wake();
  });
}

function ask(message: FromUi): void {
  const open = opening(message);
  if (open !== undefined) return openNow(open.kind === "app" ? apps.find((app) => app.name === open.name)?.url : open.url);
  if (fillsClipboard(message)) armClipboard();
  link?.send(message).catch((error: unknown) => tell({ type: "error", text: error instanceof Error ? error.message : String(error) }));
}

function hear(message: ToUi | ForAsker): void {
  if (message.type === "open-url") return openNow(message.url);
  if (message.type === "copy-text") return copied(message.text);
  if (message.type === "download") return download(message.name, message.contents);
  if (message.type === "state") {
    apps = message.apps;
    if (justPaired && message.place === "pond" && !message.recovery) ask({ type: "recovery-code" });
    justPaired = false;
  }
  tell(message);
}

/** Hands the tab's page a message, as Podman Desktop does. */
function tell(message: ToUi): void {
  window.dispatchEvent(new MessageEvent("message", { data: message }));
}

// Until Mayfly answers, whether the page has just opened or the way to Mayfly dropped. It goes once Mayfly answers, by itself.
function status(now: LinkStatus): void {
  if (now === "online" || now === "unpaired") {
    window.clearTimeout(connecting);
    connecting = undefined;
    showConnecting(false);
    if (now === "unpaired") unpaired("Pair this device again");
    return;
  }
  connecting ??= window.setTimeout(() => showConnecting(true), CONNECTING_AFTER_MS);
}

function showConnecting(shown: boolean): void {
  const note = document.getElementById("connecting");
  if (note !== null) note.hidden = !shown;
}

function unpaired(why?: string): void {
  document.body.classList.add("unpaired");
  const section = document.getElementById("unpaired");
  if (section !== null) section.hidden = false;
  const error = document.getElementById("unpaired-error");
  if (error !== null) {
    error.hidden = why === undefined;
    error.textContent = why ?? "";
  }
}

async function recover(): Promise<void> {
  const field = document.getElementById("recovery-code") as HTMLInputElement | null;
  const typed = field?.value ?? "";
  // A pairing link works here too, for a page that opening the link can't reach, as one on an iPhone's Home Screen.
  const code = pairingCode(typed);
  try {
    await (code === undefined ? pair(typed, ports, "/recover") : pair(code, ports));
  } catch {
    return unpaired(code === undefined ? "That recovery code doesn't work" : "That link has expired so send a new one");
  }
  // A recovery code is spent now, so the owner gets a new one, and a Pond with none shows its first.
  justPaired = true;
  document.getElementById("unpaired")?.toggleAttribute("hidden", true);
  listen();
}

function openNow(url: string | undefined): void {
  const kind = url === undefined ? false : mayOpen(url);
  if (url === undefined || kind === false) return tell({ type: "error", text: "Mayfly opens only links to web pages" });
  if (kind === "mail") return void (location.href = url);
  window.open(url, "_blank", "noopener");
}

// The browser writes to the clipboard only while the tap lasts, so the write starts now and its text follows from Mayfly.
function armClipboard(): void {
  const text = new Promise<string>((resolve, reject) => {
    copying = resolve;
    setTimeout(() => reject(new Error("no copy came")), COPY_WAIT_MS);
  });
  const written =
    typeof ClipboardItem === "function" && navigator.clipboard?.write !== undefined
      ? navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((words) => new Blob([words], { type: "text/plain" })) })])
      : text.then((words) => navigator.clipboard.writeText(words));
  written.catch(() => tell({ type: "error", text: "This browser didn't let Mayfly copy so show it instead" }));
}

function copied(text: string): void {
  if (copying === undefined) return void navigator.clipboard?.writeText(text).catch(() => undefined);
  copying(text);
  copying = undefined;
}

function download(name: string, contents: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const anchor = Object.assign(document.createElement("a"), { href: url, download: name });
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
