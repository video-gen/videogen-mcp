import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  formatMcpRequestLogLine,
  getHasToolAuthChallenge,
  getMcpMethodFromBody,
  getMcpProtocolVersionFromHeader,
  getToolNameFromCallBody,
  getToolNamesFromListResult,
  sanitizeMcpTransportErrorReason,
} from "./mcpRequestLog";

void test("getMcpMethodFromBody reads the JSON-RPC method", () => {
  assert.equal(getMcpMethodFromBody({ jsonrpc: "2.0", id: 1, method: "tools/list" }), "tools/list");
  assert.equal(getMcpMethodFromBody({ method: "initialize" }), "initialize");
  assert.equal(getMcpMethodFromBody(null), null);
  assert.equal(getMcpMethodFromBody({ jsonrpc: "2.0", id: 1 }), null);
});

void test("getToolNameFromCallBody reads tools/call params.name", () => {
  assert.equal(
    getToolNameFromCallBody({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "storyboard_to_video", arguments: {} },
    }),
    "storyboard_to_video",
  );
  assert.equal(getToolNameFromCallBody({ method: "tools/list" }), null);
});

void test("getToolNamesFromListResult extracts names from a tools/list result", () => {
  assert.deepEqual(
    getToolNamesFromListResult({
      tools: [{ name: "get_me" }, { name: "open_uploader" }],
    }),
    ["get_me", "open_uploader"],
  );
  assert.equal(getToolNamesFromListResult({ tools: "nope" }), null);
  assert.equal(getToolNamesFromListResult({ content: [] }), null);
});

void test("getHasToolAuthChallenge detects mcp/www_authenticate on a tool result", () => {
  assert.equal(
    getHasToolAuthChallenge({
      isError: true,
      content: [{ type: "text", text: "Sign in" }],
      _meta: { "mcp/www_authenticate": ['Bearer resource_metadata="https://example/prm"'] },
    }),
    true,
  );
  assert.equal(getHasToolAuthChallenge({ tools: [] }), false);
  assert.equal(getHasToolAuthChallenge({ _meta: { securitySchemes: [] } }), false);
});

void test("formatMcpRequestLogLine writes structured JSON fields with Cloud Logging severity and no secrets", () => {
  const logSchema = z.object({
    severity: z.string(),
    service: z.string(),
    method: z.string(),
    httpStatus: z.union([z.number(), z.string()]),
    hasAuthorization: z.boolean(),
    toolCount: z.number().optional(),
    toolNames: z.array(z.string()).optional(),
    authChallengeEmitted: z.boolean().optional(),
  });

  const line = formatMcpRequestLogLine({
    method: "tools/list",
    httpStatus: 200,
    hasAuthorization: false,
    toolNames: ["get_me", "script_to_video"],
    authChallengeEmitted: false,
  });

  const parsed = logSchema.parse(JSON.parse(line));
  assert.equal(parsed.severity, "INFO");
  assert.equal(parsed.method, "tools/list");
  assert.equal(parsed.httpStatus, 200);
  assert.equal(parsed.hasAuthorization, false);
  assert.equal(parsed.toolCount, 2);
  assert.deepEqual(parsed.toolNames, ["get_me", "script_to_video"]);
  assert.equal(parsed.authChallengeEmitted, false);
  assert.ok(!line.toLowerCase().includes("bearer "));
  assert.ok(!line.includes("sk_"));

  const errLine = formatMcpRequestLogLine({
    method: "tools/call",
    httpStatus: 500,
    hasAuthorization: true,
  });
  assert.equal(logSchema.parse(JSON.parse(errLine)).severity, "ERROR");
});

void test("getMcpProtocolVersionFromHeader normalizes valid values and strips newlines", () => {
  assert.equal(getMcpProtocolVersionFromHeader("2025-11-25"), "2025-11-25");
  assert.equal(getMcpProtocolVersionFromHeader(["2026-06-18", "2025-11-25"]), "2026-06-18");
  assert.equal(getMcpProtocolVersionFromHeader("2026-06-18\r\nforged=true"), "2026-06-18_forged=true");
  assert.equal(getMcpProtocolVersionFromHeader("   "), null);
  assert.equal(getMcpProtocolVersionFromHeader(undefined), null);
});

void test("sanitizeMcpTransportErrorReason collapses whitespace and redacts credentials", () => {
  assert.equal(
    sanitizeMcpTransportErrorReason(
      new Error("Bad Request: Unsupported protocol version: 2026-06-18\nwith Bearer secret_jwt and sk_videogen_live_abc123"),
    ),
    "Bad Request: Unsupported protocol version: 2026-06-18 with Bearer [redacted] and [redacted]",
  );
  assert.equal(sanitizeMcpTransportErrorReason(null), null);
});

void test("formatMcpRequestLogLine includes protocolVersion and transportError on 4xx only", () => {
  const logSchema = z.object({
    method: z.string(),
    httpStatus: z.union([z.number(), z.string()]),
    protocolVersion: z.string().optional(),
    transportError: z.string().optional(),
  });

  const errLine = logSchema.parse(
    JSON.parse(
      formatMcpRequestLogLine({
        method: "server/discover",
        httpStatus: 400,
        hasAuthorization: true,
        protocolVersion: "2026-06-18",
        transportError: "Bad Request: Unsupported protocol version: 2026-06-18",
      }),
    ),
  );

  assert.equal(errLine.method, "server/discover");
  assert.equal(errLine.httpStatus, 400);
  assert.equal(errLine.protocolVersion, "2026-06-18");
  assert.equal(errLine.transportError, "Bad Request: Unsupported protocol version: 2026-06-18");

  const okLine = logSchema.parse(
    JSON.parse(
      formatMcpRequestLogLine({
        method: "tools/list",
        httpStatus: 200,
        hasAuthorization: true,
        protocolVersion: "2025-11-25",
        transportError: "ignored on 2xx",
      }),
    ),
  );

  assert.equal(okLine.protocolVersion, "2025-11-25");
  assert.equal(okLine.transportError, undefined);
});
