import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { ACCOUNT_CTA_WIDGET_URI, MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";
import {
  AI_IMAGE_GENERATOR_TOOL_NAMES,
  BACKGROUND_REMOVER_TOOL_NAMES,
} from "./pluginProfile";
import {
  MCP_AI_IMAGE_GENERATOR_PATH,
  MCP_AI_VIDEO_GENERATOR_PATH,
  MCP_CHATGPT_PATH,
  MCP_CLAUDE_PATH,
  MCP_BACKGROUND_REMOVER_PATH,
} from "./oauthProtectedResource";
import {
  MCP_ANONYMOUS_AUTH_CHALLENGE_LIMIT_PER_MINUTE,
  MCP_METADATA_LIMIT_PER_MINUTE,
} from "./rateLimit";

/**
 * Boots `dist/http.js` over Streamable HTTP and asserts host-critical discovery
 * / auth behavior:
 *   - Default `/mcp`: every request without Bearer → HTTP 401
 *   - `/mcp/chatgpt`: anonymous initialize / tools/list succeed with schemes
 *   - `/mcp/chatgpt`: protected tools/call without Bearer → soft tool challenge
 *   - API-key mode: missing Bearer → HTTP 401 + WWW-Authenticate
 *
 * Requires a prior `pnpm build` in mcp/ (same as the smoke entry).
 */

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const HTTP_ENTRY = join(SERVER_DIR, "..", "dist", "http.js");
const HTTP_HEALTH_TIMEOUT_MS = 15_000;
const OAUTH_ISSUER = "https://example.supabase.co/auth/v1";
const PUBLIC_ORIGIN = "http://127.0.0.1";

const securitySchemesSchema = z.array(
  z.union([
    z.object({ type: z.literal("noauth") }),
    z.object({ type: z.literal("oauth2"), scopes: z.array(z.string()) }),
  ]),
);

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (address == null || typeof address === "string") {
        server.close();
        reject(
          new Error(
            "Could not determine a free port for the MCP HTTP discovery test.",
          ),
        );

        return;
      }

      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + HTTP_HEALTH_TIMEOUT_MS;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);

      if (response.ok) {
        return;
      }
    } catch {
      // Not accepting connections yet.
    }

    await delay(100);
  }

  throw new Error(`MCP HTTP server did not become healthy on port ${port}.`);
}

function buildChildEnv(
  overrides: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value != null) {
      env[key] = value;
    }
  }

  // Ensure a clean OAuth/API-key mode for this child — drop inherited issuer vars.
  delete env.VIDEOGEN_OAUTH_ISSUER;
  delete env.VIDEOGEN_OAUTH_SUPABASE_PROJECT_URL;
  delete env.VIDEOGEN_MCP_PUBLIC_ORIGIN;
  delete env.VIDEOGEN_OPENAI_APPS_CHALLENGE_TOKEN;

  return { ...env, ...overrides };
}

async function startHttpServer(envOverrides: Record<string, string>): Promise<{
  port: number;
  child: ChildProcess;
  mcpUrl: string;
  origin: string;
}> {
  if (!existsSync(HTTP_ENTRY)) {
    throw new Error(
      `Missing ${HTTP_ENTRY}. Run \`pnpm build\` in mcp/ before httpDiscovery tests.`,
    );
  }

  const port = await getFreePort();
  const origin = `${PUBLIC_ORIGIN}:${port}`;
  const child = spawn(process.execPath, [HTTP_ENTRY], {
    env: buildChildEnv({
      PORT: String(port),
      VIDEOGEN_BASE_URL: "http://127.0.0.1:9",
      VIDEOGEN_MCP_PUBLIC_ORIGIN: origin,
      ...envOverrides,
    }),
    stdio: ["ignore", "ignore", "pipe"],
  });

  try {
    await waitForHealth(port);
  } catch (err: unknown) {
    child.kill("SIGTERM");
    throw err;
  }

  return { port, child, mcpUrl: `${origin}/mcp`, origin };
}

function stopHttpServer(child: ChildProcess): void {
  child.kill("SIGTERM");
}

