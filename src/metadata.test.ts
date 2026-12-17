import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import {
  type McpExecutionMode,
  SERVER_NAME,
  SERVER_VERSION,
  buildMcpServer,
} from "./buildServer";
import { createVideoGenClientFromToken } from "./client";
import type { McpHostSurface } from "./hostSurface";

const repeatableMutations = new Set([
  "edit_project",
  "edit_workflow",
  "edit_video",
  "undo_project_edit",
  "cancel_workflow_run",
  "create_billing_order",
  "complete_billing_order",
  "cancel_billing_order",
  "request_billing_refund",
  "cancel_tool_execution",
  "archive_entity",
  "remove_entity_reference",
]);

void test("initialize and tools/list expose complete, bounded metadata on every surface", async () => {
  const executionModes: McpExecutionMode[] = ["LOCAL", "HOSTED"];
  const hostSurfaces: McpHostSurface[] = ["STANDARD", "CHATGPT_APP", "CLAUDE_APP"];
  for (const executionMode of executionModes) {
    for (const hostSurface of hostSurfaces) {
      const server = buildMcpServer(
        () => assert.fail("Discovery must not access the API"),
        executionMode,
        {
          resourceMetadataUrl:
            "https://mcp.videogen.io/.well-known/oauth-protected-resource",
          scopes: ["email", "profile"],
        },
        null,
        false,
        hostSurface,
      );
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "metadata-test", version: "1" });
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);
      try {
        const info = client.getServerVersion();
        assert.equal(info?.name, SERVER_NAME);
        assert.equal(info?.version, SERVER_VERSION);
        assert.equal(info?.title, "VideoGen");
        assert.match(info?.description ?? "", /storyboards/);
        assert.equal(info?.websiteUrl, "https://videogen.io");
        assert.deepEqual(info?.icons, [
          {
            src: "https://videogen.io/logos/logo-mcp.svg",
            mimeType: "image/svg+xml",
            sizes: ["any"],
          },
        ]);
        const capabilities = client.getServerCapabilities();
        assert.ok(capabilities?.tools != null);
        assert.ok(capabilities?.resources != null);
        const instructions = client.getInstructions();
        assert.ok(instructions != null);
        assert.ok(Buffer.byteLength(instructions, "utf8") <= 2048);
        assert.ok(instructions.startsWith("Before setup"));

        const { tools } = await client.listTools();
        assert.equal(
          tools.some((tool) => tool.name === "edit_brief"),
          false,
        );
        const hostedWidgetToolCount =
          executionMode !== "HOSTED"
            ? 0
            : hostSurface === "CLAUDE_APP"
              ? 1 // show_media_preview only
              : 4; // show_media_preview + open_home + open_thread_home + open_uploader
        const surfaceExtraToolCount =
          hostSurface === "STANDARD"
            ? 6 // all billing tools
            : hostSurface === "CLAUDE_APP"
              ? 1 // get_billing_account only
              : 1; // get_account_management_link
        assert.equal(
          tools.length,
          65 +
            hostedWidgetToolCount +
            surfaceExtraToolCount +
            (executionMode === "HOSTED" && hostSurface === "CHATGPT_APP" ? 2 : 0),
        );
        for (const name of ["import_file", "get_file_import"]) {
          assert.equal(
            tools.some((tool) => tool.name === name),
            executionMode === "HOSTED" && hostSurface === "CHATGPT_APP",
          );
        }
        if (hostSurface === "CLAUDE_APP") {
          for (const omitted of [
            "open_home",
            "open_thread_home",
            "open_uploader",
            "get_account_management_link",
            "create_billing_order",
            "get_billing_order",
            "complete_billing_order",
            "cancel_billing_order",
            "request_billing_refund",
          ]) {
            assert.equal(
              tools.some((tool) => tool.name === omitted),
              false,
              `CLAUDE_APP must omit ${omitted}`,
            );
          }
          assert.equal(
            tools.some((tool) => tool.name === "get_billing_account"),
            true,
            "CLAUDE_APP must expose read-only get_billing_account",
          );
        }
        for (const tool of tools) {
          assert.ok(
            tool.name.length <= 64,
            `${tool.name} exceeds 64-character Claude/MCP tool name limit`,
          );
          assert.ok(
            typeof tool.title === "string" && tool.title.length > 0,
            `${tool.name} must declare a non-empty title`,
          );
          assert.equal(
            typeof tool.annotations?.readOnlyHint,
            "boolean",
            `${tool.name} must declare readOnlyHint`,
          );
          assert.equal(
            typeof tool.annotations?.destructiveHint,
            "boolean",
            `${tool.name} must declare destructiveHint`,
          );
          if (hostSurface === "CLAUDE_APP") {
            assert.equal(
              /chatgpt/i.test(tool.description ?? ""),
              false,
              `CLAUDE_APP tool ${tool.name} must not mention ChatGPT`,
            );
          }
          assert.ok(
            Buffer.byteLength(tool.description ?? "", "utf8") <= 2048,
            tool.name,
          );
          assert.equal(
            tool.annotations?.openWorldHint,
            [
              "video_to_video",
              "import_video_from_url",
              "start_assistant_chat",
              "send_assistant_message",
              "act_on_assistant_action",
            ].includes(tool.name),
            `${tool.name}: arbitrary public URL imports must be declared open-world`,
          );
          assert.equal(
            tool.annotations?.idempotentHint,
            tool.annotations?.readOnlyHint === true ||
              repeatableMutations.has(tool.name),
            tool.name,
          );
        }
        if (executionMode === "HOSTED" && hostSurface !== "CLAUDE_APP") {
          for (const name of ["upload_file", "open_uploader"]) {
            const tool = tools.find((candidate) => candidate.name === name);
            assert.ok(tool != null);
            for (const key of [
              "openai/toolInvocation/invoking",
              "openai/toolInvocation/invoked",
            ]) {
              const label = tool._meta?.[key];
              assert.ok(
                typeof label === "string" &&
                  label.length > 0 &&
                  label.length <= 64,
                key,
              );
            }
            assert.ok(tool._meta?.["openai/outputTemplate"] != null);
          }
        }
      } finally {
        await client.close();
        await server.close();
      }
    }
  }
});

