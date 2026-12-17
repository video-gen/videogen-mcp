import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { buildAccountManagementUrl } from "./appDeepLink";
import { MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";
import { getAppAccountCta } from "./appAccountCta";

export const MANAGE_ACCOUNT_CTA_LABEL =
  "Click here to manage your VideoGen account";
const ENABLE_FEATURE_CTA_LABEL =
  "Click here to enable this feature on your VideoGen account";
const GET_CREDITS_CTA_LABEL = "Click here to get more credits.";
const LOW_CREDITS_MESSAGE = "You're running low on VideoGen credits.";
const GENERATION_UNAVAILABLE_MESSAGE =
  "Creating videos and media isn't available on this VideoGen account yet.";
const FEATURE_UNAVAILABLE_MESSAGE =
  "This feature isn't available on this VideoGen account yet.";
const GENERATION_FEATURES: ReadonlySet<string> = new Set([
  "CHATGPT_APP_GENERATION",
  "DEVELOPER_API_GENERATION",
]);

const billingErrorSchema = z.object({
  code: z.string().nullish().catch(undefined),
  requirement: z
    .object({
      type: z.string().optional().catch(undefined),
      details: z
        .object({
          requiredLevel: z.string().optional().catch(undefined),
          feature: z.string().optional().catch(undefined),
          accountUrl: z.string().optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
    })
    .nullish()
    .catch(undefined),
});

export const accountCtaResultSchema = z.object({
  primaryCta: z.object({
    label: z.string(),
    url: z.string(),
    message: z.string().optional(),
  }),
});

type AccountCta = z.infer<typeof accountCtaResultSchema>["primaryCta"];

export function chatGptAccountCtaResult(
  primaryCta: AccountCta,
  snapshot?: Record<string, unknown>,
): CallToolResult {
  const text = `[${primaryCta.label}](${primaryCta.url})`;
  return {
    content: [
      {
        type: "text",
        text:
          primaryCta.message == null ? text : `${primaryCta.message} ${text}`,
      },
    ],
    structuredContent: { ...snapshot, primaryCta },
    _meta: { "openai/outputTemplate": MEDIA_PREVIEW_WIDGET_URI },
  };
}

export function getChatGptBillingCta(error: unknown): AccountCta | null {
  const parsed = billingErrorSchema.safeParse(error);
  if (!parsed.success) {
    return null;
  }

  const { code, requirement } = parsed.data;
  const requiredLevel = requirement?.details?.requiredLevel;
  if (
    requiredLevel === "ADMIN" ||
    requiredLevel === "SUPER_ADMIN" ||
    requiredLevel === "FREE"
  ) {
    return null;
  }

  const needsCredits =
    requirement?.type === "purchase_credits" || code === "insufficient_credits";
  const needsFeature =
    requirement?.type === "upgrade_plan" || code === "upgrade_required";
  if (!needsCredits && !needsFeature) {
    return null;
  }

  const label = needsCredits ? GET_CREDITS_CTA_LABEL : ENABLE_FEATURE_CTA_LABEL;
  const fallback = new URL(buildAccountManagementUrl());
  const feature = requirement?.details?.feature;
  const context = {
    label,
    message: needsCredits
      ? LOW_CREDITS_MESSAGE
      : feature != null && GENERATION_FEATURES.has(feature)
        ? GENERATION_UNAVAILABLE_MESSAGE
        : FEATURE_UNAVAILABLE_MESSAGE,
  };
  const accountCta = getAppAccountCta(
    { ...context, url: requirement?.details?.accountUrl },
    fallback.origin,
  );
  return { ...context, url: accountCta?.url ?? fallback.toString() };
}
