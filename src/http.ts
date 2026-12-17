import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isJSONRPCResponse } from "@modelcontextprotocol/sdk/types.js";
import type { VideoGen } from "@videogen/sdk";
import { buildAppDeepLinkUrl } from "./appDeepLink";
import { applyServerProxyKeepAliveTimeouts } from "./applyServerProxyKeepAliveTimeouts";
import {
  OAUTH_SCOPES,
  SERVER_NAME,
  SERVER_VERSION,
  buildMcpServer,
} from "./buildServer";
import { createVideoGenClientFromToken } from "./client";
import {
  MCP_EMERGENCY_BLOCK_JSON_BODY,
  MCP_EMERGENCY_BLOCK_RETRY_AFTER_SECONDS,
  createMcpEmergencyBlockGuard,
} from "./emergencyBlock";
import {
  getPublicOriginHostname,
  getVideogenEnvironment,
  readHttpServerConfig,
  type VideogenEnvironment,
} from "./env";
import { getIsMalformedMarkdownMcpPath } from "./malformedMcpUrl";
import {
  getHasToolAuthChallenge,
  getMcpMethodFromBody,
  getMcpProtocolVersionFromHeader,
  getToolNameFromCallBody,
  getToolNamesFromListResult,
  logMcpRequest,
  sanitizeMcpTransportErrorReason,
} from "./mcpRequestLog";
import type { McpOAuthContext } from "./operations";
import {
  MCP_CHATGPT_PATH,
  MCP_CLAUDE_PATH,
  MCP_AI_VIDEO_GENERATOR_PATH,
  MCP_BACKGROUND_REMOVER_PATH,
  MCP_AI_IMAGE_GENERATOR_PATH,
  MCP_PATH,
  OAUTH_AUTHORIZATION_SERVER_METADATA_PATH,
  OAUTH_PROTECTED_RESOURCE_CHATGPT_PATH,
  OAUTH_PROTECTED_RESOURCE_CLAUDE_PATH,
  OAUTH_PROTECTED_RESOURCE_AI_VIDEO_GENERATOR_PATH,
  OAUTH_PROTECTED_RESOURCE_BACKGROUND_REMOVER_PATH,
  OAUTH_PROTECTED_RESOURCE_AI_IMAGE_GENERATOR_PATH,
  OAUTH_PROTECTED_RESOURCE_MCP_PATH,
  OAUTH_PROTECTED_RESOURCE_PATH,
  OPENAI_APPS_CHALLENGE_PATH,
  OPENID_CONFIGURATION_PATH,
  type McpAuthChallengeMode,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  buildResourceMetadataUrl,
  buildWwwAuthenticateChallenge,
  getIsChatgptMcpPath,
  getIsClaudeMcpPath,
} from "./oauthProtectedResource";
import { createMcpPentestDefense } from "./pentestDefense";
import {
  MCP_ANONYMOUS_AUTH_CHALLENGE_LIMIT_PER_MINUTE,
  MCP_ANONYMOUS_DISCOVERY_LIMIT_PER_MINUTE,
  MCP_ANONYMOUS_NOAUTH_TOOL_LIMIT_PER_MINUTE,
  MCP_METADATA_LIMIT_PER_MINUTE,
  consumeRateLimit,
  getClientIp,
} from "./rateLimit";
import { resolveMcpUpstreamClientId } from "./resolveMcpUpstreamClientId";
import { sendMcpToolAnalytics } from "./toolAnalytics";
import { mirrorSecuritySchemesToTopLevel } from "./securitySchemes";

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const BODY_READ_TIMEOUT_MS = 30 * 1000;
const OAUTH_METADATA_CACHE_CONTROL = "public, max-age=300";

const config = readHttpServerConfig();

const pentestDefense = createMcpPentestDefense({
  trustedProxyHopCount: config.trustedProxyHopCount,
  trustCloudflareEdgeHop: config.trustCloudflareEdgeHop,
  cloudflareEdgeHost: getPublicOriginHostname(config.publicOrigin),
  allowlistedClientIps: config.nonProdPentestAllowlistedClientIps,
});

