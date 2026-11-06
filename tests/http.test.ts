import assert from "node:assert/strict";
import test from "node:test";
import { acquireChat, newOwner, sameOrigin, takeRateLimit, validOwner } from "../src/lib/http";

test("anonymous buckets use random tokens and one active answer per visitor", () => {
  const owner = newOwner();
  const other = newOwner();
  assert.equal(validOwner(owner), true);
  assert.equal(validOwner("../../.env"), false);
  assert.notEqual(owner, other);
  const release = acquireChat(owner);
  assert.ok(release);
  assert.equal(acquireChat(owner), null);
  const releaseOther = acquireChat(other);
  assert.ok(releaseOther);
  release(); release();
  const reacquired = acquireChat(owner);
  assert.ok(reacquired);
  reacquired(); releaseOther();
});

test("the rate-limit bucket expires without storing any conversation data", () => {
  const owner = newOwner();
  const now = 1_000_000;
  for (let i = 0; i < 10; i++) assert.equal(takeRateLimit(owner, now), true);
  assert.equal(takeRateLimit(owner, now), false);
  assert.equal(takeRateLimit(newOwner(), now), true);
  assert.equal(takeRateLimit(owner, now + 60_001), true);
});

test("same-origin check uses HTTP authority without trusting forwarded-host", () => {
  const existing = process.env.APP_ORIGIN;
  delete process.env.APP_ORIGIN;
  try {
    assert.equal(sameOrigin(new Request("http://localhost:3000/api/chat", { headers: { Host: "127.0.0.1:3000", Origin: "http://127.0.0.1:3000" } })), true);
    assert.equal(sameOrigin(new Request("http://localhost:3000/api/chat", { headers: { Host: "127.0.0.1:3000", Origin: "https://example.invalid", "X-Forwarded-Host": "example.invalid" } })), false);
    assert.equal(sameOrigin(new Request("http://localhost:3000/api/chat", { headers: { "Sec-Fetch-Site": "cross-site" } })), false);
  } finally { if (existing === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = existing; }
});
