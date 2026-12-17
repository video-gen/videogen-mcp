import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatMcpAiStylePresetExamplesMarkdown } from "../adapters/aiStylePresetExamples";
import {
  CHATGPT_APP_CREDITS_GUIDANCE,
  CLAUDE_APP_CREDITS_GUIDANCE,
  type McpHostSurface,
  STANDARD_MCP_CREDITS_GUIDANCE,
} from "../hostSurface";

export type GuidanceDocument = {
  id: string;
  uri: string;
  resourceName: string;
  toolName: string;
  title: string;
  description: string;
  markdown: string;
};

/**
 * Markdown lives next to this module under `src/guidance/` in development / tests.
 * The published bundle inlines this file into `dist/index.js` / `dist/http.js`, so
 * build copies the same `.md` files to `dist/guidance/` for runtime reads.
 */
function resolveGuidanceDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const siblingMarker = join(here, "getting-started.md");
  if (existsSync(siblingMarker)) {
    return here;
  }

  const bundledDir = join(here, "guidance");
  const bundledMarker = join(bundledDir, "getting-started.md");
  if (existsSync(bundledMarker)) {
    return bundledDir;
  }

  throw new Error(
    `VideoGen MCP guidance markdown not found next to ${here} or under ${bundledDir}`,
  );
}

function loadMarkdown(filename: string): string {
  return readFileSync(join(resolveGuidanceDir(), filename), "utf8");
}

const CREDITS_GUIDANCE_BLOCK_PATTERN =
  /<!-- mcp-host-credits-guidance -->[\s\S]*?<!-- \/mcp-host-credits-guidance -->/;

const UPLOAD_GUIDANCE_BLOCK_PATTERN =
  /<!-- mcp-host-upload-guidance -->[\s\S]*?<!-- \/mcp-host-upload-guidance -->/;

const STANDARD_UPLOAD_GUIDANCE = `- **ChatGPT (hosted)**: call \`open_uploader\`. Pass only attachments the user selected for the current VideoGen task in \`files\`; ask which files to use if unclear. A filename is not the file and does not upload it.
- **Hosted remote**: \`upload_file\` with inline base64 for small files, or \`create_file_upload\` then \`PUT\` bytes to the returned URL, then \`get_file\` with \`wait: true\`.
- **Local stdio**: \`upload_file\` with a local \`filePath\`.`;

const CHATGPT_APP_UPLOAD_GUIDANCE = `- For a user-selected ChatGPT attachment, call \`import_file\` with that attachment, then poll \`get_file_import\` until succeeded. Use the returned \`fileId\`; stop on failed or cancelled. Never restart a pending import or treat a filename as uploaded bytes.
- Call \`open_uploader\` without \`files\` only when the user needs to choose a file from their device. Wait for its actual uploaded file ID, not its launch status.`;

const CLAUDE_APP_UPLOAD_GUIDANCE = `- **Small files (up to 2 MB)**: call \`upload_file\` with inline base64 bytes.
- **Larger files**: call \`create_file_upload\`, \`PUT\` the raw bytes to the returned pre-signed URL without an \`Authorization\` header, then call \`get_file\` with \`wait: true\`.
- **If the host cannot transfer attachment bytes**: ask the user to upload the file in VideoGen (\`get_app_deep_link\` with \`NAVIGATE\` → \`MEDIA\`), then reference it via \`list_files\`. Never treat a filename as an uploaded \`fileId\`.`;

const AI_STYLE_EXAMPLES_BLOCK_PATTERN =
  /<!-- mcp-ai-style-examples -->[\s\S]*?<!-- \/mcp-ai-style-examples -->/;

/** Inserts the full default-style table so workflow guidance can be copied verbatim. */
export const applyAiStylePresetExamples = ({
  markdown,
}: {
  markdown: string;
}): string => {
  return markdown.replace(
    AI_STYLE_EXAMPLES_BLOCK_PATTERN,
    formatMcpAiStylePresetExamplesMarkdown(),
  );
};

