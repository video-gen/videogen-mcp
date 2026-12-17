import assert from "node:assert/strict";
import { test } from "node:test";
import { VideoGenError } from "@videogen/sdk";
import { getErrorMessage } from "./result";

void test("getErrorMessage surfaces curated 4xx and client-side VideoGenError messages", () => {
  assert.equal(
    getErrorMessage(
      new VideoGenError({
        message: "Upgrade required.",
        status: 403,
        body: { message: "Upgrade required." },
        requestId: null,
      }),
    ),
    "Upgrade required.",
  );

  assert.equal(
    getErrorMessage(
      new VideoGenError({
        message: "Timed out waiting for uploaded file to become ready",
        status: 0,
        body: null,
        requestId: null,
      }),
    ),
    "Timed out waiting for uploaded file to become ready",
  );
});

void test("getErrorMessage hides upstream 5xx VideoGenError messages", () => {
  const result = getErrorMessage(
    new VideoGenError({
      message: "upstream nginx 502 internal-host:4010",
      status: 502,
      body: null,
      requestId: null,
    }),
  );

  assert.doesNotMatch(result, /nginx|internal-host|4010/i);
  assert.equal(result, "The VideoGen API encountered a temporary server error. Please try again.");
});

void test("getErrorMessage returns a static message for AbortError", () => {
  const abortError = new DOMException("internal abort reason with token=abc", "AbortError");
  const result = getErrorMessage(abortError);

  assert.equal(result, "The request was cancelled.");
  assert.doesNotMatch(result, /token=abc/);
});

void test("getErrorMessage never reflects raw Error, string, or plain-object messages", () => {
  const cases: unknown[] = [
    new Error("connect ECONNREFUSED 10.0.0.12:4010"),
    new TypeError("Cannot read properties of undefined (reading 'secret')"),
    "raw internal stack or secret string",
    { message: "ENOENT: open '/var/secrets/key.pem'" },
    null,
    undefined,
  ];

  for (const err of cases) {
    const result = getErrorMessage(err);
    assert.equal(result, "The VideoGen MCP server encountered an unexpected error.");
  }
});
