import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inlineHandlerProblem } from "./inline-handler.ts";

describe("inlineHandlerProblem", () => {
  it("finds a handler in a list item the trial never renders, having no records", () => {
    const routes = 'app.get("/", (c) => c.html(html`<ul>${items.map((item) => html`<li class="${item.done ? "done" : ""}">\n<input type="checkbox" onchange="this.form.submit()"></li>`)}</ul>`));';
    assert.match(inlineHandlerProblem(routes) ?? "", /^routes\.ts has an onchange attribute, which the browser blocks/);
  });

  it("finds it however it is written: any case, single quoted, interpolated, after an arrow, or in a string", () => {
    for (const routes of ["<button onClick='add()'>", "<button onclick=${handler}>", '<li data-n="${items.map((n) => n)}" onclick="go()">', 'const row = "<form onsubmit=\\"return false\\">";']) {
      assert.notEqual(inlineHandlerProblem(routes), null, routes);
    }
  });

  it("passes handlers set in a script, and code that only has such names", () => {
    for (const routes of ['button.onclick = add; button.addEventListener("click", add);', 'window.onload=()=>start();', 'const onChange = "x";', "<p>Turn it on=off</p>", 'c.redirect(`/?online=${online}`)']) {
      assert.equal(inlineHandlerProblem(routes), null, routes);
    }
  });
});
