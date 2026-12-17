import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "./buildServer";
import { createVideoGenClientFromToken } from "./client";

void test("full ChatGPT profile imports native attachments and polls the same import to completion", async (context) => {
  const api = createVideoGenClientFromToken({
    bearerToken: "test-key",
    baseUrl: "https://unused.invalid",
  });
  const createImport = context.mock.method(api.files, "createFileUrlImport", () =>
    Promise.resolve({ fileImportId: "vg_fimp_test" }),
  );
  let status: "running" | "succeeded" | "failed" = "running";
  const pollImport = context.mock.method(api.files, "getFileUrlImport", () =>
    Promise.resolve({
      fileImportId: "vg_fimp_test",
      status,
      progressPercentage: status === "running" ? 25 : 100,
      attemptIndex: 0,
      fileId: status === "succeeded" ? "vg_file_imported" : null,
      file: status === "succeeded" ? { fileId: "vg_file_imported", type: "IMAGE" } : null,
      error: status === "failed" ? { message: "Attachment expired" } : null,
    }),
  );
  const server = buildMcpServer(() => api, "HOSTED", null, null, true, "CHATGPT_APP");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "full-attachment-test", version: "1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    const importTool = tools.find((tool) => tool.name === "import_file");
    assert.ok(importTool != null);
    assert.deepEqual(importTool._meta?.["openai/fileParams"], ["file"]);
    assert.equal(importTool._meta?.["openai/outputTemplate"], undefined);
    for (const downloadUrl of [
      "https://files.oaiusercontent.com/selected-photo",
      "https://oaisdmntprwestus.blob.core.windows.net/files/selected-video?sig=temporary",
    ]) {
      const imported = await client.callTool({
        name: "import_file",
        arguments: { file: { file_id: "file_selected", download_url: downloadUrl } },
      });
      assert.notEqual(imported.isError, true);
      assert.deepEqual(imported.structuredContent, { fileImportId: "vg_fimp_test" });
      assert.deepEqual(createImport.mock.calls.at(-1)?.arguments, [{ url: downloadUrl }]);
    }
    const invalid = await client.callTool({
      name: "import_file",
      arguments: { file: { file_id: "file_selected", download_url: "https://evil.invalid/selected-photo" } },
    });
    assert.equal(invalid.isError, true);
    assert.equal(createImport.mock.callCount(), 2);
    const importStatuses: Array<"running" | "succeeded" | "failed"> = ["running", "succeeded", "failed"];
    for (const nextStatus of importStatuses) {
      status = nextStatus;
      const snapshot = await client.callTool({
        name: "get_file_import",
        arguments: { fileImportId: "vg_fimp_test" },
      });
      assert.notEqual(snapshot.isError, true);
      assert.deepEqual(snapshot.structuredContent, {
        fileImportId: "vg_fimp_test",
        status,
        progressPercentage: status === "running" ? 25 : 100,
        attemptIndex: 0,
        fileId: status === "succeeded" ? "vg_file_imported" : null,
        file: status === "succeeded" ? { fileId: "vg_file_imported", type: "IMAGE" } : null,
        error: status === "failed" ? { message: "Attachment expired" } : null,
      });
    }
    assert.equal(createImport.mock.callCount(), 2);
    assert.deepEqual(pollImport.mock.calls.map((call) => call.arguments), [
      [{ fileImportId: "vg_fimp_test" }],
      [{ fileImportId: "vg_fimp_test" }],
      [{ fileImportId: "vg_fimp_test" }],
    ]);
  } finally {
    await client.close();
    await server.close();
  }
});

void test("full ChatGPT attachment tools challenge before constructing an unauthorized API client", async () => {
  const server = buildMcpServer(
    () => assert.fail("Unauthenticated attachment calls must not reach the API"),
    "HOSTED",
    { resourceMetadataUrl: "https://mcp.videogen.io/.well-known/oauth-protected-resource/mcp/chatgpt", scopes: ["email", "profile"] },
    null,
    false,
    "CHATGPT_APP",
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "attachment-auth-test", version: "1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    for (const request of [
      { name: "import_file", arguments: { file: { file_id: "file_selected", download_url: "https://files.oaiusercontent.com/selected" } } },
      { name: "get_file_import", arguments: { fileImportId: "vg_fimp_test" } },
    ]) {
      const result = await client.callTool(request);
      assert.equal(result.isError, true);
      assert.ok(result._meta?.["mcp/www_authenticate"] != null);
    }
  } finally {
    await client.close();
    await server.close();
  }
});
