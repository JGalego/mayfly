import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { KeyNeeded } from "../openai-compatible/openai-compatible-model.ts";
import { checkToken } from "./hosted.ts";

describe("a Hugging Face token", () => {
  const asked: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    asked.push(request.headers.authorization);
    response.writeHead(request.headers.authorization === "Bearer hf_good" ? 200 : request.headers.authorization === "Bearer hf_down" ? 503 : 401).end("{}");
  });
  const listening = new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  after(() => server.close());

  it("passes when Hugging Face knows it", async () => {
    await checkToken("hf_good", await listening);

    assert.equal(asked.at(-1), "Bearer hf_good");
  });

  it("is refused when Hugging Face doesn't, without saying it back", async () => {
    await assert.rejects(checkToken("hf_wrong", await listening), { message: "Hugging Face refused the token" });
  });

  it("says when Hugging Face can't tell", async () => {
    await assert.rejects(checkToken("hf_down", await listening), { message: "Hugging Face answered with an error (503)" });
  });

  it("is asked for when none is saved", async () => {
    await assert.rejects(checkToken(undefined, await listening), KeyNeeded);
  });
});
