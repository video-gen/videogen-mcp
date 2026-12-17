import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MEDIA_PREVIEW_TOOL_META } from "./appWidget";
import type { McpExecutionMode } from "./buildServer";
import type { GetVideoGenClient } from "./client";
import { registerGuidance } from "./guidance/registerGuidance";
import type { McpHostSurface } from "./hostSurface";
import type { McpOperations } from "./operations";
import { registerBillingTools } from "./tools/billing";
import { registerAccountTools } from "./tools/account";
import { registerAppDeepLinkTool } from "./tools/appDeepLink";
import { registerAssistantTools } from "./tools/assistant";
import { registerEntityTools } from "./tools/entities";
import { registerFileTools } from "./tools/files";
import { registerChatgptAttachmentTools } from "./tools/chatgptAttachments";
import { registerFileUrlImportTools } from "./tools/fileUrlImports";
import { registerHomeWidget } from "./tools/homeWidget";
import { registerMediaPreviewWidget } from "./tools/mediaPreviewWidget";
import { registerMediaToolTools } from "./tools/mediaTools";
import { registerProjectTools } from "./tools/projects";
import { registerResourceTools } from "./tools/resources";
import { registerUploadWidget } from "./tools/uploadWidget";
import { registerWorkflowTools } from "./tools/workflows";

export function registerTools(
  server: McpServer,
  getClient: GetVideoGenClient,
  executionMode: McpExecutionMode,
  operations: McpOperations,
  hostSurface: McpHostSurface,
): void {
  const mediaPreviewMeta = executionMode === "HOSTED" ? MEDIA_PREVIEW_TOOL_META : null;

  // Public docs (no API credential). Register first so discovery lists them
  // ahead of credit-spending tools.
  registerGuidance(server, hostSurface);

  registerWorkflowTools(server, getClient, operations);
  registerMediaToolTools(server, getClient, operations, mediaPreviewMeta);
  registerProjectTools(server, getClient, operations, mediaPreviewMeta);
  registerAssistantTools(server, getClient, operations);
  registerFileTools(server, getClient, executionMode, operations, mediaPreviewMeta, hostSurface);
  registerFileUrlImportTools(server, getClient, operations);
  registerEntityTools(server, getClient, operations);
  registerResourceTools(server, getClient, operations);
  registerAccountTools(server, getClient, operations);
  registerBillingTools(server, getClient, operations, hostSurface);
  registerAppDeepLinkTool(server, hostSurface);

  // Inline UI widgets need the MCP Apps host bridge, which only the HOSTED
  // (Streamable HTTP) transport is reached through. Claude (`CLAUDE_APP`) omits
  // ChatGPT-specific `window.openai` widgets (`open_home`, `open_uploader`,
  // `import_file`) while keeping `MEDIA_PREVIEW_WIDGET_URI` for media previews
  // and direct upgrade/credit CTAs via `ui/open-link`.
  if (executionMode === "HOSTED") {
    if (hostSurface === "CHATGPT_APP") {
      registerChatgptAttachmentTools(server, getClient, operations);
    }
    if (hostSurface !== "CLAUDE_APP") {
      registerHomeWidget(server);
      registerUploadWidget(server, hostSurface);
    }
    registerMediaPreviewWidget(server);
  }
}
