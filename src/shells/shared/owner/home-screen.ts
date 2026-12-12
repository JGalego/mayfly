// An iPhone or iPad gives a Home Screen app its own storage. So a paired page there takes a code into its address, for the
// app added from it to pair with, and says how to add it.
import { isApple } from "../ui/alerts-view.ts";

const CODE = "mayfly.home";
const HINT_OFF = "mayfly.home-hint";
// Half what a code lasts, so the one in the address has time left when the owner adds the page.
const FRESH_MS = 30 * 60_000;

/** Whether the address already carries the code last taken, with time left on it. */
export function carries(query: string | null, kept: string | null, now: number): boolean {
  const { code, at } = JSON.parse(kept ?? "{}") as { code?: string; at?: number };
  return query !== null && query === code && at !== undefined && now - at < FRESH_MS;
}

/** Gets this page ready for the Home Screen. True when it's loading again with a code, so there's nothing more to do yet. */
export async function readyForHomeScreen(query: string | null, token: string): Promise<boolean> {
  if (!isApple({ userAgent: navigator.userAgent, touches: navigator.maxTouchPoints }) || localStorage.getItem(HINT_OFF) !== null) return false;
  if (carries(query, sessionStorage.getItem(CODE), Date.now())) {
    showHint();
    return false;
  }
  const response = await fetch("/home-screen", { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => undefined);
  if (response?.ok !== true) return false;
  const { code } = (await response.json()) as { code: string };
  sessionStorage.setItem(CODE, JSON.stringify({ code, at: Date.now() }));
  location.replace(`/?home=${code}`);
  return true;
}

function showHint(): void {
  const hint = document.getElementById("home-hint");
  if (hint === null) return;
  hint.hidden = false;
  document.getElementById("home-hint-close")?.addEventListener("click", () => {
    localStorage.setItem(HINT_OFF, "off");
    hint.hidden = true;
  });
}
