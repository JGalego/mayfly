import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { providersOf, providerView, withoutProvider, withProvider } from "./providers.ts";
import { EMPTY_STATE } from "./state.ts";

const google = { name: " Google ", issuer: "https://accounts.google.com", clientId: " id.apps.googleusercontent.com ", clientSecret: " s3cr$t " };

describe("a sign-in provider", () => {
  it("is named for the sign-in page from what the owner calls it, with what it gave Mayfly trimmed", () => {
    const { state, provider } = withProvider(EMPTY_STATE, google);

    assert.deepEqual(provider, { id: "google", name: "Google", issuer: "https://accounts.google.com", clientId: "id.apps.googleusercontent.com", clientSecret: "s3cr$t" });
    assert.deepEqual(providersOf(state), [provider]);
    assert.deepEqual(withProvider(EMPTY_STATE, { ...google, name: "Pocket ID at home" }).provider.id, "pocket-id-at-home");
  });

  it("keeps the issuer as typed, which the provider's own must match letter for letter, a final slash and all", () => {
    assert.equal(withProvider(EMPTY_STATE, { ...google, issuer: "https://example.eu.auth0.com/" }).provider.issuer, "https://example.eu.auth0.com/");
    assert.equal(withProvider(EMPTY_STATE, { ...google, issuer: "http://pocket-id.home:1411" }).provider.issuer, "http://pocket-id.home:1411");
  });

  it("refuses an issuer that isn't a web address, or comes with a query, a fragment or a password", () => {
    for (const issuer of ["accounts.google.com", "ftp://example.com", "https://example.com/?a=1", "https://example.com/#a", "https://me:pw@example.com"]) {
      assert.throws(() => withProvider(EMPTY_STATE, { ...google, issuer }), /issuer URL/, issuer);
    }
  });

  it("needs a name, a client ID and a client secret", () => {
    assert.throws(() => withProvider(EMPTY_STATE, { ...google, name: "  " }), /Name the provider/);
    assert.throws(() => withProvider(EMPTY_STATE, { ...google, name: "—" }), /letter or digit/);
    assert.throws(() => withProvider(EMPTY_STATE, { ...google, clientId: "" }), /client ID/);
    assert.throws(() => withProvider(EMPTY_STATE, { ...google, clientSecret: " " }), /client secret/);
  });

  it("is never named as the passwords are, and never twice", () => {
    const { state } = withProvider(EMPTY_STATE, google);

    assert.equal(withProvider(EMPTY_STATE, { ...google, name: "Local" }).provider.id, "local-provider");
    assert.throws(() => withProvider(state, { ...google, name: "GOOGLE" }), /here already/);
  });

  it("goes when the owner removes it", () => {
    const { state } = withProvider(EMPTY_STATE, google);

    assert.deepEqual(providersOf(withoutProvider(state, "google")), []);
    assert.throws(() => withoutProvider(state, "microsoft"), /isn't here/);
  });

  it("shows on a page without its secret", () => {
    const { provider } = withProvider(EMPTY_STATE, google);

    assert.deepEqual(providerView(provider), { id: "google", name: "Google", issuer: "https://accounts.google.com", clientId: "id.apps.googleusercontent.com" });
  });
});
