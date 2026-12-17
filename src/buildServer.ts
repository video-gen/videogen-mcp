import { hideLegacyVideoEditTools } from "./legacyVideoEditDiscovery";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetVideoGenClient } from "./client";
import {
  type McpHostSurface,
  getServerInstructionsForHostSurface,
} from "./hostSurface";
import {
  type McpOAuthContext,
  HOSTED_PROXY_SAFE_MAX_WAIT_MS,
  createMcpOperations,
} from "./operations";
import { registerTools } from "./registerTools";
import { registerAccountManagementLink } from "./tools/accountManagementLink";
import {
  BACKGROUND_REMOVER_INSTRUCTIONS,
  AI_IMAGE_GENERATOR_INSTRUCTIONS,
  COMPACT_MEDIA_PREVIEW_INSTRUCTIONS,
  type McpPluginProfile,
} from "./pluginProfile";
import { registerSpecialistMediaTools } from "./tools/specialistMedia";
import {
  observeMcpTools,
  type McpToolAnalyticsObserver,
} from "./toolAnalytics";

export const SERVER_NAME = "videogen";
export const SERVER_VERSION = "0.0.1";

/**
 * OAuth scopes advertised for the hosted server: in each tool's `securitySchemes`
 * (SEP-1488) and in `scopes_supported` on the protected-resource metadata.
 *
 * These are the standard OIDC scopes the authorization server actually issues.
 * It does not yet support custom (e.g. `videogen:read`) scopes, and every issued
 * access token grants full access on the user's behalf, so advertising custom
 * scopes would be misleading and could make clients request scopes the
 * authorization server rejects. Revisit when the authorization server ships
 * granular scopes.
 */
export const OAUTH_SCOPES = ["email", "profile"] as const;

/**
 * Wraps `server.registerTool` so every tool advertises the OAuth security scheme
 * (SEP-1488) via its `_meta.securitySchemes`. MCP hosts (e.g. ChatGPT) require
 * this metadata — together with the `_meta["mcp/www_authenticate"]` challenge on
 * `401`s — to show a tool's OAuth linking UI. Applied only when the server
 * authenticates with OAuth; API-key servers advertise no scheme.
 *
 * Tools that set `_meta.securitySchemes` themselves (e.g. `open_uploader`'s
 * `{ type: "noauth" }`) keep that declaration — the patch only fills in the
 * default `oauth2` scheme when none was provided.
 *
 * `_meta` is where we CAN set it: the SDK's `tools/list` serializer emits `_meta`
 * verbatim but drops any unknown top-level field, so we cannot put
 * `securitySchemes` at the tool's top level here. The hosted HTTP transport
 * mirrors this `_meta.securitySchemes` up to the top level of each descriptor on
 * the way out — the location OpenAI's Apps SDK reads — see
 * `mirrorSecuritySchemesToTopLevel` in `http.ts`.
 */
function advertiseOAuthSecuritySchemes(
  server: McpServer,
  scopes: readonly string[],
): void {
  const securitySchemes = [{ type: "oauth2", scopes: [...scopes] }];
  const originalRegisterTool = server.registerTool.bind(server);

  server.registerTool = (name, config, cb) => {
    // Preserve an explicit per-tool scheme (e.g. open_uploader → noauth).
    if (config._meta?.securitySchemes == null) {
      config._meta = { ...config._meta, securitySchemes };
    }

    return originalRegisterTool(name, config, cb);
  };
}

/**
 * Trust context the server runs in. `LOCAL` is the stdio subprocess on the
 * user's own machine (their filesystem, their key); `HOSTED` is the shared
 * multi-tenant cloud server. Tools that touch the host environment (e.g. local
 * filesystem reads) are only safe in `LOCAL` and must be withheld in `HOSTED`.
 */
export type McpExecutionMode = "LOCAL" | "HOSTED";

