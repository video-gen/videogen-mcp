import { registerOpenInAppTarget } from "./registerOpenInAppTarget";

let resolvedHostOrigin: string | null = null;
let openLinkRequestCounter = 0;

/**
 * Opens an external URL through whichever host bridge is active:
 * 1. ChatGPT Apps SDK (`window.openai.openExternal` with `redirectUrl: false`)
 * 2. Standard MCP Apps JSON-RPC (`ui/open-link` — used by Claude MCP Apps, where
 *    allowlisted origins open without a confirmation prompt)
 * 3. Direct browser `window.open` fallback outside an iframe host
 */
export function openWidgetExternalUrl(url: string): void {
  if (window.openai?.openExternal != null) {
    // ChatGPT appends `?redirectUrl=...` unless we disable it, which can
    // replace our `/media?storageFileId=` query.
    window.openai.openExternal({ href: url, redirectUrl: false });
    return;
  }

  if (window.parent != null && window.parent !== window) {
    openLinkRequestCounter += 1;
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        id: `videogen-open-link-${openLinkRequestCounter}`,
        method: "ui/open-link",
        params: { url },
      },
      resolvedHostOrigin ?? "*",
    );
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

/** Complete the MCP Apps handshake before the host delivers widget input/results. */
export function initializeWidgetBridge(appName: string): void {
  const appUrl = document.getElementById(`${appName}-root`)?.dataset.appUrl;
  if (appUrl != null) registerOpenInAppTarget(appUrl);
  const requestId = "videogen-widget-init";

  const onMessage = (event: MessageEvent<unknown>): void => {
    if (event.source !== window.parent) {
      return;
    }

    const message = event.data;
    if (
      typeof message !== "object" ||
      message == null ||
      !("jsonrpc" in message) ||
      message.jsonrpc !== "2.0" ||
      !("id" in message) ||
      message.id !== requestId ||
      "error" in message ||
      !("result" in message) ||
      typeof message.result !== "object" ||
      message.result == null
    ) {
      return;
    }

    const targetOrigin =
      typeof event.origin === "string" && event.origin !== "" && event.origin !== "null"
        ? event.origin
        : "*";
    resolvedHostOrigin = targetOrigin === "*" ? null : targetOrigin;

    window.removeEventListener("message", onMessage);
    window.parent.postMessage({
      jsonrpc: "2.0",
      method: "ui/notifications/initialized",
      params: {},
    }, targetOrigin);
    if (appUrl != null) window.openai?.setOpenInAppUrl?.({ href: appUrl });
  };

  window.addEventListener("message", onMessage);
  window.parent.postMessage({
    jsonrpc: "2.0",
    id: requestId,
    method: "ui/initialize",
    params: {
      appInfo: { name: appName, version: "2.6.1" },
      appCapabilities: {},
      protocolVersion: "2026-01-26",
    },
  }, "*");
}