for (const profile of [
  { path: MCP_BACKGROUND_REMOVER_PATH, tools: BACKGROUND_REMOVER_TOOL_NAMES },
  { path: MCP_AI_IMAGE_GENERATOR_PATH, tools: AI_IMAGE_GENERATOR_TOOL_NAMES },
]) {
  void test(`${profile.path} exposes only its specialist tools and its own OAuth metadata`, async () => {
    const { child, origin } = await startHttpServer({
      VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
    });
    const endpoint = `${origin}${profile.path}`;
    const client = new Client({ name: "background-http-test", version: "1" });
    try {
      const response = await fetch(
        `${origin}/.well-known/oauth-protected-resource${profile.path}`,
      );
      assert.equal(response.status, 200);
      assert.deepEqual(
        z
          .object({
            resource: z.string(),
            authorization_servers: z.array(z.string()),
          })
          .parse(await response.json()),
        { resource: endpoint, authorization_servers: [OAUTH_ISSUER] },
      );
      await client.connect(
        new StreamableHTTPClientTransport(new URL(endpoint)),
      );
      const { tools } = await client.listTools();
      assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        [...profile.tools].sort(),
      );
      const preview = tools.find((tool) => tool.name === "show_media_preview");
      assert.equal(
        preview?._meta?.["openai/outputTemplate"],
        MEDIA_PREVIEW_WIDGET_URI,
      );
      assert.deepEqual(preview?._meta?.ui, {
        resourceUri: MEDIA_PREVIEW_WIDGET_URI,
      });
      assert.equal(preview?.annotations?.readOnlyHint, true);
      const { resources } = await client.listResources();
      assert.ok(resources.some((resource) => resource.uri === MEDIA_PREVIEW_WIDGET_URI));
      assert.ok(resources.some((resource) => resource.uri === ACCOUNT_CTA_WIDGET_URI));
      assert.ok(resources.every((resource) =>
        resource.uri === MEDIA_PREVIEW_WIDGET_URI || resource.uri === ACCOUNT_CTA_WIDGET_URI));
      const result = await client.callTool({ name: "get_me", arguments: {} });
      assert.equal(result.isError, true);
      assert.ok(result._meta?.["mcp/www_authenticate"] != null);
    } finally {
      await client.close();
      stopHttpServer(child);
    }
  });
}

function getToolSecuritySchemes(tool: {
  name: string;
  securitySchemes?: unknown;
  _meta?: { securitySchemes?: unknown } | undefined;
}): unknown {
  return tool.securitySchemes ?? tool._meta?.securitySchemes;
}

/**
 * Posts a JSON-RPC body to `/mcp` with the Accept headers the Streamable HTTP
 * transport requires. Parses either a JSON body or an SSE `data:` frame.
 */
async function postMcpJsonRpc({
  mcpUrl,
  body,
  authorization,
}: {
  mcpUrl: string;
  body: unknown;
  authorization?: string;
}): Promise<{
  status: number;
  wwwAuthenticate: string | null;
  payload: unknown;
}> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  if (authorization != null) {
    headers.Authorization = authorization;
  }

  const response = await fetch(mcpUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  const raw = await response.text();
  const wwwAuthenticate = response.headers.get("www-authenticate");

  let payload: unknown;

  try {
    payload = JSON.parse(raw);
  } catch {
    const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));

    if (dataLine == null) {
      throw new Error(
        `MCP response was neither JSON nor SSE data:\n${raw.slice(0, 500)}`,
      );
    }

    payload = JSON.parse(dataLine.slice("data:".length).trim());
  }

  return { status: response.status, wwwAuthenticate, payload };
}

