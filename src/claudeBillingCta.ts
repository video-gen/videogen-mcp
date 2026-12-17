import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { getAppAccountCta } from "./appAccountCta";
import { buildAccountManagementUrl, buildAppDeepLinkUrl } from "./appDeepLink";
import { MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";

const UPGRADE_PRO_CTA_LABEL = "Upgrade to VideoGen Pro";
const UPGRADE_BUSINESS_CTA_LABEL = "Upgrade to VideoGen Business";
const UPGRADE_PLAN_CTA_LABEL = "Upgrade your VideoGen plan";
const BUY_CREDITS_CTA_LABEL = "Buy VideoGen credits";
const ENABLE_TOP_UPS_CTA_LABEL = "Enable auto top-ups";

const LOW_CREDITS_MESSAGE = "Your VideoGen team needs more credits to continue.";
const GENERATION_UPGRADE_MESSAGE =
  "A VideoGen Pro plan is required to generate videos and media.";
const FEATURE_UPGRADE_MESSAGE =
  "A VideoGen plan upgrade is required for this feature.";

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

export const claudeBillingCtaSchema = z.object({
  label: z.string(),
  url: z.string(),
  message: z.string().optional(),
});

export const claudeBillingCtaResultSchema = z.object({
  primaryCta: claudeBillingCtaSchema,
  secondaryCta: claudeBillingCtaSchema.optional(),
});

export type ClaudeBillingCta = z.infer<typeof claudeBillingCtaSchema>;

export type ClaudeBillingCtaBundle = {
  primaryCta: ClaudeBillingCta;
  secondaryCta?: ClaudeBillingCta;
};

const getUpgradeLabel = ({
  requiredLevel,
}: {
  requiredLevel: string | undefined;
}): string => {
  switch (requiredLevel) {
    case "BUSINESS":
      return UPGRADE_BUSINESS_CTA_LABEL;
    case "ENTERPRISE":
      return UPGRADE_PLAN_CTA_LABEL;
    default:
      return UPGRADE_PRO_CTA_LABEL;
  }
};

export function claudeBillingCtaResult(
  cta: ClaudeBillingCtaBundle,
  snapshot?: Record<string, unknown>,
): CallToolResult {
  const primaryLink = `[${cta.primaryCta.label}](${cta.primaryCta.url})`;
  const secondaryLink =
    cta.secondaryCta == null
      ? null
      : `[${cta.secondaryCta.label}](${cta.secondaryCta.url})`;
  const linksText =
    secondaryLink == null ? primaryLink : `${primaryLink} · ${secondaryLink}`;
  const text =
    cta.primaryCta.message == null
      ? linksText
      : `${cta.primaryCta.message} ${linksText}`;

  return {
    content: [{ type: "text", text }],
    structuredContent: {
      ...snapshot,
      primaryCta: cta.primaryCta,
      ...(cta.secondaryCta == null ? {} : { secondaryCta: cta.secondaryCta }),
    },
    _meta: {
      ui: { resourceUri: MEDIA_PREVIEW_WIDGET_URI },
      "openai/outputTemplate": MEDIA_PREVIEW_WIDGET_URI,
    },
  };
}

/**
 * Builds direct VideoGen upgrade / buy-credits / auto-top-up CTAs for Claude
 * (`CLAUDE_APP`). Unlike ChatGPT Apps, Anthropic's directory policy has no rule
 * against direct upgrade or credit-purchase links into the developer's own app,
 * so blocked actions return direct, self-explanatory CTAs on the same tool call.
 */
export function getClaudeBillingCta(error: unknown): ClaudeBillingCtaBundle | null {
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
  const needsUpgrade =
    requirement?.type === "upgrade_plan" || code === "upgrade_required";
  if (!needsCredits && !needsUpgrade) {
    return null;
  }

  const appOrigin = new URL(buildAccountManagementUrl()).origin;
  const feature = requirement?.details?.feature;

  if (needsCredits) {
    const context = {
      label: BUY_CREDITS_CTA_LABEL,
      message: LOW_CREDITS_MESSAGE,
    };
    const contextualCta = getAppAccountCta(
      { ...context, url: requirement?.details?.accountUrl },
      appOrigin,
    );
    const directFallbackUrl = buildAppDeepLinkUrl({
      type: "OPEN_PURCHASE_CREDITS",
    });

    return {
      primaryCta: {
        ...context,
        url: contextualCta?.url ?? directFallbackUrl,
      },
      secondaryCta: {
        label: ENABLE_TOP_UPS_CTA_LABEL,
        url: buildAppDeepLinkUrl({ type: "OPEN_ENABLE_TOP_UPS" }),
      },
    };
  }

  const context = {
    label: getUpgradeLabel({ requiredLevel }),
    message:
      feature != null && GENERATION_FEATURES.has(feature)
        ? GENERATION_UPGRADE_MESSAGE
        : FEATURE_UPGRADE_MESSAGE,
  };
  const contextualCta = getAppAccountCta(
    { ...context, url: requirement?.details?.accountUrl },
    appOrigin,
  );
  const directFallbackUrl = buildAppDeepLinkUrl({ type: "OPEN_UPGRADE" });

  return {
    primaryCta: {
      ...context,
      url: contextualCta?.url ?? directFallbackUrl,
    },
  };
}
