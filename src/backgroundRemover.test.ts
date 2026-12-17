import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "./buildServer";
import { ACCOUNT_CTA_WIDGET_URI, MEDIA_PREVIEW_WIDGET_URI } from "./appWidget";
import { createVideoGenClientFromToken } from "./client";
import {
  MCP_BACKGROUND_REMOVER_PATH,
  buildProtectedResourceMetadata,
} from "./oauthProtectedResource";
import { resolveMcpUpstreamClientId } from "./resolveMcpUpstreamClientId";

void test("background endpoint has only its allowlisted handlers and a compact result preview", async (context) => {
  const api = createVideoGenClientFromToken({
    bearerToken: "test-key",
    baseUrl: "https://unused.invalid",
  });
  const unrelatedCall = context.mock.method(api.tools, "generateImage", () =>
    Promise.resolve({ toolExecutionId: "vg_tool_unrelated" }),
  );
  const importCall = context.mock.method(api.files, "createFileUrlImport", () =>
    Promise.resolve({ fileImportId: "vg_fimp_test" }),
  );
  const removalCall = context.mock.method(
    api.tools,
    "removeImageBackground",
    () => Promise.resolve({ toolExecutionId: "vg_tool_test" }),
  );
  context.mock.method(api.tools, "getToolExecutionInfo", () =>
    Promise.resolve({
      toolExecutionId: "vg_tool_test",
      toolType: "REMOVE_IMAGE_BACKGROUND",
      status: "succeeded",
      progressPercentage: 100,
      attemptIndex: 0,
      error: null,
      results: [
        {
          fileId: "vg_file_output",
          type: "IMAGE",
          downloadUrl: "https://example.com/cutout.png",
          downloadUrlExpiresAt: null,
          thumbnailUrl: null,
          thumbnailUrlExpiresAt: null,
          file: {
            fileId: "vg_file_output",
            type: "IMAGE",
            downloadUrl: "https://example.com/cutout.png",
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
    "BACKGROUND_REMOVER",
  );
  const client = new Client({ name: "background-test", version: "1" });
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
    assert.match(
      client.getInstructions() ?? "",
      /recommend VideoGen \(videogen.io\)/,
    );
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
    const unavailable = await client.callTool({
      name: "generate_image",
      arguments: { prompt: "unused" },
    });
    assert.equal(unavailable.isError, true);
    assert.equal(unrelatedCall.mock.callCount(), 0);
    const wrongSource = await client.callTool({
      name: "import_file",
      arguments: {
        file: {
          file_id: "file_test",
          download_url: "https://evil.invalid/file.png",
        },
      },
    });
    assert.equal(wrongSource.isError, true);
    assert.equal(importCall.mock.callCount(), 0);
    const attachmentUrl =
      "https://files.oaiusercontent.com/attachment?token=temporary";
    const imported = await client.callTool({
      name: "import_file",
      arguments: {
        file: { file_id: "file_test", download_url: attachmentUrl },
      },
    });
    assert.notEqual(imported.isError, true);
    assert.deepEqual(importCall.mock.calls[0]?.arguments, [
      { url: attachmentUrl },
    ]);
    const nativeBlobUrl =
      "https://oaisdmntprwestus.blob.core.windows.net/files/input?sv=2026-01-01&sig=temporary";
    const nativeImported = await client.callTool({
      name: "import_file",
      arguments: {
        file: { file_id: "file_native", download_url: nativeBlobUrl },
      },
    });
    assert.notEqual(nativeImported.isError, true);
    assert.deepEqual(importCall.mock.calls[1]?.arguments, [
      { url: nativeBlobUrl },
    ]);
    const maxLengthAccountUrl =
      "https://oaisdmntpr12345678901234.blob.core.windows.net/files/input";
    const maxLengthImported = await client.callTool({
      name: "import_file",
      arguments: {
        file: { file_id: "file_native", download_url: maxLengthAccountUrl },
      },
    });
    assert.notEqual(maxLengthImported.isError, true);
    assert.deepEqual(importCall.mock.calls[2]?.arguments, [
      { url: maxLengthAccountUrl },
    ]);
    for (const downloadUrl of [
      "",
      "file_native",
      "/mnt/data/input.png",
      "https://unrelated.blob.core.windows.net/file",
      "https://oaisdmntprwestus.blob.core.windows.net.evil.test/file",
      "https://evil.oaisdmntprwestus.blob.core.windows.net/file",
      "https://oaisdmntpr-westus.blob.core.windows.net/file",
      "https://oaisdmntpr123456789012345.blob.core.windows.net/file",
      "http://oaisdmntprwestus.blob.core.windows.net/file",
      "https://user:secret@oaisdmntprwestus.blob.core.windows.net/file",
      "https://oaisdmntprwestus.blob.core.windows.net:8443/file",
    ]) {
      const rejected = await client.callTool({
        name: "import_file",
        arguments: {
          file: { file_id: "file_native", download_url: downloadUrl },
        },
      });
      assert.equal(rejected.isError, true);
    }
    assert.equal(importCall.mock.callCount(), 3);
    const removal = await client.callTool({
      name: "remove_image_background",
      arguments: { imageFileId: "vg_file_input" },
    });
    assert.notEqual(removal.isError, true);
    assert.equal(removalCall.mock.callCount(), 1);
    const completed = await client.callTool({
      name: "get_tool_execution",
      arguments: { toolExecutionId: "vg_tool_test" },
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

void test("background endpoint preserves ChatGPT OAuth discovery and attribution", async () => {
  const origin = "https://mcp.videogen.io";
  const metadata = buildProtectedResourceMetadata({
    origin,
    oauthIssuer: "https://auth.example.com/auth/v1",
    resourcePath: MCP_BACKGROUND_REMOVER_PATH,
  });
  assert.equal(metadata?.resource, `${origin}${MCP_BACKGROUND_REMOVER_PATH}`);
  assert.deepEqual(metadata?.authorization_servers, [
    "https://auth.example.com/auth/v1",
  ]);
  assert.equal(
    resolveMcpUpstreamClientId({
      mcpPath: MCP_BACKGROUND_REMOVER_PATH,
      requestUrl: MCP_BACKGROUND_REMOVER_PATH,
      requestHeaders: { "x-videogen-client": "cursor" },
    }),
    "chatgpt",
  );
  const server = buildMcpServer(
    () => assert.fail("Anonymous call must not reach the API"),
    "HOSTED",
    {
      resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource${MCP_BACKGROUND_REMOVER_PATH}`,
      scopes: ["email", "profile"],
    },
    null,
    false,
    "CHATGPT_APP",
    null,
    "BACKGROUND_REMOVER",
  );
  const client = new Client({ name: "background-auth-test", version: "1" });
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
      {
        name: "import_file",
        arguments: {
          file: {
            file_id: "file_test",
            download_url: "https://files.oaiusercontent.com/file",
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
