import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  formatAttachmentImportRejection,
  isAllowedChatgptAttachmentImportUrl,
} from "../chatgptAttachmentImport";
import type { GetVideoGenClient } from "../client";
import { chatgptAttachmentFileSchema } from "../inputSchemas";
import type { McpOperations } from "../operations";
import { fileOutputSchema } from "../outputSchemas";
import type { McpPluginProfile } from "../pluginProfile";
import { errorResult } from "../result";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  WRITE_PRIVATE_TOOL_ANNOTATIONS,
} from "../toolAnnotations";

/** Submit attachment URLs to the isolated importer; never fetch file bytes here. */
export function registerChatgptAttachmentTools(
  server: McpServer,
  getClient: GetVideoGenClient,
  operations: McpOperations,
  profile: McpPluginProfile = "VIDEOGEN",
): void {
  const isImageGenerator = profile === "AI_IMAGE_GENERATOR";
  const isVideogen = profile === "VIDEOGEN";
  server.registerTool(
    "import_file",
    {
      title: isVideogen
        ? "Import a ChatGPT attachment"
        : isImageGenerator
          ? "Import an image"
          : "Import a background-removal file",
      description: isVideogen
        ? "Import only the ChatGPT attachment the user selected for their VideoGen task. ChatGPT provides the file object directly. Returns fileImportId immediately; poll get_file_import until succeeded and use its actual fileId before generation or editing. Import does not start paid generation."
        : isImageGenerator
          ? "Import only the image attachment the user selected for image generation, editing, upscaling, or background removal. ChatGPT provides the file object directly. Returns fileImportId immediately; poll get_file_import and use its successful fileId. Import does not start paid generation."
          : "Import only the image or video attachment the user selected for background removal. ChatGPT provides the file object directly. Returns fileImportId immediately; poll get_file_import, then pass the successful fileId to the matching background-removal tool. Import does not remove a background or start paid generation.",
      inputSchema: { file: chatgptAttachmentFileSchema },
      outputSchema: { fileImportId: z.string() },
      annotations: WRITE_PRIVATE_TOOL_ANNOTATIONS,
      _meta: { "openai/fileParams": ["file"] },
    },
    async ({ file }) => {
      if (!isAllowedChatgptAttachmentImportUrl(file.download_url)) {
        process.stderr.write(
          formatAttachmentImportRejection(file.download_url),
        );
        return errorResult(
          "ChatGPT did not provide a supported attachment download URL. Reattach the file in ChatGPT and try again.",
        );
      }
      return await operations.respondSdk(() =>
        getClient().files.createFileUrlImport({ url: file.download_url }),
      );
    },
  );

  server.registerTool(
    "get_file_import",
    {
      title: isVideogen
        ? "Get attachment import"
        : isImageGenerator
          ? "Get image import"
          : "Get background-removal file import",
      description:
        "Poll the fileImportId from import_file. Wait for succeeded before processing the file; use its fileId and actual file type. Stop on failed or cancelled and show the error. Never start the same import again while it is pending or running.",
      inputSchema: { fileImportId: z.string().min(1) },
      outputSchema: {
        fileImportId: z.string(),
        status: z.enum([
          "pending",
          "running",
          "succeeded",
          "failed",
          "cancelled",
        ]),
        progressPercentage: z.number(),
        attemptIndex: z.number(),
        fileId: z.string().nullable(),
        file: fileOutputSchema.nullable(),
        error: z.object({ message: z.string() }).passthrough().nullable(),
      },
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (args) =>
      await operations.respondSdk(() =>
        getClient().files.getFileUrlImport(args),
      ),
  );
}
