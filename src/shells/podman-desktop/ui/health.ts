import type { ServiceHealth } from "../../../engine/engine.ts";
import { focusKeys, h } from "./dom.ts";
import { icon } from "./icons.ts";

type Verdict = "stopped" | "unhealthy" | "restarted" | "starting" | "running";

// Worst first, so what needs a look is on top.
const ORDER: readonly Verdict[] = ["stopped", "unhealthy", "restarted", "starting", "running"];
const LIGHT: Record<Verdict, string> = { stopped: "red", unhealthy: "unhealthy", restarted: "yellow", starting: "starting", running: "green" };

/** Mayfly's own activity, offered beside the services where a viewer reads it. */
export const ACTIVITY = "mayfly";

export interface HealthChoice {
  /** The pod whose logs show below, or the activity. */
  readonly chosen: string | undefined;
  readonly choose: (pod: string) => void;
  /** Whether Mayfly's own activity is one of the choices. */
  readonly activity: boolean;
}

/** One line per service, the ones that need a look first. Choosing one shows its logs. */
export function healthRows(services: readonly ServiceHealth[] | undefined, choice: HealthChoice): HTMLElement[] {
  const rows = [...(services ?? [])].sort((a, b) => ORDER.indexOf(verdictOf(a)) - ORDER.indexOf(verdictOf(b))).map((service) => serviceRow(service, choice));
  return [...rows, ...(choice.activity ? [activityRow(choice)] : [])];
}

function serviceRow(service: ServiceHealth, { chosen, choose }: HealthChoice): HTMLLIElement {
  const light = h("span", `light ${LIGHT[verdictOf(service)]}`);
  light.setAttribute("aria-hidden", "true");
  const said = statusOf(service);
  const button = row(light, h("span", "health-name", service.name), h("span", "health-since", said), service.pod === chosen, () => choose(service.pod));
  button.setAttribute("aria-label", `${service.name}, ${said}`);
  return h("li", "health-row", focusKeys(button, `health:${service.pod}`));
}

function activityRow({ chosen, choose }: HealthChoice): HTMLLIElement {
  const mark = h("span", "health-mark", icon("logs"));
  const button = row(mark, h("span", "health-name", "Mayfly activity"), h("span", "health-since"), chosen === ACTIVITY, () => choose(ACTIVITY));
  return h("li", "health-row", focusKeys(button, `health:${ACTIVITY}`));
}

function row(mark: HTMLElement, name: HTMLElement, since: HTMLElement, chosen: boolean, choose: () => void): HTMLButtonElement {
  const button = h("button", "health-line", mark, name, since, h("span", "health-chevron", icon("back")));
  button.type = "button";
  button.setAttribute("aria-pressed", String(chosen));
  button.addEventListener("click", choose);
  return button;
}

/** What Podman says of the container that matters most: one that's down or failing, or else the app. Another than the app is named. */
function statusOf({ containers }: ServiceHealth): string {
  const shown =
    containers.find((container) => container.state !== "running") ??
    containers.find((container) => container.health === "unhealthy") ??
    containers.find((container) => container.restarts > 0) ??
    containers.find((container) => container.name === "app") ??
    containers[0];
  if (shown === undefined) return "not running";
  const named = shown.name === "app" || containers.length === 1 ? "" : `${shown.name} `;
  const failing = shown.state === "running" && shown.health === "unhealthy" ? " · failing its health check" : "";
  const restarted = shown.restarts === 0 ? "" : ` · restarted ${shown.restarts === 1 ? "once" : shown.restarts === 2 ? "twice" : `${shown.restarts} times`}`;
  return `${named}${sinceOf(shown.status)}${failing}${restarted}`;
}

// Podman says "Up 17 hours (healthy)" or "Exited (137) 3 hours ago": the time is what's worth reading.
function sinceOf(status: string): string {
  const plain = status.replace(/\s*\([^)]*\)/g, "").trim();
  return plain.charAt(0).toLowerCase() + plain.slice(1);
}

function verdictOf({ containers }: ServiceHealth): Verdict {
  if (containers.length === 0 || containers.some((container) => container.state !== "running")) return "stopped";
  if (containers.some((container) => container.health === "unhealthy")) return "unhealthy";
  if (containers.some((container) => container.restarts > 0)) return "restarted";
  return containers.some((container) => container.health === "starting") ? "starting" : "running";
}
