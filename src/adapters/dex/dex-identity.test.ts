import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { App } from "../../engine/state.ts";
import { NO_USAGE } from "../../engine/usage.ts";
import { clientFor, sessionKeyFor } from "./dex-identity.ts";

const app: App = { name: "lunch", hostPort: 18100, clientSecret: "secret", cookieSecret: "cookie", model: null, starred: false, versions: [], head: null, conversation: [], spent: NO_USAGE };

describe("each app's sign-in client", () => {
  it("sends people back to the app's localhost door, after they sign in and after they sign out", () => {
    assert.deepEqual(clientFor(app, null), {
      id: "mayfly-lunch",
      secret: "secret",
      redirectUris: ["http://localhost:18100/.mayfly/callback"],
      postLogoutRedirectUris: ["http://localhost:18100/"],
    });
  });

  it("sends the phone back to the app's phone door too, while phone access is on", () => {
    const client = clientFor(app, "mayfly.tail1a2b.ts.net");

    assert.deepEqual(client.redirectUris, ["http://localhost:18100/.mayfly/callback", "https://mayfly.tail1a2b.ts.net:38100/.mayfly/callback"]);
    assert.deepEqual(client.postLogoutRedirectUris, ["http://localhost:18100/", "https://mayfly.tail1a2b.ts.net:38100/"]);
  });
});

describe("the sign-in session key", () => {
  const owner = { email: "me@mayfly.local", username: "me", password: "thank-machine-dreamless-unease-landless-reverence" };
  const ana = { email: "ana@example.com", password: "six-words-of-ana-s-own-here", group: "person-1" };

  it("is 32 characters, the same for the same passwords, so sessions survive Dex starting again", () => {
    const key = sessionKeyFor({ owner, people: [ana] });

    assert.equal(key?.length, 32);
    assert.equal(sessionKeyFor({ owner: { ...owner }, people: [{ ...ana }] }), key);
  });

  it("changes with the owner's password, so a new one signs every device out", () => {
    assert.notEqual(sessionKeyFor({ owner: { ...owner, password: "another-six-words-for-the-owner" }, people: [] }), sessionKeyFor({ owner, people: [] }));
  });

  it("changes with a person's new group, so a reset signs their browser in again rather than with the group no app lets in", () => {
    assert.notEqual(sessionKeyFor({ owner, people: [{ ...ana, group: "person-2" }] }), sessionKeyFor({ owner, people: [ana] }));
  });

  it("is none without an owner, whom every sign-in needs", () => {
    assert.equal(sessionKeyFor({ owner: null, people: [] }), undefined);
  });
});