void test("/mcp/chatgpt serves anonymous initialize + tools/list with correct securitySchemes", async () => {
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const chatgptUrl = `${origin}/mcp/chatgpt`;
    const prmResponse = await fetch(
      `${origin}/.well-known/oauth-protected-resource/mcp/chatgpt`,
    );
    assert.equal(prmResponse.status, 200);
    const prmBody: unknown = await prmResponse.json();
    assert.ok(prmBody != null && typeof prmBody === "object");
    assert.equal("resource" in prmBody ? prmBody.resource : null, chatgptUrl);
    assert.deepEqual(
      "authorization_servers" in prmBody ? prmBody.authorization_servers : null,
      [OAUTH_ISSUER],
    );

    const asResponse = await fetch(
      `${origin}/.well-known/oauth-authorization-server`,
    );
    assert.equal(asResponse.status, 200);
    const asBody: unknown = await asResponse.json();
    assert.ok(asBody != null && typeof asBody === "object");
    assert.equal("issuer" in asBody ? asBody.issuer : null, origin);
    assert.equal(
      "authorization_endpoint" in asBody ? asBody.authorization_endpoint : null,
      `${OAUTH_ISSUER}/oauth/authorize`,
    );
    assert.equal(
      "token_endpoint" in asBody ? asBody.token_endpoint : null,
      `${OAUTH_ISSUER}/oauth/token`,
    );

    const initialize = await postMcpJsonRpc({
      mcpUrl: chatgptUrl,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "http-discovery-test", version: "0" },
        },
      },
    });

    assert.equal(initialize.status, 200);
    assert.ok(
      initialize.payload != null &&
        typeof initialize.payload === "object" &&
        "result" in initialize.payload,
    );

    const client = new Client({
      name: "http-discovery-test",
      version: "1.0.0",
    });

    try {
      const transport = new StreamableHTTPClientTransport(new URL(chatgptUrl));
      await client.connect(transport);

      const { tools } = await client.listTools();
      assert.ok(tools.length >= 30, `expected ≥30 tools, got ${tools.length}`);

      const openUploader = tools.find((tool) => tool.name === "open_uploader");
      const getMe = tools.find((tool) => tool.name === "get_me");

      assert.ok(openUploader != null);
      assert.ok(getMe != null);

      const openUploaderSchemes = securitySchemesSchema.safeParse(
        getToolSecuritySchemes(openUploader),
      );
      const getMeSchemes = securitySchemesSchema.safeParse(
        getToolSecuritySchemes(getMe),
      );

      assert.ok(
        openUploaderSchemes.success,
        "open_uploader must advertise securitySchemes",
      );
      assert.ok(getMeSchemes.success, "get_me must advertise securitySchemes");
      assert.deepEqual(openUploaderSchemes.data, [{ type: "noauth" }]);
      assert.deepEqual(getMeSchemes.data, [
        { type: "oauth2", scopes: ["email", "profile"] },
      ]);
    } finally {
      await client.close().catch(() => undefined);
    }
  } finally {
    stopHttpServer(child);
  }
});

