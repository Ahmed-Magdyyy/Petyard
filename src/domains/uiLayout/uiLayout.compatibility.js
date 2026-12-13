import { SEMVER, UI_LAYOUT_PRODUCT_REFERENCE_FORMAT, PLATFORM_TARGETING_PLATFORMS,
  UI_LAYOUT_BUNDLES_FEATURE } from "./uiLayout.constants.js";
import { compareVersions, isWebPlatform, usesPlatformTargeting } from "./uiLayout.targeting.js";
import { collectLayoutReferences } from "./uiLayout.productReferences.js";

export function getIdOnlyMinimumAppVersion() {
  const value = process.env.UI_BUILDER_ID_ONLY_MIN_APP_VERSION;
  return typeof value === "string" && SEMVER.test(value) ? value : null;
}

export function getExtensionsMinimumAppVersion() {
  const value = process.env.UI_BUILDER_EXTENSIONS_MIN_APP_VERSION;
  return typeof value === "string" && SEMVER.test(value) ? value : null;
}

export function getNativePlatformMinimumVersion() {
  const value = process.env.UI_BUILDER_NATIVE_MIN_APP_VERSION;
  return typeof value === "string" && SEMVER.test(value) ? value : null;
}

export function usesUiLayoutExtensions(content) {
  return requiredFeatures(content).some((feature) => feature === "banner_carousel" || feature === "subcategory_actions");
}

function requiredFeatures(content) {
  const features = [];
  const references = collectLayoutReferences(content);
  if (content?.product_reference_format === UI_LAYOUT_PRODUCT_REFERENCE_FORMAT) features.push("id_only_v1");
  if (references.some((entry) => entry.path.includes(".image_urls["))) features.push("banner_carousel");
  if (references.some((entry) => entry.type === "subcategory")) features.push("subcategory_actions");
  if (content?.sections?.some((section) => section.section_type === "bundles")) features.push(UI_LAYOUT_BUNDLES_FEATURE);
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
    [UI_LAYOUT_BUNDLES_FEATURE]: minimum,
  };
  return Object.fromEntries([...PLATFORM_TARGETING_PLATFORMS].map((platform) => [
    platform, Object.fromEntries(Object.entries(gates).map(([feature, gate]) => {
      const approval = configured?.[platform]?.[feature];
      if (approval === true) return [feature, true];
      if (typeof approval !== "string" || !SEMVER.test(approval)) return [feature, null];
      if (isWebPlatform(platform)) return [feature, approval];
      return [feature, gate && (compareVersions(approval, gate) < 0 ? gate : approval)];
    })),
  ]));
}

export function inspectPublicationCompatibility(content, targeting, minimum, extensionsMinimum, renderers) {
  if (!usesPlatformTargeting(targeting)) {
    if (requiredFeatures(content).includes(UI_LAYOUT_BUNDLES_FEATURE)) {
      return [{ path: "targeting.policy", code: "PLATFORM_POLICY_UNAVAILABLE",
        message: "Use platform targeting to publish bundles." }];
    }
    return inspectClientCompatibility(content, targeting, minimum, extensionsMinimum);
  }
  return requiredFeatures(content).flatMap((feature) => targeting.platforms
    .filter((platform) => !renderers[platform]?.[feature])
    .map((platform) => ({
      path: "targeting.platforms", code: "PLATFORM_FEATURE_UNSUPPORTED", platform, feature,
      details: { platform, feature },
      message: "This feature is not approved on the selected platform.",
      allowed_actions: ["change_platforms", "change_content", "request_renderer_approval"],
    })));
}

export function supportsPlatformContent(content, request, renderers, nativeMinimum) {
  return requiredFeatures(content).every((feature) => {
    const approval = renderers[request.platform]?.[feature];
    if (!approval) return false;
    if (feature === UI_LAYOUT_BUNDLES_FEATURE && !request.features?.includes(feature)) return false;
    if (isWebPlatform(request.platform)) return true;
    const featureMinimum = approval === true ? nativeMinimum : approval;
    return request.appVersion && featureMinimum &&
      compareVersions(request.appVersion, featureMinimum) >= 0 &&
      (!nativeMinimum || compareVersions(request.appVersion, nativeMinimum) >= 0);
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
