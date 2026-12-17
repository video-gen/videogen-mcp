import { z } from "zod";

const jsonRpcMethodSchema = z.object({
  method: z.string(),
});

/**
 * Extracts the JSON-RPC method name from an MCP request body when present.
 * Returns null for empty bodies, batches, or non-objects — never throws.
 */
export function getMcpMethodFromBody(body: unknown): string | null {
  const parsed = jsonRpcMethodSchema.safeParse(body);

  return parsed.success ? parsed.data.method : null;
}

const toolsCallParamsSchema = z.object({
  name: z.string(),
});

const toolsCallBodySchema = z.object({
  method: z.literal("tools/call"),
  params: toolsCallParamsSchema,
});

/**
 * Extracts the tool name from a `tools/call` JSON-RPC request body.
 * Returns null for other methods or malformed bodies — never throws.
 */
export function getToolNameFromCallBody(body: unknown): string | null {
  const parsed = toolsCallBodySchema.safeParse(body);

  return parsed.success ? parsed.data.params.name : null;
}

const toolsListResultSchema = z.object({
  tools: z.array(z.object({ name: z.string() })),
});

/**
 * Reads tool names from a `tools/list` JSON-RPC response result when the shape
 * matches. Returns null otherwise (e.g. errors, other methods).
 */
export function getToolNamesFromListResult(result: unknown): string[] | null {
  const parsed = toolsListResultSchema.safeParse(result);

  return parsed.success ? parsed.data.tools.map((tool) => tool.name) : null;
}

const toolResultMetaSchema = z.object({
  _meta: z.object({
    "mcp/www_authenticate": z.array(z.string()).min(1),
  }),
});

/** True when a JSON-RPC result carries a tool-level OAuth WWW-Authenticate challenge. */
export function getHasToolAuthChallenge(result: unknown): boolean {
  return toolResultMetaSchema.safeParse(result).success;
}

const MAX_PROTOCOL_VERSION_LOG_LENGTH = 48;
const MAX_TRANSPORT_ERROR_LOG_LENGTH = 180;

/**
 * Normalizes an incoming `MCP-Protocol-Version` header for single-line logs.
 * Returns null when absent or empty; strips whitespace and non-ASCII bytes so
 * untrusted headers can never forge log fields.
 */
export function getMcpProtocolVersionFromHeader(
  rawHeader: string | string[] | undefined,
): string | null {
  const firstValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

  if (firstValue == null) {
    return null;
  }

  const sanitized = firstValue
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^\x21-\x7E]/g, "")
    .slice(0, MAX_PROTOCOL_VERSION_LOG_LENGTH);

  return sanitized.length > 0 ? sanitized : null;
}

/**
 * Formats an SDK transport error message for single-line diagnostic logging on
 * 4xx/5xx responses while redacting any accidental bearer or API-key literals.
 */
export function sanitizeMcpTransportErrorReason(err: unknown): string | null {
  const rawMessage =
    err instanceof Error ? err.message : typeof err === "string" ? err : null;

  if (rawMessage == null) {
    return null;
  }

  const sanitized = rawMessage
    .replace(/\s+/g, " ")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\bsk_[A-Za-z0-9_-]+/g, "[redacted]")
    .trim()
    .slice(0, MAX_TRANSPORT_ERROR_LOG_LENGTH);

  return sanitized.length > 0 ? sanitized : null;
}

export type McpRequestLogFields = {
  method: string | null;
  httpStatus: number | null;
  hasAuthorization: boolean;
  toolNames?: string[] | null | undefined;
  authChallengeEmitted?: boolean | undefined;
  protocolVersion?: string | null | undefined;
  transportError?: string | null | undefined;
};

/**
 * Formats a Cloud Logging JSON discovery/auth log line. Never includes tokens,
 * Authorization values, cookies, or tool result bodies — only method, status,
 * whether a bearer was present, and (for tools/list) tool count + names.
 */
export function formatMcpRequestLogLine({
  method,
  httpStatus,
  hasAuthorization,
  toolNames,
  authChallengeEmitted,
  protocolVersion,
  transportError,
}: McpRequestLogFields): string {
  const severity = httpStatus != null && httpStatus >= 500 ? "ERROR" : "INFO";
  const payload: Record<string, unknown> = {
    severity,
    service: "videogen-mcp",
    timestamp: new Date().toISOString(),
    method: method ?? "unknown",
    httpStatus: httpStatus ?? "pending",
    hasAuthorization,
  };

  if (protocolVersion != null && protocolVersion.length > 0) {
    payload.protocolVersion = protocolVersion;
  }

  if (toolNames != null) {
    payload.toolCount = toolNames.length;
    payload.toolNames = toolNames;
  }

  if (authChallengeEmitted != null) {
    payload.authChallengeEmitted = authChallengeEmitted;
  }

  if (
    transportError != null &&
    transportError.length > 0 &&
    httpStatus != null &&
    httpStatus >= 400
  ) {
    payload.transportError = transportError;
  }

  return `${JSON.stringify(payload)}\n`;
}

/**
 * Writes a Cloud Logging structured JSON line to stdout so Cloud Run honors the
 * explicit `severity` instead of promoting stderr plain text to WARNING.
 */
export function logMcpRequest(fields: McpRequestLogFields): void {
  process.stdout.write(formatMcpRequestLogLine(fields));
}
