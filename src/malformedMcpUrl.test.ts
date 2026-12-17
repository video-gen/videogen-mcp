import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getIsMalformedMarkdownMcpPath } from "./malformedMcpUrl";

void describe("getIsMalformedMarkdownMcpPath", () => {
  void test("detects raw and URL-encoded markdown link paste artifacts on MCP endpoints", () => {
    const malformedPaths = [
      "/mcp](https://mcp.videogen.io/mcp)",
      "/mcp%5D(https://mcp.videogen.io/mcp)",
      "/mcp%5D%28https%3A%2F%2Fmcp.videogen.io%2Fmcp%29",
      "/mcp/chatgpt](https://mcp.videogen.io/mcp/chatgpt)",
      "/mcp)",
      "/.well-known/oauth-protected-resource/mcp](https://mcp.videogen.io/mcp)",
      "/.well-known/oauth-protected-resource/mcp%5D(https://mcp.videogen.io/mcp)",
    ];

    for (const pathname of malformedPaths) {
      assert.equal(
        getIsMalformedMarkdownMcpPath({ pathname }),
        true,
        `expected ${pathname} to be flagged as malformed`,
      );
    }
  });

  void test("does not match valid MCP paths or arbitrary unrelated 404 paths", () => {
    const nonMatchingPaths = [
      "/",
      "/health",
      "/mcp",
      "/mcp/chatgpt",
      "/mcp/ai-video-generator",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource/mcp/chatgpt",
      "/admin](https://example.com)",
      "/wp-login.php",
    ];

    for (const pathname of nonMatchingPaths) {
      assert.equal(
        getIsMalformedMarkdownMcpPath({ pathname }),
        false,
        `expected ${pathname} not to be flagged as malformed`,
      );
    }
  });
});
