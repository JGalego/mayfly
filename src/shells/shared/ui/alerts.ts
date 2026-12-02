// Turning the Pond's alerts on and off for the device looking at Settings. The browser subscribes with the Pond's key, and the Pond
// is told where to send. Only a Pond has any.
import type { FromUi } from "../messages.ts";
import type { AlertsView } from "../pond-status.ts";
import { alertsShown, pushSupport, type AlertsShown } from "./alerts-view.ts";
import { h, keepTime } from "./dom.ts";
import { icon } from "./icons.ts";

type Post = (message: FromUi) => void;

const LABEL: Readonly<Record<NonNullable<AlertsShown["button"]>, string>> = { on: "Turn on", off: "Turn off", "turning-on": "Turning on…", "turning-off": "Turning off…" };

let view: AlertsView | null = null;
/** The page's service worker, which shows the notifications, once it's running. */
let worker: ServiceWorkerRegistration | undefined;
/** The browser's subscription, and its address's hash, which the Pond lists when it sends there. */
let subscription: PushSubscription | null = null;
let hash: string | undefined;
let wanted: boolean | undefined;
let failed = false;

export function setUpAlerts(post: Post): void {
  element("alerts-toggle").addEventListener("click", () => (isOn() ? turnOff(post) : turnOn(post)));
}

/** Starts the page's service worker where the browser can take notifications, and shows how they stand. */
export function startAlerts(): void {
  if (support() === "yes") {
    navigator.serviceWorker
      .register("sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((ready) => {
        worker = ready;
        return readSubscription();
      })
      .catch(() => undefined);
  }
  render();
}

/** The Pond said where it sends alerts. */
export function receiveAlerts(next: AlertsView | null): void {
  view = next;
  if (wanted === isOn()) wanted = undefined;
  render();
}

export function alertsFailed(): void {
  wanted = undefined;
  render();
}

function turnOn(post: Post): void {
  if (worker === undefined || view === null) return;
  const manager = worker.pushManager;
  const options = { userVisibleOnly: true, applicationServerKey: bytesOf(view.key) };
  wanted = true;
  failed = false;
  // With nothing to drop first, subscribing starts in the tap itself: Safari asks for the permission only then.
  const subscribing = subscription === null ? manager.subscribe(options) : subscription.unsubscribe().then(() => manager.subscribe(options));
  render();
  subscribing
    .then(async (made) => {
      await keep(made);
      const { keys } = made.toJSON();
      post({ type: "pond-alerts-on", subscription: { endpoint: made.endpoint, p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" } });
    })
    .catch(() => {
      wanted = undefined;
      failed = true;
      return readSubscription();
    });
}

function turnOff(post: Post): void {
  if (subscription === null) return;
  const dropped = subscription;
  wanted = false;
  post({ type: "pond-alerts-off", endpoint: dropped.endpoint });
  dropped
    .unsubscribe()
    .catch(() => false)
    .then(() => readSubscription());
}

async function readSubscription(): Promise<void> {
  await keep((await worker?.pushManager.getSubscription()) ?? null);
}

async function keep(next: PushSubscription | null): Promise<void> {
  hash = next === null ? undefined : await hashOf(next.endpoint);
  subscription = next;
  render();
}

function isOn(): boolean {
  return hash !== undefined && view?.on.includes(hash) === true;
}

function render(): void {
  const able = support();
  const shown = alertsShown({ support: able, blocked: able === "yes" && Notification.permission === "denied", ready: worker !== undefined && view !== null, on: isOn(), wanted, failed });
  const note = element("alerts-note");
  note.hidden = shown.note === null;
  note.textContent = shown.note ?? "";
  const button = element<HTMLButtonElement>("alerts-toggle");
  button.hidden = shown.button === null;
  if (shown.button === null) return;
  const busy = shown.button === "turning-on" || shown.button === "turning-off";
  button.disabled = busy;
  button.replaceChildren(busy ? keepTime(h("span", "spinner small")) : icon(shown.button === "on" ? "bell" : "close"), LABEL[shown.button]);
}

function support() {
  return pushSupport({
    push: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
    userAgent: navigator.userAgent,
    touches: navigator.maxTouchPoints,
    standalone: window.matchMedia("(display-mode: standalone)").matches,
  });
}

async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesOf(base64url: string) {
  return Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (character) => character.charCodeAt(0));
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
