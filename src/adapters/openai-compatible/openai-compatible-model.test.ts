import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openAiCompatibleModel } from "./openai-compatible-model.ts";

const servers: Server[] = [];
after(() => servers.forEach((server) => server.close()));

describe("a model behind an OpenAI-compatible API", () => {
  it("says the model stopped answering when its reply stops partway, rather than Node's word for it", async () => {
    // One piece of a reply, then the connection goes, as when the provider gives up on it.
    const baseUrl = await serve((response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "name: notes" } }] })}\n\n`, () => response.socket?.destroy());
    });
    const model = openAiCompatibleModel({ baseUrl, model: "a-model" });

    await assert.rejects(model.complete("system", [{ role: "user", content: "keep notes" }]), { message: "The model stopped answering" });
  });
});

async function serve(answer: (response: import("node:http").ServerResponse) => void): Promise<string> {
  const server = createServer((request, response) => request.resume().on("end", () => answer(response)));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}
