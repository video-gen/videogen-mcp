import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";
import { type McpExecutionMode, buildMcpServer } from "./buildServer";
import { createVideoGenClientFromToken } from "./client";
import type { McpPluginProfile } from "./pluginProfile";
import { getHasInlineMediaUrls, jsonResult } from "./result";

const cspMetaSchema = z.object({
  ui: z.object({
    domain: z.string(),
    csp: z.object({
      connectDomains: z.array(z.string()),
      resourceDomains: z.array(z.string().min(1)).min(1),
    }),
  }),
  "openai/widgetDomain": z.string(),
  "openai/widgetCSP": z.object({
    connect_domains: z.array(z.string()),
    resource_domains: z.array(z.string().min(1)).min(1),
    redirect_domains: z.array(z.string().min(1)).min(1),
  }),
});

async function connectClient(
  executionMode: McpExecutionMode,
  pluginProfile: McpPluginProfile = "VIDEOGEN",
): Promise<Client> {
  const videoGenClient = createVideoGenClientFromToken({
    bearerToken: "test-key",
    baseUrl: "http://localhost:9999",
  });
  const server = buildMcpServer(
    () => videoGenClient, executionMode, null, null, true, "CHATGPT_APP", null, pluginProfile,
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: "media-preview-test", version: "1.0.0" });
  await client.connect(clientTransport);

  return client;
}

void test("HOSTED server registers media preview resource without descriptor-level generate widgets", async () => {
  const client = await connectClient("HOSTED");

  try {
    const { tools } = await client.listTools();
    const generateImage = tools.find((tool) => tool.name === "generate_image");

    assert.ok(generateImage != null, "generate_image should be registered");
    assert.equal(
      generateImage._meta?.["openai/outputTemplate"],
      undefined,
      "generate_image must not declare openai/outputTemplate (ChatGPT would spawn an empty widget on start)",
    );

    const { resources } = await client.listResources();
    const mediaPreview = resources.find((resource) => resource.uri === MEDIA_PREVIEW_WIDGET_URI);
    assert.ok(mediaPreview != null, "the media preview UI resource should be listed on HOSTED");

    // Official Apps SDK: prefer `_meta.ui.csp`, plus legacy `openai/widgetCSP`
    // (snake_case) for ChatGPT — including `redirect_domains` for openExternal.
    const cspMeta = cspMetaSchema.safeParse(mediaPreview._meta);
    assert.ok(cspMeta.success, "media preview resource must declare ui.csp + openai/widgetCSP");
    assert.deepEqual(
      cspMeta.data.ui.csp.resourceDomains,
      cspMeta.data["openai/widgetCSP"].resource_domains,
      "modern and legacy hosts must receive the same media policy",
    );
    const resource = await client.readResource({ uri: MEDIA_PREVIEW_WIDGET_URI });
    assert.deepEqual(
      cspMetaSchema.parse(resource.contents[0]?._meta),
      cspMeta.data,
      "resource reads and discovery must advertise the same policy",
    );
  } finally {
    await client.close();
  }
});

