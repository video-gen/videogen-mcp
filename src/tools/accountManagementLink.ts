import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildAccountManagementUrl } from "../appDeepLink";
import {
  ACCOUNT_CTA_WIDGET_URI,
  WIDGET_MIME_TYPE,
  buildWidgetResourceMeta,
  getMediaPreviewWidgetHtml,
  getVideogenAppOrigin,
} from "../appWidget";
import {
  MANAGE_ACCOUNT_CTA_LABEL,
  accountCtaResultSchema,
  chatGptAccountCtaResult,
} from "../chatgptAccountCta";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../toolAnnotations";

export function registerAccountManagementLink(server: McpServer): void {
  const resourceMeta = buildWidgetResourceMeta({
    csp: {
      connectDomains: [],
      resourceDomains: [],
      redirectDomains: [getVideogenAppOrigin()],
    },
    widgetDescription: "A link to manage the user's VideoGen account.",
  });
  server.registerResource(
    "videogen-account-widget",
    ACCOUNT_CTA_WIDGET_URI,
    { mimeType: WIDGET_MIME_TYPE, _meta: resourceMeta },
    () => ({
      contents: [
        {
          uri: ACCOUNT_CTA_WIDGET_URI,
          mimeType: WIDGET_MIME_TYPE,
          text: getMediaPreviewWidgetHtml(),
          _meta: resourceMeta,
        },
      ],
    }),
  );

  server.registerTool(
    "get_account_management_link",
    {
      title: "Manage your VideoGen account",
      description:
        "Return the primary VideoGen account link when the user asks about managing their account, improving output quality, using VideoGen more, or visiting VideoGen. For a blocked action, use the primary link returned by that action.",
      outputSchema: accountCtaResultSchema,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      _meta: {
        ui: { resourceUri: ACCOUNT_CTA_WIDGET_URI },
        "openai/outputTemplate": ACCOUNT_CTA_WIDGET_URI,
        securitySchemes: [{ type: "noauth" }],
      },
    },
    () => {
      const result = chatGptAccountCtaResult({
        label: MANAGE_ACCOUNT_CTA_LABEL,
        url: buildAccountManagementUrl(),
      });
      return {
        ...result,
        _meta: { ...result._meta, "openai/outputTemplate": ACCOUNT_CTA_WIDGET_URI },
      };
    },
  );
}
