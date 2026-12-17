import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveMcpUpstreamClientId } from "./resolveMcpUpstreamClientId";
import {
  MCP_AI_VIDEO_GENERATOR_PATH,
  MCP_CHATGPT_PATH,
  MCP_CLAUDE_PATH,
} from "./oauthProtectedResource";

for (const path of [MCP_CHATGPT_PATH, MCP_AI_VIDEO_GENERATOR_PATH]) {
  void test(`resolveMcpUpstreamClientId forces chatgpt on ${path}`, () => {
    assert.equal(
      resolveMcpUpstreamClientId({
        mcpPath: path,
        requestUrl: `${path}?vg_client=cursor`,
        requestHeaders: { "x-videogen-client": "raycast" },
      }),
      "chatgpt",
    );
  });
}

void test("resolveMcpUpstreamClientId forces claude on /mcp/claude", () => {
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: MCP_CLAUDE_PATH,
      requestUrl: `${MCP_CLAUDE_PATH}?vg_client=cursor`,
      requestHeaders: { "x-videogen-client": "raycast" },
    }),
    "claude",
  );
});

void test("resolveMcpUpstreamClientId prefers the X-VideoGen-Client header", () => {
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: "/mcp",
      requestUrl: "/mcp?vg_client=claude",
      requestHeaders: { "x-videogen-client": "raycast" },
    }),
    "raycast",
  );
});

void test("resolveMcpUpstreamClientId falls back to vg_client query param", () => {
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: "/mcp",
      requestUrl: "/mcp?vg_client=claude",
      requestHeaders: {},
    }),
    "claude",
  );
});

void test("resolveMcpUpstreamClientId ignores unknown client ids", () => {
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: "/mcp",
      requestUrl: "/mcp?vg_client=not-a-real-client",
      requestHeaders: { "x-videogen-client": "also-fake" },
    }),
    "mcp",
  );
});

void test("resolveMcpUpstreamClientId ignores unknown vg_client when header is absent", () => {
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: "/mcp",
      requestUrl: "/mcp?vg_client=CLAUDE_CODE",
      requestHeaders: {},
    }),
    "mcp",
  );
});

void test("resolveMcpUpstreamClientId defaults to mcp", () => {
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: "/mcp",
      requestUrl: "/mcp",
      requestHeaders: {},
    }),
    "mcp",
  );
});