void test("all plugin profiles restrict preview origins to the configured environment", async () => {
  const previousEnv = process.env.VIDEOGEN_ENV;
  const previousBaseUrl = process.env.VIDEOGEN_BASE_URL;
  const profiles: McpPluginProfile[] = [
    "VIDEOGEN",
    "AI_IMAGE_GENERATOR",
    "BACKGROUND_REMOVER",
  ];
  const environments = [
    {
      env: "PROD",
      baseUrl: "https://api.videogen.io",
      appOrigin: "https://app.videogen.io",
      worker: "https://storage-download.videogen.io",
      otherWorker: "https://storage-download-prerelease.videogen-sandbox.io",
      mediaOrigin: "https://stream.media.videogen.io",
    },
    {
      env: "PRERELEASE",
      baseUrl: "https://prerelease.api.videogen.io",
      appOrigin: "https://prerelease.app.videogen.io",
      worker: "https://storage-download-prerelease.videogen-sandbox.io",
      otherWorker: "https://storage-download.videogen.io",
      mediaOrigin: "https://stream.mux.com",
    },
    {
      env: "DEV",
      baseUrl: "https://dev.api.videogen.io",
      appOrigin: "https://dev.app.videogen.io",
      worker: "https://storage-download-dev.videogen-sandbox.io",
      otherWorker: "https://storage-download.videogen.io",
      mediaOrigin: "https://stream.mux.com",
    },
    {
      env: "LOCAL",
      baseUrl: "http://localhost:4010",
      appOrigin: "http://localhost:3000",
      worker: "https://storage-download-local.videogen-sandbox.io",
      otherWorker: "https://storage-download.videogen.io",
      mediaOrigin: "https://stream.mux.com",
    },
  ];

  try {
    for (const scenario of environments) {
      process.env.VIDEOGEN_ENV = scenario.env;
      process.env.VIDEOGEN_BASE_URL = scenario.baseUrl;
      for (const profile of profiles) {
        const client = await connectClient("HOSTED", profile);
        try {
          const { tools } = await client.listTools();
          const preview = tools.find((tool) => tool.name === "show_media_preview");
          assert.equal(preview?._meta?.["openai/outputTemplate"], MEDIA_PREVIEW_WIDGET_URI);
          const resource = await client.readResource({ uri: MEDIA_PREVIEW_WIDGET_URI });
          const meta = cspMetaSchema.parse(resource.contents[0]?._meta);
          const { resourceDomains } = meta.ui.csp;
          assert.deepEqual(meta.ui.csp.connectDomains, []);
          assert.deepEqual(meta["openai/widgetCSP"].connect_domains, []);
          assert.deepEqual(meta["openai/widgetCSP"].resource_domains, resourceDomains);
          assert.deepEqual(meta["openai/widgetCSP"].redirect_domains, [scenario.appOrigin]);
          assert.ok(resourceDomains.every((origin) =>
            !origin.includes("*") && new URL(origin).origin === origin,
          ));
          for (const url of [
            `${scenario.worker}/file.mp4?signature=test`,
            `${scenario.mediaOrigin}/playback/high.mp4?token=test`,
            "https://imagedelivery.net/account/image/thumbnail",
            "https://storage.googleapis.com/legacy-bucket/file.mp4",
            "https://workspace-storage.videogen.io/legacy-file.png",
          ]) {
            assert.ok(resourceDomains.includes(new URL(url).origin), `${profile}: ${url}`);
          }
          for (const origin of [
            scenario.otherWorker,
            "https://unrelated.r2.cloudflarestorage.com",
            "https://unrelated.r2.dev",
            "https://unrelated.googleapis.com",
          ]) {
            assert.equal(resourceDomains.includes(origin), false, `${profile}: ${origin}`);
          }
        } finally {
          await client.close();
        }
      }
    }
  } finally {
    if (previousEnv == null) delete process.env.VIDEOGEN_ENV;
    else process.env.VIDEOGEN_ENV = previousEnv;
    if (previousBaseUrl == null) delete process.env.VIDEOGEN_BASE_URL;
    else process.env.VIDEOGEN_BASE_URL = previousBaseUrl;
  }
});

void test("LOCAL server does NOT attach media preview meta to generate_image", async () => {
  const client = await connectClient("LOCAL");

  try {
    const { tools } = await client.listTools();
    const generateImage = tools.find((tool) => tool.name === "generate_image");
    assert.ok(generateImage != null);
    assert.equal(generateImage._meta?.["openai/outputTemplate"], undefined);
  } finally {
    await client.close();
  }
});

void test("jsonResult enriches appMediaUrl without attaching a preview widget by default", () => {
  assert.equal(getHasInlineMediaUrls({ status: "running" }), false);

  const withUrl = {
    status: "succeeded",
    results: [
      {
        type: "IMAGE",
        fileId: "vg_file_7XoHR4wyGOlFKNmQeINtl7",
        downloadUrl: "https://storage.googleapis.com/x",
      },
    ],
  };
  assert.equal(getHasInlineMediaUrls(withUrl), true);

  const result = jsonResult(withUrl);
  assert.equal(result._meta?.["openai/outputTemplate"], undefined);
  assert.deepEqual(result.structuredContent, {
    status: "succeeded",
    results: [
      {
        type: "IMAGE",
        fileId: "vg_file_7XoHR4wyGOlFKNmQeINtl7",
        downloadUrl: "https://storage.googleapis.com/x",
        appMediaUrl:
          "http://localhost:3000/media?storageFileId=vg_file_7XoHR4wyGOlFKNmQeINtl7",
      },
    ],
  });
});

void test("jsonResult attaches the preview widget only when opted in", () => {
  const withUrl = {
    status: "succeeded",
    results: [
      {
        type: "IMAGE",
        fileId: "vg_file_7XoHR4wyGOlFKNmQeINtl7",
        downloadUrl: "https://storage.googleapis.com/x",
      },
    ],
  };

  const result = jsonResult(withUrl, { attachMediaPreviewWidget: true });
  assert.equal(result._meta?.["openai/outputTemplate"], MEDIA_PREVIEW_WIDGET_URI);
});

void test("HOSTED generate and poll tools do not declare the media preview on the tool descriptor", async () => {
  const client = await connectClient("HOSTED");

  try {
    const { tools } = await client.listTools();
    const noDescriptorWidgetTools = [
      "generate_image",
      "generate_motion_graphic",
      "generate_video_clip",
      "export_project",
      "get_tool_execution",
      "get_file",
      "get_project_export",
    ];

    for (const name of noDescriptorWidgetTools) {
      const tool = tools.find((entry) => entry.name === name);
      assert.ok(tool != null, `${name} should be registered`);
      assert.equal(
        tool._meta?.["openai/outputTemplate"],
        undefined,
        `${name} must not declare openai/outputTemplate (each ChatGPT call would spawn a new widget)`,
      );
    }
  } finally {
    await client.close();
  }
});