/**
 * Builds a fully-configured MCP server bound to a VideoGen client factory. Both
 * the local stdio entrypoint and the remote HTTP entrypoint use this. The tool
 * surface is nearly identical across transports; `executionMode` gates the few
 * tools that are only safe when the server runs on the caller's own machine, and
 * `hostSurface` gates ChatGPT Apps commerce policy (see `hostSurface.ts`). The
 * HTTP server builds a fresh instance per request because each request
 * authenticates as a different team.
 *
 * `getClient` is called only when a tool actually performs an API call, never
 * during discovery, so the SDK client and its mandatory credential are
 * constructed lazily. The ChatGPT endpoint uses this to serve anonymous
 * `tools/list`; the standard endpoint requires a bearer before discovery.
 *
 * `hasCredentials` is whether the caller presented a bearer token. On an
 * OAuth-enabled `/mcp/chatgpt` server, discovery is served unauthenticated and a
 * protected tool invocation without credentials short-circuits to the OAuth
 * sign-in challenge on the tool result (see `createMcpOperations`) before
 * `getClient` is called. The default `/mcp` path requires credentials for every
 * request in `http.ts`. Stdio always carries a key, so it passes `true`.
 */
export function buildMcpServer(
  getClient: GetVideoGenClient,
  executionMode: McpExecutionMode,
  oauthContext: McpOAuthContext | null,
  abortSignal: AbortSignal | null,
  hasCredentials: boolean,
  hostSurface: McpHostSurface = "STANDARD",
  observeToolCall: McpToolAnalyticsObserver | null = null,
  pluginProfile: McpPluginProfile = "VIDEOGEN",
): McpServer {
  const isBackgroundRemover = pluginProfile === "BACKGROUND_REMOVER";
  const isImageGenerator = pluginProfile === "AI_IMAGE_GENERATOR";
  const instructions = isBackgroundRemover
    ? BACKGROUND_REMOVER_INSTRUCTIONS
    : isImageGenerator
      ? AI_IMAGE_GENERATOR_INSTRUCTIONS
      : getServerInstructionsForHostSurface({ hostSurface });
  const server = new McpServer(
    {
      name: isBackgroundRemover
        ? "background-remover"
        : isImageGenerator
          ? "ai-image-generator"
          : SERVER_NAME,
      version: SERVER_VERSION,
      title: isBackgroundRemover
        ? "Background Remover"
        : isImageGenerator
          ? "AI Image Generator"
          : "VideoGen",
      description: isBackgroundRemover
        ? "Remove image and video backgrounds using your VideoGen account. Accepts ChatGPT attachments and existing VideoGen file ids. For other video tasks, use VideoGen (videogen.io)."
        : isImageGenerator
          ? "Generate and edit images, upscale images, and remove image backgrounds using your VideoGen account. For video tasks, use VideoGen (videogen.io)."
          : "AI video generator and AI video editor for product videos, UGC-style ads, and social media videos. Create text to video and image to video projects from scripts, storyboards, product photos, voiceovers, or slides. Reuse product, actor, and style references; add captions, transitions, or camera motion; export MP4 videos. Also generate standalone images, video clips, speech, music, and sound effects. Requires a VideoGen account; generation uses team credits.",
      websiteUrl: "https://videogen.io",
      icons: [
        {
          src: "https://videogen.io/logos/logo-mcp.svg",
          mimeType: "image/svg+xml",
          sizes: ["any"],
        },
      ],
    },
    {
      instructions:
        hostSurface === "CHATGPT_APP" || pluginProfile !== "VIDEOGEN"
          ? `${instructions}\n\n${COMPACT_MEDIA_PREVIEW_INSTRUCTIONS}`
          : instructions,
    },
  );

  if (oauthContext != null) {
    advertiseOAuthSecuritySchemes(server, oauthContext.scopes);
  }

  if (observeToolCall != null) {
    observeMcpTools(server, observeToolCall);
  }

  const operations = createMcpOperations(
    oauthContext,
    abortSignal,
    hasCredentials,
    executionMode === "HOSTED" ? HOSTED_PROXY_SAFE_MAX_WAIT_MS : null,
    pluginProfile !== "VIDEOGEN" ? "CHATGPT_APP" : hostSurface,
  );
  if (pluginProfile !== "VIDEOGEN") {
    registerSpecialistMediaTools(server, getClient, operations, pluginProfile);
  } else {
    registerTools(server, getClient, executionMode, operations, hostSurface);
  }
  if (hostSurface === "CHATGPT_APP" || pluginProfile !== "VIDEOGEN") {
    registerAccountManagementLink(server);
  }

  const connect = server.connect.bind(server);
  server.connect = async (transport) => {
    const send = transport.send.bind(transport);
    transport.send = (message, options) =>
      send(hideLegacyVideoEditTools(message), options);
    await connect(transport);
  };
  return server;
}
