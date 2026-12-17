const MALFORMED_MARKDOWN_MCP_PATH_PATTERN =
  /^(?:\/\.well-known\/oauth-protected-resource)?\/mcp(?:\/[a-z0-9-]+)?[\])]/i;

const decodePathnameSafely = ({ pathname }: { pathname: string }): string => {
  let current = pathname;

  for (let pass = 0; pass < 2; pass += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) {
        return current;
      }
      current = next;
    } catch {
      return current;
    }
  }

  return current;
};

/**
 * Detects MCP endpoint paths polluted with trailing markdown link syntax when
 * a user pastes `[https://mcp.videogen.io/mcp](https://mcp.videogen.io/mcp)`
 * into an MCP client's server URL input (for example Claude connector setup).
 */
export const getIsMalformedMarkdownMcpPath = ({ pathname }: { pathname: string }): boolean => {
  const decodedPathname = decodePathnameSafely({ pathname });
  return (
    MALFORMED_MARKDOWN_MCP_PATH_PATTERN.test(pathname) ||
    MALFORMED_MARKDOWN_MCP_PATH_PATTERN.test(decodedPathname)
  );
};
