import { createHmac } from "node:crypto";
import { appUrl, callbackUrl } from "../../core/app-url.ts";
import { mayflyName } from "../../core/names.ts";
import { onPhone } from "../../core/phone.ts";
import type { IdentitySource } from "../../engine/ports.ts";
import { providersOf } from "../../engine/providers.ts";
import { OWNER_ROLE, type App, type State } from "../../engine/state.ts";
import { down, health, play, removeVolume } from "../podman/podman.ts";
import { buildDex, DEX_POD, DEX_VOLUME, dexCallback, dexEndSession, dexSettings, PREFERRED_SIGN_IN_PORT, type DexClient, type DexProvider, type DexUser } from "./dex.ts";

/**
 * Dex on Podman, with the owner and the people they share apps with as its users, one client per app, the providers people may
 * sign in through, and the logo on its sign-in page.
 */
export function dexIdentity(logo?: string): IdentitySource {
  // What Dex last started with. The same again, while it runs, needs no new Dex, which would hash every password again and make
  // the apps wait for it, as a deploy would each time.
  let started: string | undefined;
  return {
    pod: DEX_POD,
    volume: DEX_VOLUME,
    preferredPort: PREFERRED_SIGN_IN_PORT,

    async sync(state, port) {
      const sessionKey = sessionKeyFor(state);
      const input = {
        users: usersOf(state),
        clients: state.apps.map((app) => clientFor(app, state.phoneHost)),
        providers: providersFor(state, port),
        port,
        ...(logo === undefined ? {} : { logo }),
        ...(sessionKey === undefined ? {} : { sessionKey }),
      };
      const same = JSON.stringify(input);
      if (same === started && (await running())) return;
      await play(await buildDex(input));
      started = same;
    },

    // With no app to sign in to, its sessions and keys go too, and nothing is left behind.
    async stop() {
      started = undefined;
      await down(await buildDex({ users: [], clients: [] }));
      await removeVolume(DEX_VOLUME);
    },

    settingsFor(app, port) {
      return { proxy: dexSettings(clientId(app), port), endSessionUrl: dexEndSession(port) };
    },

    callback: dexCallback,
  };
}

async function running(): Promise<boolean> {
  const [pod] = await health([DEX_POD]);
  return pod !== undefined && pod.containers.length > 0 && pod.containers.every((container) => container.state === "running");
}

/**
 * What encrypts the cookie that keeps people signed in across apps. Drawn from the owner's password, everyone's group and the
 * providers, so it's the same each time Dex starts, and a new password for anyone signs every browser in again once: the old
 * cookie would sign that person in with their old group, which no app lets in. So does a provider added or removed, rather than
 * leave Dex a session through one it no longer has.
 */
export function sessionKeyFor({ owner, people, providers }: Pick<State, "owner" | "people" | "providers">): string | undefined {
  if (owner === null) return undefined;
  const key = createHmac("sha256", owner.password).update("mayfly sign-in sessions");
  for (const { group } of people) key.update(`\n${group}`);
  for (const { id } of providers ?? []) key.update(`\nprovider ${id}`);
  return key.digest("base64url").slice(0, 32);
}

/** The providers, each sending people back to Dex where every browser reaches it. */
function providersFor(state: State, port: number): DexProvider[] {
  const redirectUri = dexCallback(port, state.phoneHost);
  return providersOf(state).map(({ id, name, issuer, clientId, clientSecret }) => ({ id, name, issuer, clientId, clientSecret, redirectUri }));
}

// People sign in by email, which also names them to Dex: never the owner's name, which has no @.
function usersOf({ owner, people }: State): DexUser[] {
  const others = people.map(({ email, password, group }) => ({ email, username: email, password, groups: [group] }));
  return owner === null ? [] : [{ ...owner, groups: [OWNER_ROLE] }, ...others];
}

/** An app's client: Dex sends people back to its localhost door, and while phone access is on, the phone to its phone door. */
export function clientFor(app: App, phoneHost: string | null): DexClient {
  const doors = (url: string) => (phoneHost === null ? [url] : [url, onPhone(url, phoneHost)]);
  return { id: clientId(app), secret: app.clientSecret, redirectUris: doors(callbackUrl(app.hostPort)), postLogoutRedirectUris: doors(appUrl(app.hostPort)) };
}

function clientId(app: App): string {
  return mayflyName(app.name);
}