/** Swaps the getting-started credits block for STANDARD, ChatGPT Apps, and Claude policy. */
export const applyHostSurfaceCreditsGuidance = ({
  markdown,
  hostSurface,
}: {
  markdown: string;
  hostSurface: McpHostSurface;
}): string => {
  const replacement = (() => {
    switch (hostSurface) {
      case "CHATGPT_APP":
        return CHATGPT_APP_CREDITS_GUIDANCE;
      case "CLAUDE_APP":
        return CLAUDE_APP_CREDITS_GUIDANCE;
      case "STANDARD":
        return STANDARD_MCP_CREDITS_GUIDANCE;
    }
  })();

  if (!CREDITS_GUIDANCE_BLOCK_PATTERN.test(markdown)) {
    throw new Error(
      "getting-started.md is missing the <!-- mcp-host-credits-guidance --> block required for host-specific credits copy.",
    );
  }

  return markdown.replace(CREDITS_GUIDANCE_BLOCK_PATTERN, replacement);
};

/** Swaps upload instructions per host surface. */
export const applyHostSurfaceUploadGuidance = ({
  markdown,
  hostSurface,
}: {
  markdown: string;
  hostSurface: McpHostSurface;
}): string => {
  const replacement = (() => {
    switch (hostSurface) {
      case "CHATGPT_APP":
        return CHATGPT_APP_UPLOAD_GUIDANCE;
      case "CLAUDE_APP":
        return CLAUDE_APP_UPLOAD_GUIDANCE;
      case "STANDARD":
        return STANDARD_UPLOAD_GUIDANCE;
    }
  })();

  if (!UPLOAD_GUIDANCE_BLOCK_PATTERN.test(markdown)) {
    throw new Error(
      "getting-started.md is missing the <!-- mcp-host-upload-guidance --> block required for host-specific upload copy.",
    );
  }

  return markdown.replace(UPLOAD_GUIDANCE_BLOCK_PATTERN, replacement);
};

const BASE_GUIDANCE_DOCUMENTS: readonly Omit<GuidanceDocument, "markdown">[] = [
  {
    id: "getting-started",
    uri: "guidance://getting-started",
    resourceName: "getting_started_guidance",
    toolName: "get_getting_started_guidance",
    title: "Getting started guidance",
    description:
      "How to verify the connection, which tool to use for a video (default: prompt_to_video_clip), how long generation takes and how to poll, how to deliver and polish results, uploads, entities, and the in-app assistant. Call when connecting, before the first generation, or when the user asks what VideoGen can do.",
  },
];

const GUIDANCE_MARKDOWN_BY_ID: Record<string, string> = {
  "getting-started": loadMarkdown("getting-started.md"),
};

export const getGuidanceDocuments = ({
  hostSurface,
}: {
  hostSurface: McpHostSurface;
}): readonly GuidanceDocument[] =>
  BASE_GUIDANCE_DOCUMENTS.map((doc) => {
    const rawMarkdown = GUIDANCE_MARKDOWN_BY_ID[doc.id];
    if (rawMarkdown == null) {
      throw new Error(`Missing guidance markdown for ${doc.id}`);
    }

    const markdown = applyAiStylePresetExamples({
      markdown: applyHostSurfaceUploadGuidance({
        markdown: applyHostSurfaceCreditsGuidance({
          markdown: rawMarkdown,
          hostSurface,
        }),
        hostSurface,
      }),
    });

    return {
      ...doc,
      markdown:
        hostSurface === "STANDARD"
          ? `${markdown}\n\n${loadMarkdown("billing.md")}`
          : markdown,
    };
  });

/** STANDARD-host documents (stdio / `/mcp`). Prefer getGuidanceDocuments for ChatGPT. */
export const GUIDANCE_DOCUMENTS: readonly GuidanceDocument[] =
  getGuidanceDocuments({ hostSurface: "STANDARD" });

export const GUIDANCE_MIME_TYPE = "text/markdown";
