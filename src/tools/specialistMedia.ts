import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MEDIA_PREVIEW_TOOL_META } from "../appWidget";
import type { GetVideoGenClient } from "../client";
import type { McpOperations } from "../operations";
import {
  AI_IMAGE_GENERATOR_TOOL_NAMES,
  BACKGROUND_REMOVER_TOOL_NAMES,
  type McpPluginProfile,
} from "../pluginProfile";
import { registerAccountTools } from "./account";
import { registerChatgptAttachmentTools } from "./chatgptAttachments";
import { registerEntityTools } from "./entities";
import { registerFileTools } from "./files";
import { registerMediaToolTools } from "./mediaTools";
import { registerMediaPreviewWidget } from "./mediaPreviewWidget";

/** Reuse the live operations, removing unrelated handlers as well as discovery entries. */
export function registerSpecialistMediaTools(
  server: McpServer,
  getClient: GetVideoGenClient,
  operations: McpOperations,
  profile: Exclude<McpPluginProfile, "VIDEOGEN">,
): void {
  const isImageGenerator = profile === "AI_IMAGE_GENERATOR";
  const allowed: ReadonlySet<string> = new Set(
    isImageGenerator
      ? AI_IMAGE_GENERATOR_TOOL_NAMES
      : BACKGROUND_REMOVER_TOOL_NAMES,
  );
  const originalRegisterTool = server.registerTool.bind(server);
  const previewOperations: McpOperations = {
    ...operations,
    runComposite: (args) =>
      operations.runComposite({ ...args, attachMediaPreviewWidget: true }),
  };
  server.registerTool = (name, config, handler) => {
    const tool = originalRegisterTool(name, config, handler);
    if (!allowed.has(name)) tool.remove();
    return tool;
  };
  try {
    registerMediaToolTools(server, getClient, previewOperations, null);
    registerFileTools(
      server,
      getClient,
      "HOSTED",
      previewOperations,
      MEDIA_PREVIEW_TOOL_META,
      "CHATGPT_APP",
    );
    registerAccountTools(server, getClient, previewOperations);
    if (isImageGenerator)
      registerEntityTools(server, getClient, previewOperations);
  } finally {
    server.registerTool = originalRegisterTool;
  }
  registerMediaPreviewWidget(server);

  registerChatgptAttachmentTools(server, getClient, operations, profile);
}
