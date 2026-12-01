import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ownerIndex } from "./owner-index.ts";

const tab = await readFile(new URL("../ui/index.html", import.meta.url), "utf8");
const unpaired = await readFile(new URL("unpaired.html", import.meta.url), "utf8");

describe("the owner's page", () => {
  it("is the tab's page, allowing its own files alone, with the scripts that run it in a browser", () => {
    const page = ownerIndex(tab, unpaired);

    assert.doesNotMatch(page, /\{\{cspSource\}\}/);
    assert.match(page, /script-src 'self';/);
    assert.match(page, /connect-src 'self';/);
    assert.match(page, /<script src="owner.js"><\/script>/);
    assert.doesNotMatch(page, /ui\.js/);
    assert.match(page, /href="owner.css"/);
  });

  it("goes on a phone's Home Screen as Mayfly, with its icon, opening at the Pond's address", async () => {
    const page = ownerIndex(tab, unpaired);
    const manifest = JSON.parse(await readFile(new URL("manifest.webmanifest", import.meta.url), "utf8")) as { name: string; start_url: string; display: string };

    assert.match(page, /manifest-src 'self';/);
    assert.match(page, /<link rel="manifest" href="manifest.webmanifest">/);
    assert.match(page, /<link rel="apple-touch-icon" href="icon.png">/);
    assert.deepEqual([manifest.name, manifest.start_url, manifest.display], ["Mayfly", "/", "standalone"]);
  });

  it("has a way to pair the device, before what shows while it loads", () => {
    const page = ownerIndex(tab, unpaired);

    assert.ok(page.indexOf('id="unpaired"') < page.indexOf('id="loading"'));
    assert.match(page, /id="recovery-code"/);
  });

  it("has a word for while it can't reach Mayfly, hidden until then, that a screen reader hears", () => {
    const page = ownerIndex(tab, unpaired);

    assert.match(page, /<p id="connecting" role="status" hidden>Connecting to Mayfly…<\/p>/);
  });

  it("gives every element an id of its own, the tab's and the owner page's alike", () => {
    const ids = [...ownerIndex(tab, unpaired).matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id);

    assert.deepEqual(ids.filter((id, at) => ids.indexOf(id) !== at), []);
  });

  it("says what it can't find, should the tab's page change", () => {
    assert.throws(() => ownerIndex("<!doctype html>", unpaired), /no \{\{cspSource\}\}/);
  });
});
