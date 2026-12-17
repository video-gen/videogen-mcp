import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { VideoGenError } from "@videogen/sdk";
import { buildAccountManagementUrl } from "./appDeepLink";
import { ACCOUNT_CTA_WIDGET_URI, MEDIA_PREVIEW_WIDGET_URI, getVideogenAppOrigin } from "./appWidget";
import { buildMcpServer } from "./buildServer";
import { accountCtaResultSchema } from "./chatgptAccountCta";
import { createVideoGenClientFromToken } from "./client";
import { createMcpOperations } from "./operations";

void test("a blocked ChatGPT start preserves the exact VideoGen handoff as the primary CTA", async () => {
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
  const operations = createMcpOperations(null, null, true, 1000, "CHATGPT_APP");
  const result = await operations.runComposite({
    idKey: "exportId",
    start: () => Promise.reject(error),
    poll: () => Promise.resolve({ status: "running" }),
    controls: {},
  });
  assert.equal(result.isError, true);
  assert.equal(
    result._meta?.["openai/outputTemplate"],
    MEDIA_PREVIEW_WIDGET_URI,
  );
  const { primaryCta } = accountCtaResultSchema.parse(result.structuredContent);
  assert.equal(
    primaryCta.label,
    "Click here to enable this feature on your VideoGen account",
  );
  assert.equal(primaryCta.url, exactUrl.toString());
  assert.equal(primaryCta.message, "This feature isn't available on this VideoGen account yet.");
  assert.deepEqual(result.content, [
    { type: "text", text: `${primaryCta.message} [${primaryCta.label}](${primaryCta.url})` },
  ]);

  const standard = createMcpOperations(null);
  assert.deepEqual(standard.toErrorResult(error), {
    isError: true,
    content: [{ type: "text", text: "Upgrade required." }],
  });
});

void test("a Pro-gated ChatGPT generation explains that creating media is unavailable", () => {
  const operations = createMcpOperations(null, null, true, 1000, "CHATGPT_APP");
  const error = new VideoGenError({
    message: "Upgrade to generate videos using the VideoGen ChatGPT app.",
    status: 403,
    requestId: null,
    body: {
      message: "Upgrade to generate videos using the VideoGen ChatGPT app.",
      requirement: {
        type: "upgrade_plan",
        details: { requiredLevel: "PRO", feature: "CHATGPT_APP_GENERATION" },
      },
    },
  });
  const result = operations.toErrorResult(error);
  assert.equal(result.isError, true);
  const { primaryCta } = accountCtaResultSchema.parse(result.structuredContent);
  assert.equal(
    primaryCta.message,
    "Creating videos and media isn't available on this VideoGen account yet.",
  );
  assert.equal(primaryCta.label, "Click here to enable this feature on your VideoGen account");
  assert.equal(primaryCta.url, new URL(buildAccountManagementUrl()).toString());
});

void test("a terminal credit failure comes back with its status, id, and credit CTA", async () => {
  const operations = createMcpOperations(null, null, true, 1000, "CHATGPT_APP");
  const message = "Add more credits to generate an image.";
  const creditAction = {
    _v_KnownErrorAction: 2,
    type: "CREDIT_DEDUCTING_FEATURE",
    feature: "GENERATE_IMAGE_HIGH",
    reason: {
      _v_CreditDeductingFeatureErrorActionReason: 2,
      type: "ACTION_COST_EXCEEDS_AUTO_REFILL_DBC_AMOUNT",
      actionCostDbcAmount: 48_000_000,
      autoRefillDbcAmount: 20_000_000,
      orchestrationInputType: "REGENERATE_IMAGES",
    },
  };
  const accountUrl = new URL(buildAccountManagementUrl());
  accountUrl.searchParams.set("vg_error", JSON.stringify({ creditAction }));
  const result = await operations.respondSdk(() =>
    Promise.resolve({
      status: "failed",
      toolExecutionId: "vg_tool_test",
      error: {
        message,
        requirement: {
          type: "purchase_credits",
          details: { accountUrl: accountUrl.toString() },
        },
      },
    }),
  );
  assert.equal(result.structuredContent?.status, "failed");
  assert.equal(result.structuredContent?.toolExecutionId, "vg_tool_test");
  const { primaryCta } = accountCtaResultSchema.parse(result.structuredContent);
  assert.equal(primaryCta.message, "You're running low on VideoGen credits.");
  assert.equal(primaryCta.label, "Click here to get more credits.");
  assert.deepEqual(result.content, [
    {
      type: "text",
      text: `${primaryCta.message} [${primaryCta.label}](${primaryCta.url})`,
    },
  ]);
  assert.equal(primaryCta.url, accountUrl.toString());
});