void test("cancellation and uploader results satisfy their advertised schemas", async (context) => {
  const apiClient = createVideoGenClientFromToken({
    bearerToken: "test-key",
    baseUrl: "https://unused.invalid",
  });
  context.mock.method(apiClient.tools, "cancelToolExecution", () =>
    Promise.resolve({ toolExecutionId: "vg_tool_test" }),
  );
  context.mock.method(apiClient.tools, "getToolExecutionInfo", () =>
    Promise.resolve({
      toolExecutionId: "vg_tool_test",
      status: "running",
      toolType: "TEXT_TO_SPEECH",
      progressPercentage: 20,
      attemptIndex: 0,
      results: [],
      error: null,
    }),
  );
  context.mock.method(apiClient.tools, "textToSpeech", () =>
    Promise.resolve({ toolExecutionId: "vg_tool_test" }),
  );
  const server = buildMcpServer(() => apiClient, "HOSTED", null, null, true);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "output-contract-test", version: "1" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const { tools } = await client.listTools();
    const cancelTool = tools.find(
      (tool) => tool.name === "cancel_tool_execution",
    );
    assert.deepEqual(Object.keys(cancelTool?.outputSchema?.properties ?? {}), [
      "toolExecutionId",
    ]);
    const snapshotTool = tools.find(
      (tool) => tool.name === "get_tool_execution",
    );
    assert.deepEqual(snapshotTool?.outputSchema?.required, [
      "toolExecutionId",
      "status",
      "toolType",
      "progressPercentage",
      "attemptIndex",
      "results",
      "error",
    ]);
    const cancelled = await client.callTool({
      name: "cancel_tool_execution",
      arguments: { toolExecutionId: "vg_tool_test" },
    });
    assert.notEqual(cancelled.isError, true);
    assert.deepEqual(cancelled.structuredContent, {
      toolExecutionId: "vg_tool_test",
    });
    const snapshot = await client.callTool({
      name: "get_tool_execution",
      arguments: { toolExecutionId: "vg_tool_test" },
    });
    assert.notEqual(snapshot.isError, true);
    assert.equal(
      z
        .object({ status: z.literal("running"), results: z.array(z.unknown()) })
        .safeParse(snapshot.structuredContent).success,
      true,
    );
    const speech = await client.callTool({
      name: "text_to_speech",
      arguments: { text: "Hello", voiceId: "test-voice" },
    });
    assert.notEqual(speech.isError, true);
    assert.deepEqual(speech.structuredContent, {
      toolExecutionId: "vg_tool_test",
    });
    const opened = await client.callTool({
      name: "open_uploader",
      arguments: {},
    });
    assert.notEqual(opened.isError, true);
    assert.deepEqual(opened.structuredContent, { status: "ready" });
  } finally {
    await client.close();
    await server.close();
  }
});
