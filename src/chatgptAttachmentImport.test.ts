import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowedChatgptAttachmentDownloadUrl } from "./chatgptAttachmentFiles";
import { formatAttachmentImportRejection } from "./chatgptAttachmentImport";

void test("server-side Blob imports do not expand browser uploader access", () => {
  assert.equal(
    isAllowedChatgptAttachmentDownloadUrl(
      "https://oaisdmntprwestus.blob.core.windows.net/files/input",
    ),
    false,
  );
});

void test("rejection diagnostics distinguish unresolved inputs without exposing capabilities", () => {
  assert.deepEqual(JSON.parse(formatAttachmentImportRejection("")), {
    message: "ChatGPT attachment import rejected",
    reason: "EMPTY_DOWNLOAD_URL",
    hostname: null,
  });
  for (const value of ["/mnt/data/private.png", "file_private"]) {
    assert.deepEqual(JSON.parse(formatAttachmentImportRejection(value)), {
      message: "ChatGPT attachment import rejected",
      reason: "MALFORMED_DOWNLOAD_URL",
      hostname: null,
    });
  }
  const diagnostic = formatAttachmentImportRejection(
    "https://private-user:private-password@unsupported.invalid/private-file?sig=private-signature#private-fragment",
  );
  assert.deepEqual(JSON.parse(diagnostic), {
    message: "ChatGPT attachment import rejected",
    reason: "UNSUPPORTED_DOWNLOAD_URL",
    hostname: "unsupported.invalid",
  });
  assert.equal(diagnostic.includes("private-"), false);
  assert.equal(
    formatAttachmentImportRejection(`https://${"x".repeat(1000)}.invalid/path`).length < 400,
    true,
  );
});
