// node --test src/lib/avatar.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const web = await import("./avatar.ts");
// The seller SDK writes the record at onboarding; the web fallback must draw the same robot.
const sdk = await import("../../../../packages/seller-sdk/src/avatar.ts");

describe("seller robots", () => {
  it("match the seller SDK's generator for any seed", () => {
    for (const seed of ["fairfill.eth", "a2at.eth", "trader-agent.eth", "0f3c9a", "seed-42"]) {
      assert.equal(web.sellerAvatarSvg(seed), sdk.sellerAvatarSvg(seed), seed);
    }
    assert.equal(web.sellerAvatarUri("fairfill.eth"), sdk.sellerAvatarUri("fairfill.eth"));
  });

  it("are pixel SVGs on a palette background", () => {
    const svg = web.sellerAvatarSvg("fairfill.eth");
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 16 16"/);
    assert.ok(svg.length < 1200);
  });
});

describe("avatarImageUrl", () => {
  it("passes data: images and https, maps ipfs to a gateway, rejects the rest", () => {
    assert.equal(web.avatarImageUrl("data:image/svg+xml;base64,PHN2Zz4="), "data:image/svg+xml;base64,PHN2Zz4=");
    assert.equal(web.avatarImageUrl(" https://x.example/a.png "), "https://x.example/a.png");
    assert.equal(web.avatarImageUrl("ipfs://bafy123/pic.png"), "https://ipfs.io/ipfs/bafy123/pic.png");
    assert.equal(web.avatarImageUrl("ipfs://ipfs/bafy123"), "https://ipfs.io/ipfs/bafy123");
    assert.equal(web.avatarImageUrl("eip155:1/erc721:0xabc/1"), null);
    assert.equal(web.avatarImageUrl("http://insecure.example/a.png"), null);
    assert.equal(web.avatarImageUrl("javascript:alert(1)"), null);
    assert.equal(web.avatarImageUrl(""), null);
    assert.equal(web.avatarImageUrl(null), null);
  });
});
