import { type VideogenEnvironment } from "./env";

const GCP_EMERGENCY_CONTROLS_BUCKET_NAME = "videogen-emergency-controls";
const EMERGENCY_BLOCK_POLL_INTERVAL_MS = 5_000;
const EMERGENCY_BLOCK_THROTTLED_WAKEUP_TIMEOUT_MS = 300;
const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const TOKEN_EXPIRY_SAFETY_BUFFER_MS = 60_000;
const GCS_FETCH_TIMEOUT_MS = 3_000;
const ERROR_LOG_COOLDOWN_MS = 60_000;

export const MCP_EMERGENCY_BLOCK_RETRY_AFTER_SECONDS = "300";

export const MCP_EMERGENCY_BLOCK_JSON_BODY = {
  error: "VideoGen is temporarily unavailable. Please try again later.",
  code: "SERVICE_UNAVAILABLE",
} as const;

type HostedEnv = Exclude<VideogenEnvironment, "LOCAL">;

const toHostedEnv = (env: VideogenEnvironment): HostedEnv | null => {
  switch (env) {
    case "DEV":
    case "PRERELEASE":
    case "PROD": {
      return env;
    }
    case "LOCAL": {
      return null;
    }
  }
};

export interface McpEmergencyBlockGuard {
  ensureFreshAndGetIsBlocked: () => Promise<boolean>;
  stop: () => void;
}

/**
 * Hosted-only GCS ETag poller for the remote VideoGen MCP Cloud Run server.
 *
 * Only activates when running on Cloud Run (`process.env.K_SERVICE != null`)
 * in a hosted VideoGen environment (`DEV`, `PRERELEASE`, `PROD`), so external
 * self-hosted or stdio `@videogen/mcp` users never touch GCE metadata or GCS.
 */