const emergencyBlockGuard = createMcpEmergencyBlockGuard({
  env: getVideogenEnvironment(),
});

/**
 * Logs a server-side error as Cloud Logging structured JSON. Only a static
 * context string plus the error's own message are logged — never the request
 * headers, bearer token, or body — so caller credentials never land in logs.
 */
function logServerError(context: string, err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);

  process.stdout.write(
    `${JSON.stringify({
      severity: "ERROR",
      service: "videogen-mcp",
      timestamp: new Date().toISOString(),
      message: context,
      detail,
    })}\n`,
  );
}

/**
 * Applies permissive CORS so browser-based MCP clients can reach the server.
 * Auth travels in the `Authorization` header (never a cookie), so a wildcard
 * origin is safe here — there are no ambient credentials to leak.
 */
function applyCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-Id",
  );
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, Retry-After");
  res.setHeader("Access-Control-Max-Age", "86400");
}

function consumeMetadataRateLimit(
  req: IncomingMessage,
  res: ServerResponse,
  { bucketPath }: { bucketPath: string },
): boolean {
  const metadataIp = getClientIp({
    forwardedFor: req.headers["x-forwarded-for"],
    socketAddress: req.socket.remoteAddress,
    trustedProxyHopCount: config.trustedProxyHopCount,
    trustCloudflareEdgeHop: config.trustCloudflareEdgeHop,
    host: req.headers.host,
    cloudflareEdgeHost: getPublicOriginHostname(config.publicOrigin),
  });

  const rateLimitResult = consumeRateLimit({
    key: `${metadataIp}:metadata:${bucketPath}`,
    limit: MCP_METADATA_LIMIT_PER_MINUTE,
    nowMs: Date.now(),
  });

  if (rateLimitResult.allowed) {
    return true;
  }

  res.setHeader("Retry-After", String(rateLimitResult.retryAfterSeconds));
  writeJson(res, 429, { error: "Too many requests. Try again in a minute." });
  return false;
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(payload);
}

function writePlainText(
  res: ServerResponse,
  status: number,
  body: string,
): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(body);
}

/** Writes a JSON-RPC 2.0 error envelope, which MCP clients understand. */
function writeJsonRpcError(
  res: ServerResponse,
  status: number,
  code: number,
  message: string,
): void {
  writeJson(res, status, {
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}

/**
 * Resolves the public origin of this server used to build OAuth metadata and
 * `WWW-Authenticate` resource URLs.
 *
 * Trust boundary: the `Host` / `X-Forwarded-Host` / `X-Forwarded-Proto` headers
 * are fully client-controlled, so trusting them lets an attacker point clients'
 * OAuth protected-resource metadata at an origin they control (metadata
 * poisoning). When a public origin is configured (`VIDEOGEN_MCP_PUBLIC_ORIGIN`)
 * we trust ONLY that value and ignore the request headers entirely. We fall
 * back to reconstructing the origin from the (proxy-set) forwarded headers only
 * for local development, where no proxy or attacker sits in front of us.
 */
function getRequestOrigin(req: IncomingMessage): string {
  if (config.publicOrigin != null) {
    return config.publicOrigin;
  }

  const forwardedHost = firstHeaderValue(req.headers["x-forwarded-host"]);
  const host = forwardedHost ?? req.headers.host ?? `localhost:${config.port}`;
  const forwardedProto = firstHeaderValue(req.headers["x-forwarded-proto"]);
  const proto =
    forwardedProto ?? (host.startsWith("localhost") ? "http" : "https");

  return `${proto}://${host}`;
}

function firstHeaderValue(value: string | string[] | undefined): string | null {
  if (value == null) {
    return null;
  }

  const raw = Array.isArray(value) ? value[0] : value;

  return raw != null && raw.trim() !== ""
    ? (raw.split(",")[0]?.trim() ?? null)
    : null;
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;

  if (header == null) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();

  return token != null && token !== "" ? token : null;
}

type ReadBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; reason: "invalid" | "too_large" | "timeout" };

function readJsonBody(req: IncomingMessage): Promise<ReadBodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const settle = (result: ReadBodyResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };

    // Slowloris guard: cap the wall-clock time spent reading the body. The
    // size cap alone doesn't stop a client that opens a connection and dribbles
    // (or never sends) bytes, which would otherwise pin the socket open.
    const timeout = setTimeout(() => {
      req.destroy();
      settle({ ok: false, reason: "timeout" });
    }, BODY_READ_TIMEOUT_MS);

    req.on("data", (chunk: Buffer) => {
      size += chunk.length;

      if (size > MAX_BODY_BYTES) {
        req.destroy();
        settle({ ok: false, reason: "too_large" });

        return;
      }

      chunks.push(chunk);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");

      if (raw.trim() === "") {
        settle({ ok: true, body: undefined });

        return;
      }

      try {
        settle({ ok: true, body: JSON.parse(raw) });
      } catch {
        settle({ ok: false, reason: "invalid" });
      }
    });

    req.on("error", () => {
      settle({ ok: false, reason: "invalid" });
    });
  });
}

