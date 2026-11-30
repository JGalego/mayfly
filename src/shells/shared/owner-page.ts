import { onPhone } from "../../core/phone.ts";
import type { ToUi } from "./messages.ts";

/** What an owner's device hears: all the tab does, with each app at its address on the private network, which the device opens it at. */
export function forOwner(message: ToUi): ToUi {
  if (message.type !== "state" || message.phoneHost === null) return message;
  const host = message.phoneHost;
  return { ...message, apps: message.apps.map((app) => ({ ...app, url: onPhone(app.url, host) })) };
}