void test("a billing CTA falls back to the app home when the upstream link carries anything but the error", async () => {
  const operations = createMcpOperations(null, null, true, 1000, "CHATGPT_APP");
  const withText = new URL(buildAccountManagementUrl());
  withText.searchParams.set("vg_error", "{}");
  withText.searchParams.set(
    "vg_billing_message",
    "Sign in again at example.com",
  );
  const withUpgrade = new URL(buildAccountManagementUrl());
  withUpgrade.searchParams.set("vg_error", "{}");
  withUpgrade.searchParams.set("upgrade", "true");
  for (const malformedAccountUrl of [
    withText.toString(),
    withUpgrade.toString(),
    "https://example.com/?vg_error=%7B%7D",
    42,
  ]) {
    const result = await operations.respondSdk(() =>
      Promise.resolve({
        status: "failed",
        error: {
          message: "Add more credits to export.",
          requirement: {
            type: "purchase_credits",
            details: { accountUrl: malformedAccountUrl },
          },
        },
      }),
    );
    const { primaryCta } = accountCtaResultSchema.parse(
      result.structuredContent,
    );
    assert.equal(primaryCta.url, buildAccountManagementUrl());
  }
});

void test("ChatGPT classifies typed billing gates without changing unrelated failures", () => {
  const operations = createMcpOperations(null, null, true, 1000, "CHATGPT_APP");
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

void test("the ChatGPT account tool returns the app home link before authentication", async () => {
  const server = buildMcpServer(
    () =>
      createVideoGenClientFromToken({
        bearerToken: "unused",
        baseUrl: "http://localhost:9999",
      }),
    "HOSTED",
    {
      resourceMetadataUrl:
        "https://mcp.videogen.io/.well-known/oauth-protected-resource",
      scopes: ["email", "profile"],
    },
    null,
    false,
    "CHATGPT_APP",
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "account-link-test", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "get_account_management_link",
      arguments: {},
    });
    const { primaryCta } = accountCtaResultSchema.parse(
      result.structuredContent,
    );
    assert.equal(primaryCta.label, "Click here to manage your VideoGen account");
    assert.equal(new URL(primaryCta.url).search, "");
    assert.equal(
      result._meta?.["openai/outputTemplate"],
      ACCOUNT_CTA_WIDGET_URI,
    );
    const { tools } = await client.listTools();
    const tool = tools.find((item) => item.name === "get_account_management_link");
    assert.equal(tool?._meta?.["openai/outputTemplate"], ACCOUNT_CTA_WIDGET_URI);
    const { contents } = await client.readResource({ uri: ACCOUNT_CTA_WIDGET_URI });
    assert.equal(contents.length, 1);
    assert.deepEqual(contents[0]?._meta?.["openai/widgetCSP"], {
      connect_domains: [],
      resource_domains: [],
      redirect_domains: [getVideogenAppOrigin()],
    });
    assert.deepEqual(contents[0]?._meta?.ui, {
      prefersBorder: true,
      domain: "https://mcp.videogen.io",
      csp: { connectDomains: [], resourceDomains: [] },
    });
  } finally {
    await client.close();
  }
});