async function handleMcpPost(
  req: IncomingMessage,
  res: ServerResponse,
  {
    mcpPath,
    authChallengeMode,
  }: {
    mcpPath: string;
    authChallengeMode: McpAuthChallengeMode;
  },
): Promise<void> {
  const bodyResult = await readJsonBody(req);

  if (!bodyResult.ok) {
    if (bodyResult.reason === "timeout") {
      writeJsonRpcError(
        res,
        408,
        -32001,
        "Timed out while reading the request body.",
      );
    } else {
      writeJsonRpcError(
        res,
        400,
        -32700,
        "Request body must be valid JSON within the size limit.",
      );
    }

    return;
  }

  const token = extractBearerToken(req);
  const mcpMethod = getMcpMethodFromBody(bodyResult.body);
  const protocolVersion = getMcpProtocolVersionFromHeader(
    req.headers["mcp-protocol-version"],
  );
  const hasAuthorization = token != null;
  const origin = getRequestOrigin(req);
  const clientIp = getClientIp({
    forwardedFor: req.headers["x-forwarded-for"],
    socketAddress: req.socket.remoteAddress,
    trustedProxyHopCount: config.trustedProxyHopCount,
    trustCloudflareEdgeHop: config.trustCloudflareEdgeHop,
    host: req.headers.host,
    cloudflareEdgeHost: getPublicOriginHostname(config.publicOrigin),
  });

  // The standard `/mcp` endpoint is a protected resource: challenge every
  // credential-less request, including initialize and discovery, so conforming
  // hosts start OAuth before treating the server as connected. ChatGPT Apps use
  // `/mcp/chatgpt` because they require anonymous discovery and a soft
  // tool-result challenge when a protected tool is invoked.
  //
  // API-key-only deployments have no OAuth issuer, so every credential-less
  // request is also rejected here with a plain Bearer challenge.
  const requiresHttp401Challenge =
    config.oauthIssuer == null || authChallengeMode === "HTTP_401";

  if (token == null) {
    const isToolCall = mcpMethod === "tools/call";
    const rateLimitConfig = requiresHttp401Challenge
      ? {
          bucket: "auth_challenge",
          limit: MCP_ANONYMOUS_AUTH_CHALLENGE_LIMIT_PER_MINUTE,
        }
      : isToolCall
        ? {
            bucket: "noauth",
            limit: MCP_ANONYMOUS_NOAUTH_TOOL_LIMIT_PER_MINUTE,
          }
        : {
            bucket: "discovery",
            limit: MCP_ANONYMOUS_DISCOVERY_LIMIT_PER_MINUTE,
          };
    const rateLimitResult = consumeRateLimit({
      key: `${clientIp}:${rateLimitConfig.bucket}`,
      limit: rateLimitConfig.limit,
      nowMs: Date.now(),
    });

    if (!rateLimitResult.allowed) {
      res.setHeader("Retry-After", String(rateLimitResult.retryAfterSeconds));
      writeJsonRpcError(
        res,
        429,
        -32000,
        "Too many requests. Try again in a minute.",
      );
      logMcpRequest({
        method: mcpMethod,
        httpStatus: 429,
        hasAuthorization,
        protocolVersion,
      });
      return;
    }
  }

  if (token == null && requiresHttp401Challenge) {
    res.setHeader(
      "WWW-Authenticate",
      buildWwwAuthenticateChallenge({
        origin,
        oauthIssuer: config.oauthIssuer,
        resourcePath: mcpPath,
      }),
    );
    writeJsonRpcError(
      res,
      401,
      -32001,
      "Missing VideoGen credentials. Send an API key (create one at https://app.videogen.io/api) or an OAuth access token as an 'Authorization: Bearer <token>' header.",
    );
    logMcpRequest({
      method: mcpMethod,
      httpStatus: 401,
      hasAuthorization,
      protocolVersion,
      authChallengeEmitted: true,
    });

    return;
  }

  // The SDK client is built lazily — only when a tool actually performs an API
  // call. On `/mcp/chatgpt`, discovery never runs a tool handler, so an
  // anonymous caller never triggers construction. A credential-less protected
  // tool invocation is short-circuited by `createMcpOperations` before
  // `getClient` is reached. The standard `/mcp` path has already required a
  // bearer above.
  // Memoized so a multi-step tool call (start + polls) reuses one client.
  const upstreamClientId = resolveMcpUpstreamClientId({
    mcpPath,
    requestUrl: req.url ?? mcpPath,
    requestHeaders: req.headers,
  });
  let requestClient: VideoGen | null = null;
  const getClient = (): VideoGen => {
    // `token` is the caller's raw bearer credential — an OAuth access token for
    // OAuth-linked hosts, or an API key otherwise; the upstream API accepts both.
    requestClient ??= createVideoGenClientFromToken({
      bearerToken: token ?? "",
      baseUrl: config.baseUrl,
      // Prefer host-stamped `X-VideoGen-Client` / `?vg_client=` so Integrations
      // cards (Cursor, Raycast, …) light up; ChatGPT path always forces chatgpt.
      clientId: upstreamClientId,
    });

    return requestClient;
  };

  // When an issuer is configured the caller may present an OAuth access token, so
  // bind the server to this request's OAuth context: upstream 401s then surface a
  // re-authentication challenge (`_meta["mcp/www_authenticate"]`) pointing at the
  // protected-resource metadata for the origin + MCP path the client reached.
  const oauthContext: McpOAuthContext | null =
    config.oauthIssuer != null
      ? {
          resourceMetadataUrl: buildResourceMetadataUrl({
            origin,
            resourcePath: mcpPath,
          }),
          scopes: OAUTH_SCOPES,
        }
      : null;

  // Aborts in-flight long-poll loops when the client disconnects. Without it,
  // `runComposite` keeps polling the upstream API after the client has hung up,
  // wasting work on a response nobody will read.
  const abortController = new AbortController();

  const server = buildMcpServer(
    getClient,
    "HOSTED",
    oauthContext,
    abortController.signal,
    token != null,
    // ChatGPT profiles omit commerce deep links; Claude gets direct upgrade/credit CTAs; `/mcp` stays STANDARD.
    getIsChatgptMcpPath(mcpPath)
      ? "CHATGPT_APP"
      : getIsClaudeMcpPath(mcpPath)
        ? "CLAUDE_APP"
        : "STANDARD",
    token != null && getVideogenEnvironment() !== "LOCAL"
      ? async (event) => {
          await sendMcpToolAnalytics({
            baseUrl: config.baseUrl,
            bearerToken: token,
            clientName: upstreamClientId,
            event,
          });
        }
      : null,
    mcpPath === MCP_BACKGROUND_REMOVER_PATH
      ? "BACKGROUND_REMOVER"
      : mcpPath === MCP_AI_IMAGE_GENERATOR_PATH
        ? "AI_IMAGE_GENERATOR"
        : "VIDEOGEN",
  );

  // Stateless: a fresh server + transport per request, since each request may
  // authenticate as a different team. Omitting `sessionIdGenerator` disables
  // session management (the SDK treats an undefined generator as stateless); we
  // omit it rather than pass an explicit `undefined` because the option is typed
  // `sessionIdGenerator?: () => string` and this package compiles with
  // `exactOptionalPropertyTypes`, which rejects an explicit `undefined`.
  const transport = new StreamableHTTPServerTransport({});
  let lastTransportError: string | null = null;
  transport.onerror = (err: Error) => {
    lastTransportError = sanitizeMcpTransportErrorReason(err);
  };

  // Patch outbound messages so the `tools/list` response carries top-level
  // `securitySchemes` (which the SDK's serializer omits). See
  // `mirrorSecuritySchemesToTopLevel`. Also capture tool names for discovery
  // logs without logging result bodies or secrets.
  let listedToolNames: string[] | null = null;
  const calledToolName = getToolNameFromCallBody(bodyResult.body);
  if (calledToolName != null) {
    listedToolNames = [calledToolName];
  }
  let toolAuthChallengeEmitted = false;
  const originalSend = transport.send.bind(transport);
  transport.send = (message, options) => {
    const mirrored = mirrorSecuritySchemesToTopLevel(message);

    if (isJSONRPCResponse(mirrored)) {
      const toolNames = getToolNamesFromListResult(mirrored.result);

      if (toolNames != null) {
        listedToolNames = toolNames;
      }

      if (getHasToolAuthChallenge(mirrored.result)) {
        toolAuthChallengeEmitted = true;
      }
    }

    return originalSend(mirrored, options);
  };

  const cleanup = (): void => {
    abortController.abort();
    void transport.close();
    void server.close();
  };

  // The request stream emits "close" once its body has been consumed, while the
  // client is still waiting, so only the response signals a disconnect.
  res.on("close", cleanup);

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, bodyResult.body);
    logMcpRequest({
      method: mcpMethod,
      httpStatus: res.statusCode,
      hasAuthorization,
      protocolVersion,
      toolNames: listedToolNames,
      authChallengeEmitted: toolAuthChallengeEmitted,
      transportError: res.statusCode >= 400 ? lastTransportError : null,
    });
  } catch (err: unknown) {
    logServerError("Failed to handle MCP request.", err);

    if (!res.headersSent) {
      writeJsonRpcError(
        res,
        500,
        -32603,
        "The VideoGen MCP server encountered an unexpected error.",
      );
    }

    const finalStatus = res.headersSent ? res.statusCode : 500;
    logMcpRequest({
      method: mcpMethod,
      httpStatus: finalStatus,
      hasAuthorization,
      protocolVersion,
      toolNames: listedToolNames,
      authChallengeEmitted: toolAuthChallengeEmitted,
      transportError: finalStatus >= 400 ? lastTransportError : null,
    });

    cleanup();
  }
}

