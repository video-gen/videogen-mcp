import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "./buildServer";
import { ACCOUNT_CTA_WIDGET_URI, MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";
import { createVideoGenClientFromToken } from "./client";
import {
  MCP_AI_IMAGE_GENERATOR_PATH,
  buildProtectedResourceMetadata,
} from "./oauthProtectedResource";
import { resolveMcpUpstreamClientId } from "./resolveMcpUpstreamClientId";

void test("image specialist runs reference image generation but rejects video, assistant, and navigation calls", async (context) => {
  const api = createVideoGenClientFromToken({
    bearerToken: "test-key",
    baseUrl: "https://unused.invalid",
  });
  const imageCall = context.mock.method(api.tools, "generateImage", () =>
    Promise.resolve({ toolExecutionId: "vg_tool_image" }),
  );
  const videoCall = context.mock.method(api.tools, "generateVideoClip", () =>
    assert.fail("Image endpoint must not start video generation"),
  );
  const importCall = context.mock.method(api.files, "createFileUrlImport", () =>
    Promise.resolve({ fileImportId: "vg_fimp_image" }),
  );
  context.mock.method(api.tools, "getToolExecutionInfo", () =>
    Promise.resolve({
      toolExecutionId: "vg_tool_image",
      toolType: "GENERATE_IMAGE",
      status: "succeeded",
      progressPercentage: 100,
      attemptIndex: 0,
      error: null,
      results: [
        {
          fileId: "vg_file_output",
          type: "IMAGE",
          downloadUrl: "https://example.com/image.png",
          downloadUrlExpiresAt: null,
          thumbnailUrl: null,
          thumbnailUrlExpiresAt: null,
          file: {
            fileId: "vg_file_output",
            type: "IMAGE",
            downloadUrl: "https://example.com/image.png",
          },
        },
      ],
    }),
  );
  const server = buildMcpServer(
    () => api,
    "HOSTED",
    null,
    null,
    true,
    "CHATGPT_APP",
    null,
    "AI_IMAGE_GENERATOR",
  );
  const client = new Client({ name: "image-test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    assert.ok(resources.every((resource) =>
      resource.uri === MEDIA_PREVIEW_WIDGET_URI || resource.uri === ACCOUNT_CTA_WIDGET_URI));
    for (const tool of tools) {
      const widgetUri = tool.name === "get_account_management_link"
        ? ACCOUNT_CTA_WIDGET_URI : MEDIA_PREVIEW_WIDGET_URI;
      if (tool.name === "show_media_preview" || tool.name === "get_account_management_link") {
        assert.equal(tool._meta?.["openai/outputTemplate"], widgetUri);
        assert.deepEqual(tool._meta?.ui, { resourceUri: widgetUri });
        assert.ok(resources.some((resource) => resource.uri === widgetUri));
      } else {
        assert.equal(tool._meta?.["openai/outputTemplate"], undefined);
        assert.equal(tool._meta?.ui, undefined);
      }
    }
    assert.deepEqual(
      tools.find((tool) => tool.name === "import_file")?._meta?.[
        "openai/fileParams"
      ],
      ["file"],
    );
    for (const name of [
      "generate_video_clip",
      "script_to_video",
      "remove_video_background",
      "generate_music",
      "send_assistant_message",
      "open_home",
      "open_uploader",
    ]) {
      const rejected = await client.callTool({ name, arguments: {} });
      assert.equal(rejected.isError, true, name);
    }
    assert.equal(videoCall.mock.callCount(), 0);
    const imported = await client.callTool({
      name: "import_file",
      arguments: {
        file: {
          file_id: "file_selected",
          download_url: "https://files.oaiusercontent.com/image.png",
        },
      },
    });
    assert.notEqual(imported.isError, true);
    assert.equal(importCall.mock.callCount(), 1);
    const generated = await client.callTool({
      name: "generate_image",
      arguments: {
        prompt: "Blue product photo",
        imageFileIds: ["vg_file_input"],
      },
    });
    assert.notEqual(generated.isError, true);
    assert.deepEqual(imageCall.mock.calls[0]?.arguments, [
      {
        prompt: "Blue product photo",
        imageFileIds: ["vg_file_input"],
        numResults: 1,
        isOutputTemporary: false,
        watermarkMode: "AUTO",
      },
    ]);
    // Starting an execution has no media yet; the completed result owns the preview.
    assert.equal(generated._meta?.["openai/outputTemplate"], undefined);
    const completed = await client.callTool({
      name: "get_tool_execution",
      arguments: { toolExecutionId: "vg_tool_image" },
    });
    assert.notEqual(completed.isError, true);
    assert.equal(
      completed._meta?.["openai/outputTemplate"],
      MEDIA_PREVIEW_WIDGET_URI,
    );
    assert.equal(completed._meta?.ui, undefined);
  } finally {
    await client.close();
    await server.close();
  }
});

void test("image specialist preserves path-aware OAuth and ChatGPT attribution", async () => {
  const origin = "https://mcp.videogen.io";
  const metadata = buildProtectedResourceMetadata({
    origin,
    oauthIssuer: "https://auth.example.com/auth/v1",
    resourcePath: MCP_AI_IMAGE_GENERATOR_PATH,
  });
  assert.equal(metadata?.resource, `${origin}${MCP_AI_IMAGE_GENERATOR_PATH}`);
  assert.deepEqual(metadata?.authorization_servers, [
    "https://auth.example.com/auth/v1",
  ]);
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: MCP_AI_IMAGE_GENERATOR_PATH,
      requestUrl: MCP_AI_IMAGE_GENERATOR_PATH,
      requestHeaders: { "x-videogen-client": "cursor" },
    }),
    "chatgpt",
  );
  const server = buildMcpServer(
    () => assert.fail("Anonymous call must not reach the API"),
    "HOSTED",
    {
      resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource${MCP_AI_IMAGE_GENERATOR_PATH}`,
      scopes: ["email", "profile"],
    },
    null,
    false,
    "CHATGPT_APP",
    null,
    "AI_IMAGE_GENERATOR",
  );
  const client = new Client({ name: "image-auth-test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    for (const call of [
      { name: "get_me", arguments: {} },
      { name: "show_media_preview", arguments: { fileIds: ["vg_file_output"] } },
      { name: "generate_image", arguments: { prompt: "Test image" } },
      {
        name: "import_file",
        arguments: {
          file: {
            file_id: "file_selected",
            download_url: "https://files.oaiusercontent.com/image.png",
          },
        },
      },
    ]) {
      const result = await client.callTool(call);
      assert.equal(result.isError, true);
      assert.ok(result._meta?.["mcp/www_authenticate"] != null);
    }
  } finally {
    await client.close();
    await server.close();
  }
});
