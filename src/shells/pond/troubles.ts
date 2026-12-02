// What on a Pond is worth telling the owner of: a part of it the Pond marks as not well, and an app that should run and doesn't.
import type { Engine } from "../../engine/engine.ts";
import type { PondView } from "../shared/pond-status.ts";
import type { Trouble } from "./alerts.ts";

export async function pondTroubles(status: () => Promise<PondView | null>): Promise<Trouble[] | null> {
  const view = await status();
  if (view === null || view.stale) return null;
  return view.checks.filter((check) => check.light === "bad").map(({ name, text }) => ({ id: name, title: name, text }));
}

export async function appTroubles(engine: Pick<Engine, "stopped">): Promise<Trouble[]> {
  return (await engine.stopped()).map((name) => ({ id: name, title: name, text: "This app isn't running." }));
}