export const createMcpEmergencyBlockGuard = ({
  env,
}: {
  env: VideogenEnvironment;
}): McpEmergencyBlockGuard => {
  const hostedEnv = toHostedEnv(env);
  const isCloudRun = process.env.K_SERVICE != null && process.env.K_SERVICE.length > 0;

  if (hostedEnv == null || !isCloudRun) {
    return {
      ensureFreshAndGetIsBlocked: async () => false,
      stop: () => undefined,
    };
  }

  const isAlwaysOnCpu = process.env.VIDEOGEN_CPU_ALWAYS_ALLOCATED === "1";
  const encodedObjectPath = encodeURIComponent(`gcp-block/${hostedEnv}.json`);
  const gcsMediaUrl = `https://storage.googleapis.com/storage/v1/b/${GCP_EMERGENCY_CONTROLS_BUCKET_NAME}/o/${encodedObjectPath}?alt=media`;

  let isBlocked = false;
  let lastEtag: string | null = null;
  let lastSyncedAtMse = 0;
  let hasLoadedOnce = false;
  let cachedToken: { token: string; expiresAtMse: number } | null = null;
  let inFlightSync: Promise<void> | null = null;
  let lastErrorLoggedAtMse = 0;

  const logWarningThrottled = (message: string, err: unknown): void => {
    const nowMse = Date.now();
    if (nowMse - lastErrorLoggedAtMse < ERROR_LOG_COOLDOWN_MS) {
      return;
    }
    lastErrorLoggedAtMse = nowMse;

    const detail = err instanceof Error ? err.message : String(err);
    process.stdout.write(
      `${JSON.stringify({
        severity: "WARNING",
        service: "videogen-mcp",
        env: hostedEnv,
        timestamp: new Date().toISOString(),
        message,
        detail,
      })}\n`,
    );
  };

  const getMetadataAccessToken = async (): Promise<
    { ok: true; token: string } | { ok: false; detail: string }
  > => {
    const nowMse = Date.now();
    if (cachedToken != null && cachedToken.expiresAtMse - TOKEN_EXPIRY_SAFETY_BUFFER_MS > nowMse) {
      return { ok: true, token: cachedToken.token };
    }

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), GCS_FETCH_TIMEOUT_MS);
    timeoutHandle.unref();

    try {
      const response = await fetch(METADATA_TOKEN_URL, {
        headers: { "Metadata-Flavor": "Google" },
        signal: controller.signal,
      });

      if (!response.ok) {
        return {
          ok: false,
          detail: `Metadata token request failed with HTTP ${response.status}`,
        };
      }

      const payload: unknown = await response.json();
      if (typeof payload !== "object" || payload == null) {
        return {
          ok: false,
          detail: "Metadata token response was not an object",
        };
      }

      const accessToken: unknown = Reflect.get(payload, "access_token");
      const expiresInSec: unknown = Reflect.get(payload, "expires_in");
      if (typeof accessToken !== "string" || accessToken.length === 0) {
        return {
          ok: false,
          detail: "Metadata token response missing access_token",
        };
      }

      const ttlMs =
        typeof expiresInSec === "number" && expiresInSec > 0 ? expiresInSec * 1000 : 300_000;
      cachedToken = {
        token: accessToken,
        expiresAtMse: Date.now() + ttlMs,
      };
      return { ok: true, token: accessToken };
    } finally {
      clearTimeout(timeoutHandle);
    }
  };

  const syncOnce = async (): Promise<void> => {
    if (inFlightSync != null) {
      return await inFlightSync;
    }

    const task = (async (): Promise<void> => {
      try {
        const tokenResult = await getMetadataAccessToken();
        if (!tokenResult.ok) {
          logWarningThrottled(
            "Failed to poll GCP emergency block state from GCS; retaining last-known state @mcpEmergencyBlock",
            tokenResult.detail,
          );
          return;
        }

        const headers: Record<string, string> = {
          Authorization: `Bearer ${tokenResult.token}`,
          "Cache-Control": "no-cache",
        };
        if (lastEtag != null) {
          headers["If-None-Match"] = lastEtag;
        }

        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => controller.abort(), GCS_FETCH_TIMEOUT_MS);
        timeoutHandle.unref();

        try {
          const response = await fetch(gcsMediaUrl, {
            method: "GET",
            headers,
            signal: controller.signal,
          });

          const nowMse = Date.now();
          if (response.status === 304) {
            lastSyncedAtMse = nowMse;
            hasLoadedOnce = true;
            return;
          }

          if (response.status === 404) {
            lastEtag = null;
            isBlocked = false;
            lastSyncedAtMse = nowMse;
            hasLoadedOnce = true;
            return;
          }

          if (!response.ok) {
            logWarningThrottled(
              "Failed to poll GCP emergency block state from GCS; retaining last-known state @mcpEmergencyBlock",
              `GCS emergency block poll failed with HTTP ${response.status}`,
            );
            return;
          }

          const payload: unknown = await response.json();
          if (typeof payload !== "object" || payload == null) {
            logWarningThrottled(
              "Failed to poll GCP emergency block state from GCS; retaining last-known state @mcpEmergencyBlock",
              "GCS emergency block JSON was not an object",
            );
            return;
          }

          const blockedValue: unknown = Reflect.get(payload, "blocked");
          if (typeof blockedValue !== "boolean") {
            logWarningThrottled(
              "Failed to poll GCP emergency block state from GCS; retaining last-known state @mcpEmergencyBlock",
              "GCS emergency block JSON missing boolean blocked field",
            );
            return;
          }

          lastEtag = response.headers.get("etag");
          isBlocked = blockedValue;
          lastSyncedAtMse = nowMse;
          hasLoadedOnce = true;
        } finally {
          clearTimeout(timeoutHandle);
        }
      } catch (err: unknown) {
        logWarningThrottled(
          "Failed to poll GCP emergency block state from GCS; retaining last-known state @mcpEmergencyBlock",
          err,
        );
      }
    })();

    inFlightSync = task;
    try {
      await task;
    } finally {
      if (inFlightSync === task) {
        inFlightSync = null;
      }
    }
  };

  void syncOnce();

  const pollIntervalHandle: ReturnType<typeof setInterval> | null = isAlwaysOnCpu
    ? setInterval(() => {
        void syncOnce();
      }, EMERGENCY_BLOCK_POLL_INTERVAL_MS)
    : null;
  pollIntervalHandle?.unref();

  return {
    ensureFreshAndGetIsBlocked: async (): Promise<boolean> => {
      if (
        !isAlwaysOnCpu &&
        (!hasLoadedOnce || Date.now() - lastSyncedAtMse >= EMERGENCY_BLOCK_POLL_INTERVAL_MS)
      ) {
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        const timeoutPromise = new Promise<void>((resolve) => {
          timeoutHandle = setTimeout(resolve, EMERGENCY_BLOCK_THROTTLED_WAKEUP_TIMEOUT_MS);
          timeoutHandle.unref();
        });

        try {
          await Promise.race([syncOnce(), timeoutPromise]);
        } finally {
          if (timeoutHandle != null) {
            clearTimeout(timeoutHandle);
          }
        }
      }

      return isBlocked;
    },
    stop: () => {
      if (pollIntervalHandle != null) {
        clearInterval(pollIntervalHandle);
      }
    },
  };
};
