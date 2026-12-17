// Mirrors the query parameter defined in base/src/logic/error/billingErrorDeepLink.ts.
export const BILLING_ERROR_DEEP_LINK_PARAM = "vg_error";
const DIRECT_ACTION_PARAM = "vg_action";
const ALLOWED_DIRECT_BILLING_ACTIONS: ReadonlySet<string> = new Set([
  "OPEN_UPGRADE",
  "OPEN_PURCHASE_CREDITS",
]);
const DIRECT_TOP_UPS_PATH = "/enable-top-ups";

const isValidBillingErrorUrl = (url: URL): boolean => {
  if (url.pathname !== "/") {
    return false;
  }

  return (
    url.searchParams.getAll(BILLING_ERROR_DEEP_LINK_PARAM).length <= 1 &&
    [...url.searchParams.keys()].every((key) => key === BILLING_ERROR_DEEP_LINK_PARAM)
  );
};

const isValidDirectBillingActionUrl = (url: URL): boolean => {
  if (url.pathname === DIRECT_TOP_UPS_PATH) {
    return [...url.searchParams.keys()].length === 0;
  }

  if (url.pathname !== "/") {
    return false;
  }

  const actions = url.searchParams.getAll(DIRECT_ACTION_PARAM);
  return (
    actions.length === 1 &&
    actions[0] != null &&
    ALLOWED_DIRECT_BILLING_ACTIONS.has(actions[0]) &&
    [...url.searchParams.keys()].every((key) => key === DIRECT_ACTION_PARAM)
  );
};

export function getAppAccountCta(
  value: unknown,
  appOrigin: string,
  options?: { allowDirectActions?: boolean },
) {
  if (
    typeof value !== "object" ||
    value == null ||
    !("label" in value) ||
    typeof value.label !== "string" ||
    !("url" in value) ||
    typeof value.url !== "string"
  ) {
    return null;
  }

  try {
    const url = new URL(value.url);
    if (
      url.origin !== appOrigin ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash.length > 0
    ) {
      return null;
    }

    const allowed =
      isValidBillingErrorUrl(url) ||
      (options?.allowDirectActions === true && isValidDirectBillingActionUrl(url));
    if (!allowed) {
      return null;
    }

    url.search = url.searchParams.toString();
    return {
      label: value.label,
      url: url.toString(),
      ...("message" in value && typeof value.message === "string"
        ? { message: value.message }
        : {}),
    };
  } catch {
    return null;
  }
}
