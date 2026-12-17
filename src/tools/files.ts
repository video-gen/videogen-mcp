import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getHydratedFile, uploadFile } from "@videogen/sdk";
import { z } from "zod";
import type { McpExecutionMode } from "../buildServer";
import { MEDIA_PREVIEW_TOOL_META } from "../appWidget";
import type { GetVideoGenClient } from "../client";
import type { McpHostSurface } from "../hostSurface";
import {
  createFileUploadInputSchema,
  getFileInputSchema,
  listFilesInputSchema,
  uploadFileHostedInputSchema,
  uploadFileLocalInputSchema,
} from "../inputSchemas";
import {
  type McpOperations,
  HOSTED_PROXY_SAFE_MAX_WAIT_MS,
  dropUndefined,
  extractControls,
} from "../operations";
import {
  fileOutputSchema,
  fileUploadOutputSchema,
  listFilesOutputSchema,
} from "../outputSchemas";
import { errorResult } from "../result";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  WRITE_PRIVATE_TOOL_ANNOTATIONS,
} from "../toolAnnotations";

/**
 * Upper bound on the decoded size of an inline (base64) upload on the HOSTED
 * server. Inline bytes travel through the MCP host's context window, so this is
 * for small assets (images, logos, short audio) — larger files should be
 * uploaded through `create_file_upload` (pre-signed URL + client-side PUT) and
 * referenced by id. Kept below the HTTP transport's ~4MB body cap (base64
 * inflates by ~33%) so this friendly error fires before the transport rejects
 * the raw body with a generic size error.
 */
const MAX_INLINE_UPLOAD_BYTES = 2 * 1024 * 1024;

const fileSourceStatusSchema = z.object({ status: z.string().optional() }).nullish();

const readyFileSchema = z.object({
  downloadSource: fileSourceStatusSchema,
  previewSource: fileSourceStatusSchema,
});

/**
 * A freshly uploaded file is usable once any downloadable or preview rendition
 * has finished processing. Mirrors the readiness check the SDK's `uploadFile`
 * helper uses after PUTting bytes.
 */
function fileHasReadySource(snapshot: unknown): boolean {
  const result = readyFileSchema.safeParse(snapshot);

  if (!result.success) {
    return false;
  }

  return (
    result.data.downloadSource?.status === "ready" || result.data.previewSource?.status === "ready"
  );
}

const APP_ONLY_TOOL_VISIBILITY = ["app"];

/**
 * ChatGPT's model can see a photo's filename, not its bytes. `upload_file` and
 * `create_file_upload` stay callable by the uploader widget (`visibility: app`)
 * and disappear from the model, so a filename cannot reserve an empty file.
 */
function readMetaResourceUri(meta: object | null): string | null {
  if (meta == null || !("ui" in meta)) {
    return null;
  }

  const existingUi = meta.ui;

  if (typeof existingUi !== "object" || existingUi == null || !("resourceUri" in existingUi)) {
    return null;
  }

  return typeof existingUi.resourceUri === "string" ? existingUi.resourceUri : null;
}

function chatgptAppOnlyToolMeta(meta: object | null): {
  ui: { visibility: string[]; resourceUri?: string };
  "openai/widgetAccessible": true;
} {
  const resourceUri = readMetaResourceUri(meta);

  return {
    ...(meta ?? {}),
    ui: {
      ...(resourceUri != null ? { resourceUri } : {}),
      visibility: APP_ONLY_TOOL_VISIBILITY,
    },
    "openai/widgetAccessible": true,
  };
}

const getLocalFileReadErrorMessage = (err: unknown): string => {
  const code =
    err != null && typeof err === "object" && "code" in err && typeof err.code === "string"
      ? err.code
      : null;

  switch (code) {
    case "ENOENT": {
      return "File not found at the provided filePath.";
    }
    case "EACCES":
    case "EPERM": {
      return "Permission denied reading the provided filePath.";
    }
    case "EISDIR": {
      return "The provided filePath is a directory, not a file.";
    }
    default: {
      return "Could not read the file at the provided filePath.";
    }
  }
};

