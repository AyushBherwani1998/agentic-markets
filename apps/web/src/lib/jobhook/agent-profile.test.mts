// node --test src/lib/jobhook/agent-profile.test.mts
import assert from "node:assert/strict";
import { it } from "node:test";
import { agentRegistrationKey, readAgentURI } from "./agent-profile.ts";

it("ENSIP-25 key matches the seller SDK and JobMarket's SellerVerifier", () => {
  assert.equal(
    agentRegistrationKey(11749n),
    "agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11749]",
  );
});

it("readAgentURI decodes base64 and plain data: URIs, and rejects non-https URLs", async () => {
  const file = { name: "fairfill.eth", services: [{ name: "ENS", endpoint: "fairfill.eth" }] };
  const b64 = `data:application/json;base64,${btoa(JSON.stringify(file))}`;
  assert.deepEqual(await readAgentURI(b64), file);
  assert.deepEqual(await readAgentURI(`data:application/json,${encodeURIComponent(JSON.stringify(file))}`), file);
  assert.equal(await readAgentURI("http://insecure.example/agent.json"), null);
  assert.equal(await readAgentURI("data:application/json;base64,not-json"), null);
});
