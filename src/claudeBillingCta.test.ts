import assert from "node:assert/strict";
import { test } from "node:test";
import { VideoGenError } from "@videogen/sdk";
import { getAppAccountCta } from "./appAccountCta";
import { buildAccountManagementUrl, buildAppDeepLinkUrl } from "./appDeepLink";
import { MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";
import { claudeBillingCtaResultSchema } from "./claudeBillingCta";
import { createMcpOperations } from "./operations";

void test("Claude blocked plan-upgrade preserves contextual vg_error URL with direct Pro upgrade label", async () => {
  const exactUrl = new URL(buildAccountManagementUrl());
  exactUrl.searchParams.set(
    "vg_error",
    JSON.stringify({
      upgrade: {
        requiredAuthLevel: "PRO",
        upgradeRequirement: {
          _v_KnownErrorUpgradeRequirement: 3,
          type: "FEATURE",
          featureType: "EXPORT_4K",
        },
      },
    }),
  );
  const error = new VideoGenError({
    message: "Upgrade required.",
    status: 403,
    requestId: null,
    body: {
      message: "Upgrade required.",
      requirement: {
        type: "upgrade_plan",
        details: { requiredLevel: "PRO", feature: "EXPORT_4K", accountUrl: exactUrl.toString() },
      },
    },
  });

  const operations = createMcpOperations(null, null, true, 1000, "CLAUDE_APP");
  const result = await operations.runComposite({
    idKey: "exportId",
    start: () => Promise.reject(error),
    poll: () => Promise.resolve({ status: "running" }),
    controls: {},
  });

  assert.equal(result.isError, true);
  assert.deepEqual(result._meta?.ui, { resourceUri: MEDIA_PREVIEW_WIDGET_URI });
  assert.equal(result._meta?.["openai/outputTemplate"], MEDIA_PREVIEW_WIDGET_URI);
  const { primaryCta, secondaryCta } = claudeBillingCtaResultSchema.parse(
    result.structuredContent,
  );
  assert.equal(primaryCta.label, "Upgrade to VideoGen Pro");
  assert.equal(primaryCta.url, exactUrl.toString());
  assert.equal(primaryCta.message, "A VideoGen plan upgrade is required for this feature.");
  assert.equal(secondaryCta, undefined);
  assert.deepEqual(result.content, [
    { type: "text", text: `${primaryCta.message} [${primaryCta.label}](${primaryCta.url})` },
  ]);
});

void test("Claude Pro-gated generation falls back directly to OPEN_UPGRADE deep link when accountUrl is absent", () => {
  const operations = createMcpOperations(null, null, true, 1000, "CLAUDE_APP");
  const error = new VideoGenError({
    message: "Upgrade to generate videos.",
    status: 403,
    requestId: null,
    body: {
      message: "Upgrade to generate videos.",
      requirement: {
        type: "upgrade_plan",
        details: { requiredLevel: "PRO", feature: "DEVELOPER_API_GENERATION" },
      },
    },
  });

  const result = operations.toErrorResult(error);
  assert.equal(result.isError, true);
  const { primaryCta } = claudeBillingCtaResultSchema.parse(result.structuredContent);
  assert.equal(primaryCta.label, "Upgrade to VideoGen Pro");
  assert.equal(
    primaryCta.message,
    "A VideoGen Pro plan is required to generate videos and media.",
  );
  assert.equal(primaryCta.url, buildAppDeepLinkUrl({ type: "OPEN_UPGRADE" }));
});

void test("Claude Business tier upgrade uses Business label", () => {
  const operations = createMcpOperations(null, null, true, 1000, "CLAUDE_APP");
  const error = new VideoGenError({
    message: "Business plan required.",
    status: 403,
    requestId: null,
    body: {
      message: "Business plan required.",
      requirement: {
        type: "upgrade_plan",
        details: { requiredLevel: "BUSINESS" },
      },
    },
  });

  const result = operations.toErrorResult(error);
  const { primaryCta } = claudeBillingCtaResultSchema.parse(result.structuredContent);
  assert.equal(primaryCta.label, "Upgrade to VideoGen Business");
  assert.equal(primaryCta.url, buildAppDeepLinkUrl({ type: "OPEN_UPGRADE" }));
});

void test("Claude terminal credit failure returns Buy VideoGen credits + Enable auto top-ups CTAs", async () => {
  const operations = createMcpOperations(null, null, true, 1000, "CLAUDE_APP");
  const result = await operations.respondSdk(() =>
    Promise.resolve({
      status: "failed",
      toolExecutionId: "vg_tool_claude_test",
      error: {
        message: "Insufficient credits.",
        code: "insufficient_credits",
        requirement: {
          type: "purchase_credits",
        },
      },
    }),
  );

  assert.equal(result.structuredContent?.status, "failed");
  assert.equal(result.structuredContent?.toolExecutionId, "vg_tool_claude_test");
  const { primaryCta, secondaryCta } = claudeBillingCtaResultSchema.parse(
    result.structuredContent,
  );
  assert.equal(primaryCta.label, "Buy VideoGen credits");
  assert.equal(primaryCta.url, buildAppDeepLinkUrl({ type: "OPEN_PURCHASE_CREDITS" }));
  assert.equal(primaryCta.message, "Your VideoGen team needs more credits to continue.");
  assert.deepEqual(secondaryCta, {
    label: "Enable auto top-ups",
    url: buildAppDeepLinkUrl({ type: "OPEN_ENABLE_TOP_UPS" }),
  });
  assert.deepEqual(result.content, [
    {
      type: "text",
      text: `${primaryCta.message} [${primaryCta.label}](${primaryCta.url}) · [${secondaryCta.label}](${secondaryCta.url})`,
    },
  ]);
});

void test("Claude ignores malformed upstream accountUrl and falls back directly to OPEN_PURCHASE_CREDITS", async () => {
  const operations = createMcpOperations(null, null, true, 1000, "CLAUDE_APP");
  for (const badUrl of [
    "https://evil.example.com/?vg_error=%7B%7D",
    `${buildAccountManagementUrl()}?vg_error=%7B%7D&upgrade=true`,
  ]) {
    const result = await operations.respondSdk(() =>
      Promise.resolve({
        status: "failed",
        error: {
          message: "Insufficient credits.",
          requirement: {
            type: "purchase_credits",
            details: { accountUrl: badUrl },
          },
        },
      }),
    );

    const { primaryCta } = claudeBillingCtaResultSchema.parse(result.structuredContent);
    assert.equal(primaryCta.url, buildAppDeepLinkUrl({ type: "OPEN_PURCHASE_CREDITS" }));
  }
});

void test("Claude leaves non-upgrade / ADMIN errors unchanged", () => {
  const operations = createMcpOperations(null, null, true, 1000, "CLAUDE_APP");
  for (const body of [
    {
      message: "Credits service is temporarily unavailable.",
      code: "service_unavailable",
    },
    {
      message: "Insufficient permissions.",
      requirement: {
        type: "upgrade_plan",
        details: { requiredLevel: "ADMIN" },
      },
    },
  ]) {
    const error = new VideoGenError({
      message: body.message,
      body,
      status: 403,
      requestId: null,
    });
    assert.deepEqual(operations.toErrorResult(error), {
      isError: true,
      content: [{ type: "text", text: body.message }],
    });
  }
});

void test("getAppAccountCta restricts direct billing actions unless allowDirectActions is enabled", () => {
  const appOrigin = "https://app.videogen.io";
  const directUpgrade = {
    label: "Upgrade to VideoGen Pro",
    url: "https://app.videogen.io?vg_action=OPEN_UPGRADE",
  };
  const directCredits = {
    label: "Buy VideoGen credits",
    url: "https://app.videogen.io?vg_action=OPEN_PURCHASE_CREDITS",
  };
  const directTopUps = {
    label: "Enable auto top-ups",
    url: "https://app.videogen.io/enable-top-ups",
  };
  const foreignOrigin = {
    label: "Phish",
    url: "https://evil.example.com?vg_action=OPEN_UPGRADE",
  };
  const unknownAction = {
    label: "Unknown",
    url: "https://app.videogen.io?vg_action=OPEN_SUBMIT_FEEDBACK",
  };

  // Default (ChatGPT strict mode): rejects direct billing actions.
  assert.equal(getAppAccountCta(directUpgrade, appOrigin), null);
  assert.equal(getAppAccountCta(directCredits, appOrigin), null);
  assert.equal(getAppAccountCta(directTopUps, appOrigin), null);

  // Direct mode (Claude / widget): accepts exact allowlisted billing actions on appOrigin.
  assert.deepEqual(
    getAppAccountCta(directUpgrade, appOrigin, { allowDirectActions: true }),
    { label: directUpgrade.label, url: "https://app.videogen.io/?vg_action=OPEN_UPGRADE" },
  );
  assert.deepEqual(
    getAppAccountCta(directCredits, appOrigin, { allowDirectActions: true }),
    {
      label: directCredits.label,
      url: "https://app.videogen.io/?vg_action=OPEN_PURCHASE_CREDITS",
    },
  );
  assert.deepEqual(
    getAppAccountCta(directTopUps, appOrigin, { allowDirectActions: true }),
    directTopUps,
  );
  assert.equal(getAppAccountCta(foreignOrigin, appOrigin, { allowDirectActions: true }), null);
  assert.equal(getAppAccountCta(unknownAction, appOrigin, { allowDirectActions: true }), null);
});