void test("AI Video Generator has the full ChatGPT catalog and embed with its own OAuth resource", async () => {
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });
  const videoClient = new Client({ name: "ai-video-http-test", version: "1" });
  const mainClient = new Client({ name: "videogen-http-test", version: "1" });
  const endpoint = `${origin}${MCP_AI_VIDEO_GENERATOR_PATH}`;
  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${MCP_AI_VIDEO_GENERATOR_PATH}`;
  try {
    const metadata = await fetch(resourceMetadataUrl);
    assert.equal(metadata.status, 200);
    assert.deepEqual(
      z
        .object({
          resource: z.string(),
          authorization_servers: z.array(z.string()),
        })
        .parse(await metadata.json()),
      { resource: endpoint, authorization_servers: [OAUTH_ISSUER] },
    );
    await videoClient.connect(
      new StreamableHTTPClientTransport(new URL(endpoint)),
    );
    await mainClient.connect(
      new StreamableHTTPClientTransport(
        new URL(`${origin}${MCP_CHATGPT_PATH}`),
      ),
    );
    const videoTools = await videoClient.listTools();
    assert.deepEqual(videoTools, await mainClient.listTools());
    for (const name of [
      "open_home",
      "open_uploader",
      "import_file",
      "get_file_import",
      "generate_video_clip",
    ]) {
      assert.ok(
        videoTools.tools.some((tool) => tool.name === name),
        `${name} must remain available`,
      );
    }
    const resources = await videoClient.listResources();
    assert.ok(
      resources.resources.length > 1,
      "full embedded resources must remain registered",
    );
    assert.deepEqual(resources, await mainClient.listResources());
    const account = await postMcpJsonRpc({
      mcpUrl: endpoint,
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_me", arguments: {} },
      },
    });
    assert.equal(account.status, 200);
    assert.equal(account.wwwAuthenticate, null);
    const result = z
      .object({
        result: z.object({
          isError: z.literal(true),
          _meta: z.object({ "mcp/www_authenticate": z.array(z.string()) }),
        }),
      })
      .parse(account.payload);
    assert.deepEqual(result.result._meta["mcp/www_authenticate"], [
      `Bearer resource_metadata="${resourceMetadataUrl}", scope="email profile", error="invalid_token", error_description="Sign in to VideoGen to continue"`,
    ]);
  } finally {
    await videoClient.close();
    await mainClient.close();
    stopHttpServer(child);
  }
});

void test("/mcp/claude serves path-aware PRM and challenges unauthenticated requests with HTTP 401", async () => {
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const claudeUrl = `${origin}${MCP_CLAUDE_PATH}`;
    const prmUrl = `${origin}/.well-known/oauth-protected-resource${MCP_CLAUDE_PATH}`;
    const prmResponse = await fetch(prmUrl);
    assert.equal(prmResponse.status, 200);
    assert.deepEqual(
      z
        .object({
          resource: z.string(),
          authorization_servers: z.array(z.string()),
        })
        .parse(await prmResponse.json()),
      { resource: claudeUrl, authorization_servers: [origin] },
    );

    const unauthInit = await postMcpJsonRpc({
      mcpUrl: claudeUrl,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "claude-http-test", version: "1" },
        },
      },
    });
    assert.equal(unauthInit.status, 401);
    assert.equal(
      unauthInit.wwwAuthenticate,
      `Bearer realm="VideoGen MCP", resource_metadata="${prmUrl}"`,
    );
  } finally {
    stopHttpServer(child);
  }
});

void test("default /mcp requires OAuth before initialize or tools/list", async () => {
  const { child, mcpUrl } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const initialize = await postMcpJsonRpc({
      mcpUrl,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "http-discovery-test", version: "0" },
        },
      },
    });
    const toolsList = await postMcpJsonRpc({
      mcpUrl,
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      },
    });

    for (const result of [initialize, toolsList]) {
      assert.equal(result.status, 401);
      assert.ok(result.wwwAuthenticate != null);
      assert.match(result.wwwAuthenticate, /^Bearer /);
      assert.ok(result.wwwAuthenticate.includes("resource_metadata="));
    }
  } finally {
    stopHttpServer(child);
  }
});

void test("API-key-only mode rejects anonymous /mcp with 401 + WWW-Authenticate", async () => {
  const { child, mcpUrl, origin } = await startHttpServer({
    // No VIDEOGEN_OAUTH_ISSUER → API-key-only.
  });

  try {
    const prmResponse = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
    );
    assert.equal(prmResponse.status, 404);

    const result = await postMcpJsonRpc({
      mcpUrl,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      },
    });

    assert.equal(result.status, 401);
    assert.ok(result.wwwAuthenticate != null);
    assert.match(result.wwwAuthenticate, /^Bearer /);
    assert.ok(
      result.payload != null &&
        typeof result.payload === "object" &&
        "error" in result.payload,
    );
  } finally {
    stopHttpServer(child);
  }
});

void test("default /mcp returns HTTP 401 for protected tools/call without Bearer", async () => {
  const { child, mcpUrl } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const result = await postMcpJsonRpc({
      mcpUrl,
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_me", arguments: {} },
      },
    });

    assert.equal(result.status, 401);
    assert.ok(result.wwwAuthenticate != null);
    assert.match(result.wwwAuthenticate, /^Bearer /);
    assert.ok(result.wwwAuthenticate.includes("resource_metadata="));
  } finally {
    stopHttpServer(child);
  }
});

void test("default /mcp requires OAuth even for noauth tools/call", async () => {
  const { child, mcpUrl } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const openUploaderResult = await postMcpJsonRpc({
      mcpUrl,
      body: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "open_uploader", arguments: {} },
      },
    });

    assert.equal(openUploaderResult.status, 401);
    assert.ok(openUploaderResult.wwwAuthenticate != null);

    const guidanceResult = await postMcpJsonRpc({
      mcpUrl,
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_getting_started_guidance", arguments: {} },
      },
    });

    assert.equal(guidanceResult.status, 401);
    assert.ok(guidanceResult.wwwAuthenticate != null);
  } finally {
    stopHttpServer(child);
  }
});

void test("/mcp/chatgpt returns a soft tool-result challenge (not HTTP 401) for get_me", async () => {
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const chatgptPrm = await fetch(
      `${origin}/.well-known/oauth-protected-resource/mcp/chatgpt`,
    );
    assert.equal(chatgptPrm.status, 200);
    const chatgptPrmBody: unknown = await chatgptPrm.json();
    assert.ok(chatgptPrmBody != null && typeof chatgptPrmBody === "object");
    assert.equal(
      "resource" in chatgptPrmBody ? chatgptPrmBody.resource : null,
      `${origin}/mcp/chatgpt`,
    );
    assert.deepEqual(
      "authorization_servers" in chatgptPrmBody
        ? chatgptPrmBody.authorization_servers
        : null,
      [OAUTH_ISSUER],
    );

    const result = await postMcpJsonRpc({
      mcpUrl: `${origin}/mcp/chatgpt`,
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_me", arguments: {} },
      },
    });

    // ChatGPT path must NOT use transport 401 — soft challenge on the tool result.
    assert.equal(result.status, 200);
    assert.ok(result.payload != null && typeof result.payload === "object");
    assert.ok("result" in result.payload);

    const toolResult = result.payload.result;
    assert.ok(toolResult != null && typeof toolResult === "object");
    assert.equal("isError" in toolResult ? toolResult.isError : null, true);

    const meta =
      "_meta" in toolResult &&
      toolResult._meta != null &&
      typeof toolResult._meta === "object"
        ? toolResult._meta
        : null;
    const challenges =
      meta != null && "mcp/www_authenticate" in meta
        ? meta["mcp/www_authenticate"]
        : null;
    assert.ok(Array.isArray(challenges) && challenges.length >= 1);
    assert.ok(
      typeof challenges[0] === "string" &&
        challenges[0].includes("resource_metadata="),
    );
  } finally {
    stopHttpServer(child);
  }
});

void test("GET /.well-known/openai-apps-challenge returns the token as text/plain when set", async () => {
  const challengeToken = "test-openai-apps-challenge-token";
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OPENAI_APPS_CHALLENGE_TOKEN: challengeToken,
  });

  try {
    const response = await fetch(`${origin}/.well-known/openai-apps-challenge`);
    const body = await response.text();
    const contentType = response.headers.get("content-type") ?? "";

    assert.equal(response.status, 200);
    assert.ok(contentType.startsWith("text/plain"));
    assert.equal(body, challengeToken);
    assert.equal(body.includes("jsonrpc"), false);
  } finally {
    stopHttpServer(child);
  }
});

void test("GET /.well-known/openai-apps-challenge is a non-JSON-RPC 404 when the token is unset", async () => {
  const { child, origin } = await startHttpServer({});

  try {
    const response = await fetch(`${origin}/.well-known/openai-apps-challenge`);
    const body = await response.text();
    const contentType = response.headers.get("content-type") ?? "";

    assert.equal(response.status, 404);
    assert.ok(contentType.startsWith("text/plain"));
    assert.equal(body.includes("jsonrpc"), false);
  } finally {
    stopHttpServer(child);
  }
});

for (const environment of [
  {
    name: "PROD",
    baseUrl: "https://api.videogen.io",
    appUrl: "https://app.videogen.io",
  },
  {
    name: "PRERELEASE",
    baseUrl: "https://prerelease.api.videogen.io",
    appUrl: "https://prerelease.app.videogen.io",
  },
  {
    name: "DEV",
    baseUrl: "https://dev.api.videogen.io",
    appUrl: "https://dev.app.videogen.io",
  },
]) {
  void test(`browser fallback opens the ${environment.name} app while JSON discovery is preserved`, async () => {
    const { child, origin } = await startHttpServer({
      VIDEOGEN_BASE_URL: environment.baseUrl,
    });
    try {
      const page = await fetch(origin, {
        headers: { Accept: "text/html,application/xhtml+xml" },
        redirect: "manual",
      });
      assert.equal(page.status, 302);
      assert.equal(page.headers.get("location"), environment.appUrl);
      assert.equal(page.headers.get("cache-control"), "no-store");
      const discovery = await fetch(origin, {
        headers: { Accept: "application/json" },
      });
      assert.equal(discovery.status, 200);
      const body = z
        .object({
          endpoint: z.literal("/mcp"),
          chatgptEndpoint: z.literal("/mcp/chatgpt"),
          claudeEndpoint: z.literal("/mcp/claude"),
        })
        .parse(await discovery.json());
      assert.equal(body.endpoint, "/mcp");
      assert.equal(body.claudeEndpoint, MCP_CLAUDE_PATH);
    } finally {
      stopHttpServer(child);
    }
  });
}

void test("OAuth metadata endpoints are cacheable, isolate rate-limit buckets per path, and emit Retry-After on 429", async () => {
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
    VIDEOGEN_OPENAI_APPS_CHALLENGE_TOKEN: "challenge-token",
  });

  try {
    const bgPrmUrl = `${origin}/.well-known/oauth-protected-resource${MCP_BACKGROUND_REMOVER_PATH}`;
    const imgPrmUrl = `${origin}/.well-known/oauth-protected-resource${MCP_AI_IMAGE_GENERATOR_PATH}`;
    const asUrl = `${origin}/.well-known/oauth-authorization-server`;
    const openidUrl = `${origin}/.well-known/openid-configuration`;
    const challengeUrl = `${origin}/.well-known/openai-apps-challenge`;

    for (const url of [bgPrmUrl, asUrl, openidUrl]) {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(
        response.headers.get("cache-control"),
        "public, max-age=300",
      );
    }

    const challengeResponse = await fetch(challengeUrl);
    assert.equal(challengeResponse.status, 200);
    assert.equal(challengeResponse.headers.get("cache-control"), "no-store");

    // Exhaust the background-remover metadata bucket (1 already consumed above).
    const remainingAllowed = MCP_METADATA_LIMIT_PER_MINUTE - 1;
    const batchSize = 30;
    for (let sent = 0; sent < remainingAllowed; sent += batchSize) {
      const count = Math.min(batchSize, remainingAllowed - sent);
      const responses = await Promise.all(
        Array.from({ length: count }, () => fetch(bgPrmUrl)),
      );
      for (const response of responses) {
        assert.equal(response.status, 200);
      }
    }

    const rateLimited = await fetch(bgPrmUrl);
    assert.equal(rateLimited.status, 429);
    const retryAfter = Number(rateLimited.headers.get("retry-after"));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);

    // A sibling plugin's metadata endpoint remains unaffected.
    const siblingResponse = await fetch(imgPrmUrl);
    assert.equal(siblingResponse.status, 200);
  } finally {
    stopHttpServer(child);
  }
});

void test("unauthenticated POST /mcp uses its own auth-challenge bucket and emits Retry-After on 429", async () => {
  const { child, mcpUrl, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
  });

  try {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const batchSize = 30;
    for (
      let sent = 0;
      sent < MCP_ANONYMOUS_AUTH_CHALLENGE_LIMIT_PER_MINUTE;
      sent += batchSize
    ) {
      const count = Math.min(
        batchSize,
        MCP_ANONYMOUS_AUTH_CHALLENGE_LIMIT_PER_MINUTE - sent,
      );
      const responses = await Promise.all(
        Array.from({ length: count }, () =>
          fetch(mcpUrl, { method: "POST", headers, body }),
        ),
      );
      for (const response of responses) {
        assert.equal(response.status, 401);
      }
    }

    const rateLimited = await fetch(mcpUrl, { method: "POST", headers, body });
    assert.equal(rateLimited.status, 429);
    const retryAfter = Number(rateLimited.headers.get("retry-after"));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);

    // Exhausting `/mcp` auth challenges must not exhaust `/mcp/chatgpt` discovery.
    const chatgptInit = await postMcpJsonRpc({
      mcpUrl: `${origin}${MCP_CHATGPT_PATH}`,
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "http-discovery-test", version: "0" },
        },
      },
    });
    assert.equal(chatgptInit.status, 200);
  } finally {
    stopHttpServer(child);
  }
});

void test("blocks pentest recon probes with 403 while keeping OAuth discovery and /health working", async () => {
  const { child, origin } = await startHttpServer({
    VIDEOGEN_OAUTH_ISSUER: OAUTH_ISSUER,
    VIDEOGEN_OPENAI_APPS_CHALLENGE_TOKEN: "challenge-token-ok",
  });

  try {
    for (const probePath of [
      "/.svn/entries",
      "/.git-credentials",
      "/app/.git/config",
      "/blog/wp-login.php",
      "/api/.env.production",
    ]) {
      const response = await fetch(`${origin}${probePath}`);
      assert.equal(
        response.status,
        403,
        `expected 403 for ${probePath}, got ${response.status}`,
      );
    }

    const prmResponse = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
    );
    assert.equal(prmResponse.status, 200);

    const challengeResponse = await fetch(
      `${origin}/.well-known/openai-apps-challenge`,
    );
    assert.equal(challengeResponse.status, 200);

    const healthResponse = await fetch(`${origin}/health`);
    assert.equal(healthResponse.status, 200);
  } finally {
    stopHttpServer(child);
  }
});

void test("blocks IMDS SSRF, credential, SFTP, and git recon probes with 403", async () => {
  const { child, origin } = await startHttpServer({});

  try {
    for (const probePath of [
      "/proxy/http://169.254.169.254/latest/meta-data/",
      "/.git/config",
      "/www.git/HEAD",
      "/service-account.json",
      "/gcp-sa.json",
      "/firebase-key.json",
      "/.vscode/sftp.json",
      "/wp-login.php",
      "/litellm.yml",
      "/backup.tar.gz",
    ]) {
      const response = await fetch(`${origin}${probePath}`);
      assert.equal(response.status, 403, `expected 403 for ${probePath}`);
    }
  } finally {
    stopHttpServer(child);
  }
});