export function registerFileTools(
  server: McpServer,
  getClient: GetVideoGenClient,
  executionMode: McpExecutionMode,
  { respondSdk, awaitReady }: McpOperations,
  mediaPreviewMeta: typeof MEDIA_PREVIEW_TOOL_META | null,
  hostSurface: McpHostSurface,
): void {
  const hideDirectUploadsFromModel = executionMode === "HOSTED" && hostSurface === "CHATGPT_APP";
  if (mediaPreviewMeta != null) {
    server.registerTool(
      "show_media_preview",
      {
        title: "Show media preview",
        description:
          "Display actual VideoGen images, video, or audio in the conversation. After generation or export succeeds, call this with the returned file ids to show the finished results. Also use it for existing files found with list_files. Fetches fresh authorized file URLs; it does not generate, modify, or publish anything. Use file ids from VideoGen results, not invented URLs or substitute illustrations.",
        inputSchema: {
          fileIds: z.array(z.string().min(1)).min(1).max(12).describe("Completed VideoGen file ids (vg_file_...) to display."),
        },
        outputSchema: { results: z.array(z.object({ file: fileOutputSchema })) },
        annotations: READ_ONLY_TOOL_ANNOTATIONS,
        _meta: mediaPreviewMeta,
      },
      async ({ fileIds }) =>
        await respondSdk(async () => ({
          results: await Promise.all(
            [...new Set(fileIds)].map(async (fileId) => ({
              file: await getHydratedFile({ client: getClient(), fileId }),
            })),
          ),
        })),
    );
  }

  const uploadFileMeta =
    mediaPreviewMeta == null
      ? null
      : {
          ...mediaPreviewMeta,
          "openai/toolInvocation/invoking": "Uploading file…",
          "openai/toolInvocation/invoked": "File ready",
        };

  const mediaPreviewToolFields =
    uploadFileMeta == null
      ? {}
      : {
          _meta: hideDirectUploadsFromModel ? chatgptAppOnlyToolMeta(uploadFileMeta) : uploadFileMeta,
        };

  const finalizeUpload = async ({
    bytes,
    displayName,
    type,
  }: {
    bytes: Uint8Array;
    displayName: string;
    type: "IMAGE" | "VIDEO" | "AUDIO" | undefined;
  }): Promise<CallToolResult> =>
    await respondSdk(() =>
      uploadFile({
        client: getClient(),
        data: bytes,
        displayName,
        ...(type != null ? { type } : {}),
        // Hosted MCP sits behind Cloudflare's ~100s proxy read timeout. Cap the
        // SDK's post-PUT poll so we fail with a clear error instead of a 524.
        ...(executionMode === "HOSTED" ? { timeoutMs: HOSTED_PROXY_SAFE_MAX_WAIT_MS } : {}),
      }),
    );

  if (executionMode === "LOCAL") {
    // On stdio the server runs on the caller's own machine, so it can read the
    // source straight from the local filesystem by path.
    server.registerTool(
      "upload_file",
      {
        title: "Upload file",
        description:
          "Upload a local file to VideoGen and wait until it is processed. Returns the file with its id (vg_file_...) and signed URLs. Use the returned fileId for voiceover_to_video, slideshow_to_video, logos, or B-roll. To upload a remote asset, download it first and pass its local path.",
        inputSchema: uploadFileLocalInputSchema,
        outputSchema: fileOutputSchema,
        annotations: WRITE_PRIVATE_TOOL_ANNOTATIONS,
        ...mediaPreviewToolFields,
      },
      async (args) => {
        if (args.filePath.length === 0) {
          return errorResult("Provide a filePath (absolute path to a local file) to upload.");
        }

        const read = await (async (): Promise<
          { ok: true; bytes: Uint8Array; inferredName: string } | { ok: false; err: unknown }
        > => {
          try {
            const buffer = await readFile(args.filePath);

            return {
              ok: true,
              bytes: new Uint8Array(buffer),
              inferredName: basename(args.filePath),
            };
          } catch (err: unknown) {
            return { ok: false, err };
          }
        })();

        if (!read.ok) {
          return errorResult(getLocalFileReadErrorMessage(read.err));
        }

        const displayName =
          args.displayName != null && args.displayName.length > 0
            ? args.displayName
            : read.inferredName;

        return await finalizeUpload({ bytes: read.bytes, displayName, type: args.type });
      },
    );
  } else {
    // On the shared HOSTED server there is no caller filesystem to read from, so
    // small files come in as inline base64 (the only in-band way to move bytes
    // through a remote MCP tool call). This is safe — we accept bytes directly
    // and never fetch a caller-supplied URL — but inline bytes pass through the
    // host's context window, so it is capped to small assets; larger files use
    // `create_file_upload` (pre-signed URL + client-side PUT).
    server.registerTool(
      "upload_file",
      {
        title: "Upload file",
        description: hideDirectUploadsFromModel
          ? "Widget-only. A photo attached in ChatGPT is not base64, and a filename does not upload it. Use import_file for the selected attachment, then poll get_file_import until succeeded."
          : "Upload a small file (image, logo, or short audio) to VideoGen by passing its base64-encoded contents, and wait until it is processed. Returns the file with its id (vg_file_...) and signed URLs. Use the returned fileId for voiceover_to_video, slideshow_to_video, logos, or B-roll. For large files, use create_file_upload instead.",
        inputSchema: uploadFileHostedInputSchema,
        outputSchema: fileOutputSchema,
        annotations: WRITE_PRIVATE_TOOL_ANNOTATIONS,
        ...mediaPreviewToolFields,
      },
      async (args) => {
        if (args.fileData.length === 0) {
          return errorResult("Provide fileData (base64-encoded file contents) to upload.");
        }

        const bytes = new Uint8Array(Buffer.from(args.fileData, "base64"));

        if (bytes.length === 0) {
          return errorResult("fileData could not be decoded. Provide valid base64 file contents.");
        }

        if (bytes.length > MAX_INLINE_UPLOAD_BYTES) {
          return errorResult(
            "This file is too large to upload inline. Use create_file_upload to get a pre-signed URL, PUT the bytes to it, then pass the returned fileId.",
          );
        }

        const displayName =
          args.displayName != null && args.displayName.length > 0 ? args.displayName : "upload";

        return await finalizeUpload({ bytes, displayName, type: args.type });
      },
    );
  }

  // Pre-signed upload: the reliable path for large files and for hosts that can
  // PUT bytes out-of-band (e.g. a code sandbox running curl). Returns
  // { fileId, uploadUrl }; the CLIENT PUTs the raw bytes to `uploadUrl`. We only
  // ever hand out a short-lived URL to our own storage and never fetch a
  // caller-supplied URL ourselves, so there is no SSRF surface.
  server.registerTool(
    "create_file_upload",
    {
      title: "Create file upload",
      description: hideDirectUploadsFromModel
        ? "Widget-only. Do not call this to import a photo attached in ChatGPT. A display name does not contain the file bytes, so this leaves an empty file. Use import_file for the selected attachment, then poll get_file_import until succeeded."
        : "Start an upload for a large file, or when file bytes cannot be inlined. Returns { fileId, uploadUrl }. PUT the raw file bytes to uploadUrl with NO Authorization header (it is a short-lived pre-signed URL). Then call get_file with { fileId, wait: true } to wait until processing finishes, and pass the returned fileId to workflows, tools, logos, or B-roll. For small files, prefer upload_file.",
      inputSchema: createFileUploadInputSchema,
      outputSchema: fileUploadOutputSchema,
      annotations: WRITE_PRIVATE_TOOL_ANNOTATIONS,
      ...(hideDirectUploadsFromModel
        ? { _meta: chatgptAppOnlyToolMeta(null) }
        : {}),
    },
    async (args) =>
      await respondSdk(() =>
        getClient().files.createFileUpload(
          dropUndefined({
            displayName: args.displayName,
            type: args.type,
            isTemporary: args.isTemporary,
          }),
        ),
      ),
  );

  // Do not attach the media-preview widget here. The ChatGPT preview iframe
  // rehydrates signed URLs by calling get_file via `window.openai.callTool`;
  // an outputTemplate on this tool would spawn a new empty widget in the chat
  // for every rehydrate.
  server.registerTool(
    "get_file",
    {
      title: "Get file",
      description:
        "Fetch a file by id with freshly hydrated (non-expired) signed URLs for its thumbnail, preview, and download renditions. Set wait: true to poll until the file finishes processing — use this right after PUTting bytes to a create_file_upload URL.",
      inputSchema: getFileInputSchema,
      outputSchema: fileOutputSchema,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (args) => {
      if (args.wait === true) {
        return await awaitReady({
          poll: () => getClient().files.hydrateFile({ fileId: args.fileId }),
          isReady: fileHasReadySource,
          controls: extractControls({
            wait: args.wait,
            pollIntervalMs: args.pollIntervalMs,
            timeoutMs: args.timeoutMs,
          }),
        });
      }

      return await respondSdk(() =>
        getHydratedFile({ client: getClient(), fileId: args.fileId }),
      );
    },
  );

  server.registerTool(
    "list_files",
    {
      title: "List files",
      description: "List files visible to the current API key.",
      inputSchema: listFilesInputSchema,
      outputSchema: listFilesOutputSchema,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (args) => await respondSdk(() => getClient().files.getFiles(dropUndefined(args))),
  );
}
