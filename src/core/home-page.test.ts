import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { homePageProblem } from "./home-page.ts";

const html = "text/html; charset=UTF-8";
const signOut = '<a href="/oauth2/sign_out">Sign out</a>';

describe("homePageProblem", () => {
  it("passes an HTML page with a link to sign out", () => {
    assert.equal(homePageProblem({ status: 200, type: html, body: '<h1>Bills</h1><a href="/oauth2/sign_out">Sign out</a>' }), null);
  });

  it("passes the link however the attribute is quoted or spaced, and a form that signs out", () => {
    for (const body of ["<a href=/oauth2/sign_out>x</a>", "<a class='quiet' href = '/oauth2/sign_out?rd=/'>x</a>", '<form method="get" action="/oauth2/sign_out"><button>x</button></form>']) {
      assert.equal(homePageProblem({ status: 200, type: html, body }), null, body);
    }
  });

  it("says what came back when the home page is not an HTML page", () => {
    assert.equal(homePageProblem({ status: 404, type: "text/plain", body: "404 Not Found" }), "GET / answered 404 text/plain, not an HTML page.");
    assert.equal(homePageProblem({ status: 200, type: "", body: "" }), "GET / answered 200 with no content type, not an HTML page.");
  });

  it("asks for a sign-out link when the page has none, or only mentions the address", () => {
    for (const body of ["<h1>Bills</h1>", "<p>Sign out at /oauth2/sign_out</p>"]) {
      assert.match(homePageProblem({ status: 200, type: html, body }) ?? "", /no link to \/oauth2\/sign_out/, body);
    }
  });

  it("sends back a page with handlers in attributes, which the browser blocks, even in HTML a script writes", () => {
    for (const body of ['<button onclick="add()">Add</button>', "<script nonce=\"n\">list.innerHTML = `<li onClick='done(1)'>a</li>`;</script>"]) {
      assert.match(homePageProblem({ status: 200, type: html, body: `${body}${signOut}` }) ?? "", /an onclick attribute, which the browser blocks/, body);
    }
  });

  it("sends back a page with a script that lacks the nonce, inline or from a file", () => {
    for (const body of ["<script>add()</script>", '<script src="/app.js"></script>', '<script type="module" src="/app.js"></script>']) {
      assert.match(homePageProblem({ status: 200, type: html, body: `${body}${signOut}` }) ?? "", /a script without the response's nonce/, body);
    }
  });

  it("passes scripts with the nonce, scripts of data, and handlers set in a script", () => {
    for (const body of ['<script nonce="abc">document.querySelector("button").onclick = add;</script>', '<script type="application/json">{"a":1}</script>', "<p>Turn it on=off</p>"]) {
      assert.equal(homePageProblem({ status: 200, type: html, body: `${body}${signOut}` }), null, body);
    }
  });

  it("says a home page that gave no answer in time must answer at once", () => {
    assert.match(homePageProblem({ status: 0, type: "", body: "" }) ?? "", /GET \/ gave no answer within 10 seconds/);
  });
});