/**
 * Health payload in the shape of the VideoGen `ServiceHealthData` contract. The
 * Cloud Run canary validator parses this and only promotes the new revision once
 * `commitInfo.shortSha` matches the commit it just deployed. This is a standalone
 * public package, so we emit the plain shape inline rather than importing the
 * internal `@videogen/defs` type. `SHORT_SHA` / `VIDEOGEN_ENV` are injected into
 * the container at build time (see ci-cd/docker/mcp/Dockerfile).
 */
function buildServiceHealthData(): {
  _v_ServiceHealthData: 1;
  commitInfo: { _v_CommitInfo: 1; shortSha: string; version: null };
  environment: VideogenEnvironment;
} {
  return {
    _v_ServiceHealthData: 1,
    commitInfo: {
      _v_CommitInfo: 1,
      shortSha: process.env.SHORT_SHA ?? "",
      version: null,
    },
    environment: getVideogenEnvironment(),
  };
}

const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  applyCorsHeaders(res);

  const method = req.method ?? "GET";
  const pathname = (req.url ?? "/").split("?")[0] ?? "/";

  if (method === "OPTIONS") {
    res.writeHead(204);
    res.end();

    return;
  }

  if (pathname === "/health") {
    writeJson(res, 200, buildServiceHealthData());

    return;
  }

  void (async (): Promise<void> => {
    try {
      if (await emergencyBlockGuard.ensureFreshAndGetIsBlocked()) {
        res.writeHead(503, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Retry-After": MCP_EMERGENCY_BLOCK_RETRY_AFTER_SECONDS,
          "X-VideoGen-Emergency-Block": "gcp",
        });
        res.end(
          method === "HEAD" ? undefined : JSON.stringify(MCP_EMERGENCY_BLOCK_JSON_BODY),
        );
        return;
      }

      handleMcpHttpRequest(req, res, { method, pathname });
    } catch (err: unknown) {
      logServerError("Unhandled error in MCP HTTP request handler.", err);

      if (!res.headersSent) {
        writeJsonRpcError(
          res,
          500,
          -32603,
          "The VideoGen MCP server encountered an unexpected error.",
        );
      }
    }
  })();
});

function handleMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  { method, pathname }: { method: string; pathname: string },
): void {
  if (pentestDefense.checkRequest({ req, pathname }).blocked) {
    writeJsonRpcError(res, 403, -32001, "Access denied.");

    return;
  }

  if (pathname === "/" && method === "GET") {
    res.setHeader("Vary", "Accept");
    // Hosts may use the widget origin as the default Open in app target.
    // Keep machine discovery intact while sending document navigations home.
    if (
      req.headers.accept
        ?.split(",")
        .some((type) => type.trim().split(";")[0] === "text/html")
    ) {
      res.writeHead(302, {
        Location: buildAppDeepLinkUrl({
          type: "NAVIGATE",
          destination: "HOME",
        }),
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }
    writeJson(res, 200, {
      name: SERVER_NAME,
      version: SERVER_VERSION,
      transport: "streamable-http",
      endpoint: MCP_PATH,
      chatgptEndpoint: MCP_CHATGPT_PATH,
      claudeEndpoint: MCP_CLAUDE_PATH,
      docs: "https://docs.videogen.io",
    });

    return;
  }

  if (pathname === OPENAI_APPS_CHALLENGE_PATH && method === "GET") {
    const token = config.openaiAppsChallengeToken;

    if (token == null) {
      writePlainText(res, 404, "");

      return;
    }

    if (!consumeMetadataRateLimit(req, res, { bucketPath: pathname })) {
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    writePlainText(res, 200, token);

    return;
  }

  if (
    (pathname === OAUTH_PROTECTED_RESOURCE_PATH ||
      pathname === OAUTH_PROTECTED_RESOURCE_MCP_PATH ||
      pathname === OAUTH_PROTECTED_RESOURCE_CHATGPT_PATH ||
      pathname === OAUTH_PROTECTED_RESOURCE_CLAUDE_PATH ||
      pathname === OAUTH_PROTECTED_RESOURCE_AI_VIDEO_GENERATOR_PATH ||
      pathname === OAUTH_PROTECTED_RESOURCE_BACKGROUND_REMOVER_PATH ||
      pathname === OAUTH_PROTECTED_RESOURCE_AI_IMAGE_GENERATOR_PATH) &&
    method === "GET"
  ) {
    const resourcePath =
      pathname === OAUTH_PROTECTED_RESOURCE_AI_VIDEO_GENERATOR_PATH
        ? MCP_AI_VIDEO_GENERATOR_PATH
        : pathname === OAUTH_PROTECTED_RESOURCE_AI_IMAGE_GENERATOR_PATH
          ? MCP_AI_IMAGE_GENERATOR_PATH
          : pathname === OAUTH_PROTECTED_RESOURCE_BACKGROUND_REMOVER_PATH
            ? MCP_BACKGROUND_REMOVER_PATH
            : pathname === OAUTH_PROTECTED_RESOURCE_CHATGPT_PATH
              ? MCP_CHATGPT_PATH
              : pathname === OAUTH_PROTECTED_RESOURCE_CLAUDE_PATH
                ? MCP_CLAUDE_PATH
                : MCP_PATH;
    const metadata = buildProtectedResourceMetadata({
      origin: getRequestOrigin(req),
      oauthIssuer: config.oauthIssuer,
      resourcePath,
    });

    if (metadata == null) {
      writeJsonRpcError(res, 404, -32601, "Not found.");

      return;
    }

    if (!consumeMetadataRateLimit(req, res, { bucketPath: pathname })) {
      return;
    }

    res.setHeader("Cache-Control", OAUTH_METADATA_CACHE_CONTROL);
    writeJson(res, 200, metadata);

    return;
  }

  // Pathless AS metadata for the `/mcp` PRM's `{origin}` authorization server.
  // Required so Cursor (which strips path issuers) can complete token exchange
  // after the loopback redirect. See `buildAuthorizationServerMetadata`.
  if (
    (pathname === OAUTH_AUTHORIZATION_SERVER_METADATA_PATH ||
      pathname === OPENID_CONFIGURATION_PATH) &&
    method === "GET"
  ) {
    if (config.oauthIssuer == null) {
      writeJsonRpcError(res, 404, -32601, "Not found.");

      return;
    }

    if (!consumeMetadataRateLimit(req, res, { bucketPath: pathname })) {
      return;
    }

    res.setHeader("Cache-Control", OAUTH_METADATA_CACHE_CONTROL);
    writeJson(
      res,
      200,
      buildAuthorizationServerMetadata({
        origin: getRequestOrigin(req),
        oauthIssuer: config.oauthIssuer,
      }),
    );

    return;
  }

  if (
    pathname === MCP_PATH ||
    getIsChatgptMcpPath(pathname) ||
    getIsClaudeMcpPath(pathname)
  ) {
    const authChallengeMode: McpAuthChallengeMode = getIsChatgptMcpPath(
      pathname,
    )
      ? "TOOL_RESULT"
      : "HTTP_401";

    if (method === "POST") {
      handleMcpPost(req, res, { mcpPath: pathname, authChallengeMode }).catch(
        (err: unknown) => {
          logServerError("Unhandled error in MCP POST handler.", err);

          if (!res.headersSent) {
            writeJsonRpcError(
              res,
              500,
              -32603,
              "The VideoGen MCP server encountered an unexpected error.",
            );
          }
        },
      );

      return;
    }

    // Stateless mode has no server-initiated streams or sessions to manage, so
    // GET (SSE) and DELETE (session teardown) are unsupported.
    res.setHeader("Allow", "POST, OPTIONS");
    writeJsonRpcError(
      res,
      405,
      -32000,
      "Method not allowed. This MCP endpoint accepts POST requests.",
    );

    return;
  }

  if (getIsMalformedMarkdownMcpPath({ pathname })) {
    writeJsonRpcError(
      res,
      400,
      -32600,
      "Malformed MCP endpoint URL. Remove trailing markdown link syntax and use https://mcp.videogen.io/mcp.",
    );

    return;
  }

  pentestDefense.recordNotFound({ req, pathname });
  writeJsonRpcError(res, 404, -32601, "Not found.");
}

applyServerProxyKeepAliveTimeouts({ server: httpServer });

const shutdownServer = (): void => {
  emergencyBlockGuard.stop();

  if (!httpServer.listening) {
    process.exit(0);
  }

  httpServer.close(() => {
    process.exit(0);
  });
  httpServer.closeIdleConnections();
};

process.once("SIGTERM", shutdownServer);
process.once("SIGINT", shutdownServer);

// Used during Docker image builds to populate Node's portable V8 compile cache
// without binding a port.
if (process.env.VIDEOGEN_PREWARM_COMPILE_CACHE !== "1") {
  httpServer.listen(config.port, () => {
    process.stdout.write(
      `[videogen-mcp] Remote MCP server listening on port ${config.port} (endpoint ${MCP_PATH}; ChatGPT ${MCP_CHATGPT_PATH}; Claude ${MCP_CLAUDE_PATH}).\n`,
    );
  });
}
