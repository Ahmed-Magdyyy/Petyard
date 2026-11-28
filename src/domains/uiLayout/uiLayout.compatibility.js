import { SEMVER, UI_LAYOUT_PRODUCT_REFERENCE_FORMAT, PLATFORM_TARGETING_PLATFORMS } from "./uiLayout.constants.js";
import { compareVersions, usesPlatformTargeting } from "./uiLayout.targeting.js";
import { collectLayoutReferences } from "./uiLayout.productReferences.js";

// No compatible customer release has been agreed yet. Unset/invalid means no publication.
export function getIdOnlyMinimumAppVersion() {
  const value = process.env.UI_BUILDER_ID_ONLY_MIN_APP_VERSION;
  return typeof value === "string" && SEMVER.test(value) ? value : null;
}

export function getExtensionsMinimumAppVersion() {
  const value = process.env.UI_BUILDER_EXTENSIONS_MIN_APP_VERSION;
  return typeof value === "string" && SEMVER.test(value) ? value : null;
}

export function usesUiLayoutExtensions(content) {
  return requiredFeatures(content).some((feature) => feature !== "id_only_v1");
}

function requiredFeatures(content) {
  const features = [];
  const references = collectLayoutReferences(content);
  if (content?.product_reference_format === UI_LAYOUT_PRODUCT_REFERENCE_FORMAT) features.push("id_only_v1");
  if (references.some((entry) => entry.path.includes(".image_urls["))) features.push("banner_carousel");
  if (references.some((entry) => entry.type === "subcategory")) features.push("subcategory_actions");
  return features;
}

export function getPlatformRenderers(minimum = getIdOnlyMinimumAppVersion(),
  extensionsMinimum = getExtensionsMinimumAppVersion()) {
  let configured;
  try {
    configured = JSON.parse(process.env.UI_BUILDER_PLATFORM_RENDERERS ?? "{}");
  } catch {
    configured = {};
  }
  const gates = {
    id_only_v1: minimum, banner_carousel: extensionsMinimum, subcategory_actions: extensionsMinimum,
  };
  return Object.fromEntries([...PLATFORM_TARGETING_PLATFORMS].map((platform) => [
    platform, Object.fromEntries(Object.entries(gates).map(([feature, gate]) => {
      const floor = configured?.[platform]?.[feature];
      if (!gate || typeof floor !== "string" || !SEMVER.test(floor)) return [feature, null];
      const native = platform === "ios" || platform === "android";
      return [feature, native && compareVersions(floor, gate) < 0 ? gate : floor];
    })),
  ]));
}

export function inspectPublicationCompatibility(content, targeting, minimum, extensionsMinimum, renderers) {
  if (!usesPlatformTargeting(targeting)) {
    return inspectClientCompatibility(content, targeting, minimum, extensionsMinimum);
  }
  return requiredFeatures(content).flatMap((feature) => targeting.platforms
    .filter((platform) => {
      const floor = renderers[platform]?.[feature];
      return !floor || (targeting.max_app_version && compareVersions(floor, targeting.max_app_version) > 0);
    })
    .map((platform) => ({
      path: "targeting.platforms", code: "PLATFORM_FEATURE_UNSUPPORTED", platform, feature,
      message: "No approved customer renderer supports this feature within this platform's saved scope.",
      allowed_actions: ["change_platforms", "change_content", "request_renderer_approval"],
    })));
}

export function supportsPlatformContent(content, request, renderers) {
  return requiredFeatures(content).every((feature) => {
    const floor = renderers[request.platform]?.[feature];
    return floor && request.appVersion && compareVersions(request.appVersion, floor) >= 0;
  });
}

export function inspectClientCompatibility(content, targeting, minimum = getIdOnlyMinimumAppVersion(),
  extensionsMinimum = getExtensionsMinimumAppVersion()) {
  const errors = [];
  const version = targeting?.min_app_version;
  if (content.product_reference_format === UI_LAYOUT_PRODUCT_REFERENCE_FORMAT &&
    (typeof minimum !== "string" || !SEMVER.test(minimum) ||
    typeof version !== "string" || !SEMVER.test(version) || compareVersions(version, minimum) < 0)) {
    errors.push({ path: "targeting.min_app_version", code: "CLIENT_VERSION_UNSUPPORTED",
      message: minimum ? `New content must target app version ${minimum} or later.` :
        "New-format publication is disabled until the first compatible customer-app version is configured." });
  }
  if (usesUiLayoutExtensions(content) &&
    (typeof extensionsMinimum !== "string" || !SEMVER.test(extensionsMinimum) ||
      typeof version !== "string" || !SEMVER.test(version) || compareVersions(version, extensionsMinimum) < 0)) {
    errors.push({ path: "targeting.min_app_version", code: "CLIENT_VERSION_UNSUPPORTED",
      message: extensionsMinimum ? `Subcategory/carousel content must target app version ${extensionsMinimum} or later.` :
        "Subcategory/carousel publication is disabled until a compatible customer-app version is configured." });
  }
  return errors;
}
