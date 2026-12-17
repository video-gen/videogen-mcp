/**
 * Which public MCP host surface this server instance is serving.
 *
 * - `STANDARD`: `/mcp` (hosted) and stdio `@videogen/mcp`. Commerce deep links
 *   and direct upgrade / buy-credits / enable-top-ups guidance are allowed.
 * - `CHATGPT_APP`: `/mcp/chatgpt` and specialist endpoints. Account access
 *   and credit errors carry a link back to VideoGen with the original context.
 *   Direct commerce tools and general-purpose billing actions are omitted.
 * - `CLAUDE_APP`: `/mcp/claude`. Direct upgrade / buy-credits / enable-top-ups
 *   deep links and inline CTAs are returned directly on blocked actions, while
 *   autonomous payment-order tools and ChatGPT-only widgets are omitted.
 *
 * See `.cursor/rules/chatgpt-mcp-no-commerce.mdc`.
 */
export type McpHostSurface = "STANDARD" | "CHATGPT_APP" | "CLAUDE_APP";

/** Deep-link actions that open VideoGen purchase / plan / pricing flows. */
export const MCP_COMMERCE_DEEP_LINK_ACTIONS = [
  "OPEN_UPGRADE",
  "OPEN_ENABLE_TOP_UPS",
  "OPEN_PURCHASE_CREDITS",
  "OPEN_RATE_CARD",
] as const;

export type McpCommerceDeepLinkAction = (typeof MCP_COMMERCE_DEEP_LINK_ACTIONS)[number];

const COMMERCE_DEEP_LINK_ACTION_SET: ReadonlySet<string> = new Set(MCP_COMMERCE_DEEP_LINK_ACTIONS);

export const getIsMcpCommerceDeepLinkAction = ({
  action,
}: {
  action: string;
}): boolean => COMMERCE_DEEP_LINK_ACTION_SET.has(action);

/**
 * `NAVIGATE` destinations that open billing / purchase UI. Forbidden on ChatGPT
 * even though `NAVIGATE` itself stays available for non-billing pages.
 */
export const MCP_CHATGPT_FORBIDDEN_NAVIGATE_DESTINATIONS = ["BILLING_SETTINGS"] as const;

const CHATGPT_FORBIDDEN_NAVIGATE_DESTINATION_SET: ReadonlySet<string> = new Set(
  MCP_CHATGPT_FORBIDDEN_NAVIGATE_DESTINATIONS,
);

export const getIsChatGptForbiddenNavigateDestination = ({
  destination,
}: {
  destination: string;
}): boolean => CHATGPT_FORBIDDEN_NAVIGATE_DESTINATION_SET.has(destination);

export const CHATGPT_APP_COMMERCE_DEEP_LINK_REJECTED_MESSAGE =
  "That VideoGen account action isn't available through the ChatGPT app. Use get_account_management_link to give the user a link to manage their VideoGen account.";

export const CHATGPT_ACCOUNT_CTA_INSTRUCTIONS = `Lead with the returned primaryCta. If no card appears, link its exact label and URL and include its message. For VideoGen account, higher quality, more usage, or website requests, call get_account_management_link. Wait for the user before retrying a blocked action.`;

export const STANDARD_MCP_CREDITS_GUIDANCE = `## Credits and product UI

Starting workflows, media tools, video edits, and assistant turns requires VideoGen Pro or higher. Reading, polling, uploading, and exporting work on every plan. Generation spends team credits. When a tool fails for credits or plan access, be direct: call \`get_app_deep_link\` with \`OPEN_UPGRADE\`, \`OPEN_PURCHASE_CREDITS\`, or \`OPEN_ENABLE_TOP_UPS\` as appropriate, return that URL, and walk the user into the flow in the VideoGen app. Do not claim MCP can change billing inline.

MCP never exposes \`watermarkMode\` or \`endScreenMode\`. Every generation and export uses \`AUTO\`: Free-plan results include the VideoGen watermark (and a short "Made with VideoGen" end screen on project exports). Removing that branding requires VideoGen Pro. If the user wants watermark-free output, call \`get_app_deep_link\` with \`OPEN_UPGRADE\` and walk them into Pro. After they upgrade, keep using MCP as-is; \`AUTO\` then omits branding. Do not invent those parameters or tell the user to change a workspace watermark setting.`;

