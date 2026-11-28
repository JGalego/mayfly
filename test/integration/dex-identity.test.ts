import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dexIdentity } from "../../src/adapters/dex/dex-identity.ts";
import { EMPTY_STATE, type App, type State } from "../../src/engine/state.ts";
import { NO_USAGE } from "../../src/engine/usage.ts";
import { secret, waitUntilUp } from "./support.ts";

const app: App = { name: "echo", hostPort: 18137, clientSecret: secret(), cookieSecret: secret(), model: null, starred: false, versions: [], head: null, conversation: [], spent: NO_USAGE };
const state: State = { ...EMPTY_STATE, owner: { email: "owner@mayfly.test", username: "owner", password: secret() }, apps: [app] };

describe("sign-in kept in line with the state", () => {
  it("starts Dex again only when what it needs changed, or it stopped", async () => {
    const identity = dexIdentity();
    try {
      await identity.sync(state, 5556);
      await waitUntilUp("http://localhost:5556/dex/healthz");
      const first = dexContainer();

      await identity.sync(state, 5556);
      const same = dexContainer();
      await identity.sync({ ...state, people: [{ email: "ana@mayfly.test", password: secret(), group: "person-1" }] }, 5556);

      assert.equal(same, first);
      assert.notEqual(dexContainer(), first);
    } finally {
      await identity.stop();
    }
  });
});

function dexContainer(): string {
  return execFileSync("podman", ["ps", "--filter", "name=^mayfly-dex-dex$", "--format", "{{.ID}}"], { encoding: "utf8" }).trim();
}
