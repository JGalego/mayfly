import type { ServiceHealth } from "../../../engine/engine.ts";
import type { Activity, FromUi } from "../messages.ts";
import { h } from "./dom.ts";
import { ACTIVITY } from "./health.ts";
import { icon, type IconName } from "./icons.ts";
import { matches, parseLogLine, type Level, type LogLine } from "./log-lines.ts";

// What each of a pod's containers does: the app, the proxies in front of it, and sign-in.
const CONTAINER_ICONS: Readonly<Record<string, IconName>> = { app: "code", "auth-proxy": "key", "phone-door": "phone", dex: "users" };

// The least serious level shown: each takes in those above it.
const LEVELS: readonly [Level, string][] = [
  ["debug", "Everything"],
  ["info", "Info"],
  ["warn", "Warnings"],
  ["error", "Errors"],
];

const AGES: readonly [number, string][] = [
  [0, "Any time"],
  [300_000, "Last 5 min"],
  [3_600_000, "Last hour"],
  [86_400_000, "Last day"],
];

/** A log reader: whose logs, how serious, how recent, containing what, and room to read them all. */
export interface LogViewer {
  readonly element: HTMLElement;
  /** The services whose logs it can show. With none chosen yet, it shows the first that needs a look, or the first. */
  offer(services: readonly ServiceHealth[]): void;
  /** Shows a service's logs, its app's first, or with the activity, what Mayfly did. */
  choose(pod: string): void;
  chosen(): string | undefined;
  ask(): void;
  receiveLogs(pod: string, container: string, lines: readonly string[]): void;
  receiveActivity(entries: readonly Activity[]): void;
}

export function logViewer(post: (message: FromUi) => void, { activity }: { activity: boolean }): LogViewer {
  let lines: readonly LogLine[] | undefined;
  let services: readonly ServiceHealth[] = [];
  let pod: string | undefined;
  let container: string | undefined;
  const title = h("h2", "", "Logs");
  const containers = h("div", "segmented");
  const level = select(LEVELS, "info");
  const since = select(AGES, 3_600_000);
  const search = h("input", "log-search");
  const count = h("p", "quiet log-count");
  const list = h("ol", "log-lines");
  const refresh = button("refresh", "Refresh");
  const expand = button("expand", "Expand");
  const element = h(
    "section",
    "log-viewer",
    h("div", "section-head", title, h("div", "", refresh, expand)),
    containers,
    h("div", "log-controls", search, level, since),
    count,
    list,
  );
  containers.setAttribute("role", "group");
  containers.setAttribute("aria-label", "Container");
  level.setAttribute("aria-label", "Minimum log level");
  since.setAttribute("aria-label", "Time range");
  search.type = "search";
  search.placeholder = "Find…";
  search.setAttribute("aria-label", "Search logs");

  const show = (): void => {
    const age = Number(since.value);
    const filter = { level: level.value as Level, since: age === 0 ? 0 : Date.now() - age, text: search.value };
    const shown = (lines ?? []).filter((line) => matches(line, filter));
    const empty = lines === undefined ? "Loading logs…" : lines.length === 0 ? "No logs yet" : "No matching lines";
    count.textContent = lines === undefined || lines.length === 0 ? "" : `${shown.length} of ${lines.length} lines`;
    list.replaceChildren(...(shown.length === 0 ? [h("li", "quiet", empty)] : shown.map(lineItem)));
    list.scrollTop = list.scrollHeight;
  };
  const ask = (): void => {
    lines = undefined;
    show();
    if (pod === ACTIVITY) return post({ type: "activity" });
    if (pod !== undefined && container !== undefined) post({ type: "logs", pod, container });
  };
  // Whose logs these are, and a switch between its containers when it has more than one.
  const label = (): void => {
    const service = services.find((candidate) => candidate.pod === pod);
    title.replaceChildren("Logs", ...(pod === ACTIVITY ? [h("span", "log-of", "Mayfly")] : service === undefined ? [] : [h("span", "log-of", service.name)]));
    // The app's own first: it's what's read most.
    const names = (service?.containers.map((candidate) => candidate.name) ?? []).sort((a, b) => Number(b === "app") - Number(a === "app"));
    containers.hidden = names.length < 2;
    containers.replaceChildren(
      ...names.map((name) => {
        const pick = h("button", "with-icon", icon(CONTAINER_ICONS[name] ?? "logs"), name);
        pick.type = "button";
        pick.setAttribute("aria-pressed", String(name === container));
        pick.addEventListener("click", () => {
          container = name;
          label();
          ask();
        });
        return pick;
      }),
    );
  };
  const choose = (chosen: string): void => {
    const service = services.find((candidate) => candidate.pod === chosen);
    pod = chosen;
    container = service?.containers.find((candidate) => candidate.name === "app")?.name ?? service?.containers[0]?.name;
    label();
    ask();
  };
  // Expanded, the logs fill the page for reading a lot of them, until closed.
  const setExpanded = (expanded: boolean): void => {
    element.classList.toggle("expanded", expanded);
    expand.replaceChildren(icon(expanded ? "close" : "expand"), expanded ? "Close" : "Expand");
    expand.setAttribute("aria-expanded", String(expanded));
    show();
  };

  for (const filter of [level, since]) filter.addEventListener("change", show);
  search.addEventListener("input", show);
  refresh.addEventListener("click", ask);
  expand.addEventListener("click", () => setExpanded(!element.classList.contains("expanded")));
  document.addEventListener("keydown", (event) => event.key === "Escape" && setExpanded(false));

  return {
    element,
    ask,
    choose,
    chosen: () => pod,
    offer(offered) {
      services = offered;
      const kept = pod === ACTIVITY || services.some((service) => service.pod === pod);
      if (kept) return label();
      // The first to read is the one that needs a look.
      const first = services.find((service) => service.containers.some((candidate) => candidate.state !== "running" || candidate.restarts > 0 || candidate.health === "unhealthy")) ?? services[0];
      if (first !== undefined) choose(first.pod);
      else if (activity) choose(ACTIVITY);
    },
    // Each viewer takes only the logs it asked for.
    receiveLogs(from, of, raw) {
      if (pod !== from || container !== of) return;
      lines = raw.map(parseLogLine);
      show();
    },
    receiveActivity(entries) {
      if (pod !== ACTIVITY) return;
      lines = entries.map(({ at, level: severity, text }) => ({ at: new Date(at).toISOString(), level: severity, text, extra: "" }));
      show();
    },
  };
}

function select<T extends string | number>(options: readonly [T, string][], chosen: T): HTMLSelectElement {
  const field = h("select", "", ...options.map(([value, label]) => new Option(label, String(value))));
  field.value = String(chosen);
  return field;
}

function button(name: IconName, label: string): HTMLButtonElement {
  const control = h("button", "secondary with-icon", icon(name), label);
  control.type = "button";
  return control;
}

// Built from text only, like the rest of the page: a log line can hold anything an app wrote.
function lineItem({ at, level, text, extra }: LogLine): HTMLLIElement {
  const time = at === "" ? "" : new Date(at).toLocaleTimeString();
  return h("li", `log-line ${level}`, h("span", "log-time", time), h("span", "log-level", level), h("span", "log-text", text, extra === "" ? "" : ` ${extra}`));
}