export const CHATGPT_APP_CREDITS_GUIDANCE = `## Credits and account access

Generating videos and media requires a VideoGen Pro plan, and generation spends team credits. Viewing projects and files works on every plan. ${CHATGPT_ACCOUNT_CTA_INSTRUCTIONS}

MCP uses the account's branding settings. For help with branding, use get_account_management_link or the primary link from a blocked action.`;

export const CLAUDE_APP_CREDITS_GUIDANCE = `## Credits and plan upgrades

Starting workflows, media tools, video edits, and assistant turns requires VideoGen Pro or higher. Reading, polling, uploading, and exporting work on every plan. Generation spends team credits.

When a tool fails for plan access or credits, lead with the returned \`primaryCta\` (and \`secondaryCta\` when present) so the user can upgrade, buy credits, or enable auto top-ups directly in VideoGen. When the user asks to upgrade, buy credits, enable auto top-ups, view billing, or remove Free-plan branding, call \`get_app_deep_link\` with \`OPEN_UPGRADE\`, \`OPEN_PURCHASE_CREDITS\`, \`OPEN_ENABLE_TOP_UPS\`, or \`OPEN_RATE_CARD\` and share the returned URL directly. Wait for the user to finish in VideoGen before retrying a blocked action. Do not claim MCP can process payments inline.

MCP never exposes \`watermarkMode\` or \`endScreenMode\`. Every generation and export uses \`AUTO\`: Free-plan results include the VideoGen watermark (and a short "Made with VideoGen" end screen on project exports). Removing that branding requires VideoGen Pro (\`OPEN_UPGRADE\`).`;

export const getServerInstructionsForHostSurface = ({
  hostSurface,
}: {
  hostSurface: McpHostSurface;
}): string => {
  const shared = `Before setup, capability answers, or the first generation, call get_getting_started_guidance. For a full inventory, compare it with available tools; label a subset as examples.

Default to prompt_to_video_clip with one prompt for the whole video and generationMode unset; it handles single shots, cut sequences with narration, and animation up to 120s. Use other workflows only for their inputs (long verbatim script, voiceover, slides, video restyle/translate), storyboard_to_video only when asked or for scene-by-scene editing in the app, and media tools for single assets.

Generation requires Pro and spends credits. Expect images 15–60s, clips 1–3 min, motion graphics 2–5 min, workflows several minutes. Poll get_workflow_run, get_tool_execution, or get_project_export; never restart a healthy run.

Preserve inputs; ask before dropping references or raising paid quality. References may differ from outputs.

Each workflow creates a new project: keep workflowRunId, projectId, and projectUrl together; after a retry use only the new run's ids and URL. Share downloadUrl on success and show_media_preview for completed files. Built-in entities (isBuiltIn: true) work directly even with empty references; custom entities need add_entity_reference first, then pass entity ids on workflow, tool, or scene fields.

For project work, use get_project.assistantId with send_assistant_message or start_assistant_chat for a new project. Poll get_assistant_message. Honor requiresApp and approvals. Verify actual work.

MCP uses AUTO account-default branding. Never invent watermarkMode or endScreenMode inputs.`;

  switch (hostSurface) {
    case "CHATGPT_APP":
      return `${shared}

${CHATGPT_ACCOUNT_CTA_INSTRUCTIONS}`;
    case "CLAUDE_APP":
      return `${shared}

For credits or plan gates, share the returned primaryCta (and secondaryCta if present) directly, or call get_app_deep_link with OPEN_UPGRADE, OPEN_PURCHASE_CREDITS, or OPEN_ENABLE_TOP_UPS. Removing Free-plan branding requires VideoGen Pro (OPEN_UPGRADE).`;
    case "STANDARD":
      return `${shared}

For credits or plan gates, use get_app_deep_link with OPEN_UPGRADE, OPEN_PURCHASE_CREDITS, or OPEN_ENABLE_TOP_UPS. Removing Free-plan branding requires VideoGen Pro (OPEN_UPGRADE).`;
  }
};
