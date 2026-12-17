import { isAllowedChatgptAttachmentDownloadUrl } from "./chatgptAttachmentFiles";

/**
 * Native fileParams can deliver an OpenAI Blob URL rather than a CDN URL.
 * Keep this server-side policy aligned with base getIsChatgptAttachmentDownloadUrl.
 * Only the isolated importer fetches these URLs. Browser uploader URLs retain
 * their separate CDN/CSP policy; this does not enable arbitrary Azure accounts.
 * Delivery evidence: https://ntlx.github.io/ServerFS_MCP/docs/binary-transfer/
 */
export function isAllowedChatgptAttachmentImportUrl(value: string): boolean {
  if (isAllowedChatgptAttachmentDownloadUrl(value)) return true;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      /^oaisdmntpr[a-z0-9]{1,14}\.blob\.core\.windows\.net$/.test(url.hostname)
    );
  } catch {
    return false;
  }
}

/** No capability path, query, credentials, file ids, or filenames enter logs. */
export function formatAttachmentImportRejection(value: string): string {
  let hostname: string | null = null;
  let reason = value.length === 0 ? "EMPTY_DOWNLOAD_URL" : "MALFORMED_DOWNLOAD_URL";
  try {
    const parsedHostname = new URL(value).hostname;
    hostname = parsedHostname.length <= 253 ? parsedHostname : null;
    reason = "UNSUPPORTED_DOWNLOAD_URL";
  } catch {
    // A local path or unresolved file id cannot be downloaded by this server.
  }
  return `${JSON.stringify({
    message: "ChatGPT attachment import rejected",
    reason,
    hostname,
  })}\n`;
}
