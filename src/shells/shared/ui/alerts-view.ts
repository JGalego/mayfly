// What Settings shows of the Pond's alerts on the device looking at it, from what its browser can do and what the Pond keeps.

/** Whether the browser can take notifications: yes, only once the page is on the Home Screen, as on an iPhone, or not at all. */
export type PushSupport = "yes" | "home-screen" | "no";

export interface Browser {
  /** Whether it has the Push API. */
  readonly push: boolean;
  readonly userAgent: string;
  readonly touches: number;
  /** Whether the page runs from the Home Screen. */
  readonly standalone: boolean;
}

/** An iPhone or iPad. An iPad says it's a Mac, but one with a touch screen. */
export function isApple({ userAgent, touches }: Pick<Browser, "userAgent" | "touches">): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes("Macintosh") && touches > 1);
}

export function pushSupport({ push, userAgent, touches, standalone }: Browser): PushSupport {
  if (push) return "yes";
  return isApple({ userAgent, touches }) && !standalone ? "home-screen" : "no";
}

export interface AlertsState {
  readonly support: PushSupport;
  /** Whether the person told the browser to show none of this page's notifications. */
  readonly blocked: boolean;
  /** Whether the browser and the Pond have both said how things stand. */
  readonly ready: boolean;
  readonly on: boolean;
  /** What the person last asked for, until it's so. */
  readonly wanted: boolean | undefined;
  /** Whether the browser wouldn't subscribe when last asked. */
  readonly failed: boolean;
}

export interface AlertsShown {
  readonly note: string | null;
  readonly button: "on" | "off" | "turning-on" | "turning-off" | null;
}

export function alertsShown({ support, blocked, ready, on, wanted, failed }: AlertsState): AlertsShown {
  if (support === "home-screen") return { note: "Add Mayfly to the Home Screen to turn them on", button: null };
  if (support === "no") return { note: "This browser can't show alerts", button: null };
  if (blocked) return { note: "Allow notifications for Mayfly in this device's settings", button: null };
  if (!ready) return { note: null, button: null };
  if (wanted !== undefined) return { note: null, button: wanted ? "turning-on" : "turning-off" };
  return { note: failed ? "This browser didn't turn alerts on" : null, button: on ? "off" : "on" };
}
