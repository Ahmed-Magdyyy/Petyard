import {
  UI_LAYOUT_MAX_BYTES, UI_LAYOUT_MAX_SECTIONS, UI_LAYOUT_MAX_ITEMS,
  NAVIGATION_ITEMS, BUILTIN_SECTION_TYPES, CONFIGURABLE_SECTION_TYPES,
  UUID, OBJECT_ID, SEMVER, LOCALE, COUNTRY, PROMO_LAYOUTS, PROMO_VISIBILITY,
  DISPLAY_TYPES, CARD_STYLES, PLATFORMS, AUDIENCES, UI_LAYOUT_PRODUCT_REFERENCE_FORMAT,
  PLATFORM_TARGETING_POLICY, PLATFORM_TARGETING_PLATFORMS,
} from "./uiLayout.constants.js";
import { compareVersions } from "./uiLayout.targeting.js";
import {
  object, add, keys, string, localizedText, bool, integer, oneOf, uuid, color,
  safeHttpsUrl, action,
} from "./uiLayout.fields.js";
import { inspectCatalogItems, inspectComposedSection } from "./uiLayout.blocks.js";
import { inspectProductManifest, canonicalizeProductReferences } from "./uiLayout.productReferences.js";

export { isPublicHttpsUrl } from "./uiLayout.fields.js";

import { inspectBundleSection, collectBundleIds } from "./uiLayout.bundles.js";

const SECTION_TYPES = new Set([...BUILTIN_SECTION_TYPES, ...CONFIGURABLE_SECTION_TYPES]);

function promo(data, path, errors, publish, localized) {
  const allowed = ["enabled", "visibility", "layout", "image_url", "title", "subtitle", "cta_text",
    "background_color", "title_color", "subtitle_color", "cta_background", "cta_color", "action"];
  if (!keys(data, allowed, path, errors)) return;
  bool(data.enabled, `${path}.enabled`, errors, publish);
  oneOf(data.visibility, PROMO_VISIBILITY, `${path}.visibility`, errors, publish);
  oneOf(data.layout, PROMO_LAYOUTS, `${path}.layout`, errors, publish);
  localizedText(data.title, `${path}.title`, errors, { max: 80, required: publish, localized });
  localizedText(data.subtitle, `${path}.subtitle`, errors, { max: 180, localized });
  localizedText(data.cta_text, `${path}.cta_text`, errors, { max: 30, localized });
  safeHttpsUrl(data.image_url, `${path}.image_url`, errors);
  if (publish && ["split", "full_banner"].includes(data.layout) && !data.image_url) {
    add(errors, `${path}.image_url`, "IMAGE_REQUIRED", "This layout needs an image.");
  }
  for (const field of ["background_color", "title_color", "subtitle_color", "cta_background", "cta_color"]) {
    color(data[field], `${path}.${field}`, errors);
  }
  action(data.action, `${path}.action`, errors, publish && Boolean(data.cta_text));
}

function dynamic(data, path, errors, publish, localized) {
  const allowed = ["enabled", "title", "subtitle", "display_type", "card_style",
    "columns_per_row", "limit", "show_see_all", "background_color", "action", "items"];
  if (!keys(data, allowed, path, errors)) return;
  bool(data.enabled, `${path}.enabled`, errors, publish);
  localizedText(data.title, `${path}.title`, errors, { max: 80, required: publish, localized });
  localizedText(data.subtitle, `${path}.subtitle`, errors, { max: 180, localized });
  oneOf(data.display_type, DISPLAY_TYPES, `${path}.display_type`, errors, publish);
  oneOf(data.card_style, CARD_STYLES, `${path}.card_style`, errors, publish);
  integer(data.columns_per_row, `${path}.columns_per_row`, errors, 1, 4);
  integer(data.limit, `${path}.limit`, errors, 1, UI_LAYOUT_MAX_ITEMS);
  bool(data.show_see_all, `${path}.show_see_all`, errors);
  color(data.background_color, `${path}.background_color`, errors);
  action(data.action, `${path}.action`, errors, publish && data.show_see_all === true);
  if (localized) return inspectCatalogItems(data.items, `${path}.items`, errors, { publish });
  if (data.items === undefined && !publish) return;
  if (!Array.isArray(data.items) || data.items.length > UI_LAYOUT_MAX_ITEMS ||
    (publish && data.items.length < 1)) {
    add(errors, `${path}.items`, "INVALID_ITEMS", "Must contain 1 to 20 items when published.");
    return;
  }
  const ids = new Set();
  data.items.forEach((item, index) => {
    const itemPath = `${path}.items[${index}]`;
    if (!keys(item, ["id", "name", "subtitle", "image_url", "action"], itemPath, errors)) return;
    uuid(item.id, `${itemPath}.id`, errors);
    if (ids.has(item.id)) add(errors, `${itemPath}.id`, "DUPLICATE_ID", "Item ID must be unique.");
    ids.add(item.id);
    string(item.name, `${itemPath}.name`, errors, { max: 80, required: publish });
    string(item.subtitle, `${itemPath}.subtitle`, errors, { max: 100 });
    safeHttpsUrl(item.image_url, `${itemPath}.image_url`, errors);
    action(item.action, `${itemPath}.action`, errors);
  });
}

function navigation(value, errors, publish) {
  if (!keys(value, ["items"], "content.navigation", errors, publish ? ["items"] : [])) return;
  if (value.items === undefined && !publish) return;
  if (!Array.isArray(value.items) || value.items.length > Object.keys(NAVIGATION_ITEMS).length) {
    add(errors, "content.navigation.items", "INVALID_NAVIGATION", "Must contain at most five items.");
    return;
  }
  const seen = new Set();
  const orders = new Set();
  let enabledCount = 0;
  value.items.forEach((item, index) => {
    const path = `content.navigation.items[${index}]`;
    if (!keys(item, ["key", "label_key", "icon_key", "destination", "order", "enabled"], path, errors)) return;
    const fixed = typeof item.key === "string" && Object.hasOwn(NAVIGATION_ITEMS, item.key)
      ? NAVIGATION_ITEMS[item.key] : null;
    if (!fixed || item.destination !== item.key || item.icon_key !== fixed.icon_key ||
      item.label_key !== fixed.label_key) add(errors, path, "INVALID_NAVIGATION_ITEM", "Must use a supported destination, icon, and label.");
    if (seen.has(item.key)) add(errors, `${path}.key`, "DUPLICATE_NAVIGATION", "Navigation key must be unique.");
    seen.add(item.key);
    integer(item.order, `${path}.order`, errors, 0, Object.keys(NAVIGATION_ITEMS).length - 1, true);
    if (orders.has(item.order)) add(errors, `${path}.order`, "DUPLICATE_ORDER", "Order must be unique.");
    orders.add(item.order);
    bool(item.enabled, `${path}.enabled`, errors, true);
    if (item.enabled === true) enabledCount += 1;
  });
  if (publish && (!value.items.some((item) => item?.key === "home" && item.enabled === true) ||
    enabledCount < 1)) {
    add(errors, "content.navigation.items", "HOME_NAVIGATION_REQUIRED", "An enabled home destination is required.");
  }
}

function fab(value, errors) {
  if (value === undefined) return;
  const path = "content.floating_action_button";
  if (!keys(value, ["enabled", "key", "icon_key", "action"], path, errors, ["enabled"])) return;
  bool(value.enabled, `${path}.enabled`, errors, true);
  if (value.key !== undefined && value.key !== "chatbot") add(errors, `${path}.key`, "INVALID_FAB", "Must be chatbot.");
  if (value.icon_key !== undefined && value.icon_key !== "chatbot") add(errors, `${path}.icon_key`, "INVALID_FAB", "Must be chatbot.");
  if (value.action !== undefined &&
    (!object(value.action) || value.action.type !== "route" || value.action.destination !== "chatbot" ||
      Object.keys(value.action).some((key) => !["type", "destination"].includes(key)))) {
    add(errors, `${path}.action`, "INVALID_FAB", "Must route to chatbot.");
  }
}

export function inspectLayoutContent(value, { publish = false } = {}) {
  const errors = [];
  if (!keys(value, ["sections", "navigation", "floating_action_button", "product_reference_format", "product_ids", "bundle_ids"], "content", errors,
    publish ? ["sections", "navigation"] : [])) return { valid: false, errors, content: null };
  const localized = value.product_reference_format === UI_LAYOUT_PRODUCT_REFERENCE_FORMAT;
  if (value.product_reference_format !== undefined && !localized) {
    add(errors, "content.product_reference_format", "UNSUPPORTED_PRODUCT_REFERENCE_FORMAT", "Only id_only_v1 is supported.");
  }
  if (!localized && value.product_ids !== undefined) {
    add(errors, "content.product_ids", "UNSUPPORTED_PRODUCT_REFERENCE_FORMAT", "product_ids requires id_only_v1.");
  }
  let size;
  try { size = Buffer.byteLength(JSON.stringify(value), "utf8"); }
  catch {
    add(errors, "content", "INVALID_OBJECT", "Must be bounded JSON content.");
    return { valid: false, errors, content: null };
  }
  if (size > UI_LAYOUT_MAX_BYTES) {
    add(errors, "content", "PAYLOAD_TOO_LARGE", "Layout exceeds 256 KiB.");
    return { valid: false, errors, content: null };
  }
  if (value.sections !== undefined) {
    if (!Array.isArray(value.sections) || value.sections.length > UI_LAYOUT_MAX_SECTIONS ||
      (publish && value.sections.length < 1)) {
      add(errors, "content.sections", "INVALID_SECTIONS", "Must contain 1 to 30 sections when published.");
    } else {
      const ids = new Set();
      const sectionKeys = new Set();
      const builtins = new Set();
      const positions = new Set();
      value.sections.forEach((section, index) => {
        const path = `content.sections[${index}]`;
        if (!keys(section, ["id", "section_type", "key", "name", "position", "data"], path, errors)) return;
        uuid(section.id, `${path}.id`, errors);
        const sectionIdentity = localized && typeof section.id === "string" ? section.id.toLowerCase() : section.id;
        if (ids.has(sectionIdentity)) add(errors, `${path}.id`, "DUPLICATE_ID", "Section ID must be unique.");
        ids.add(sectionIdentity);
        if (!SECTION_TYPES.has(section.section_type)) add(errors, `${path}.section_type`, "UNSUPPORTED_SECTION", "Section type is not supported by the customer app.");
        if (BUILTIN_SECTION_TYPES.includes(section.section_type)) {
          if (builtins.has(section.section_type)) add(errors, `${path}.section_type`, "DUPLICATE_BUILTIN", "Built-in section cannot repeat.");
          builtins.add(section.section_type);
        }
        string(section.key, `${path}.key`, errors, { max: 80 });
        if (section.key !== undefined) {
          if (sectionKeys.has(section.key)) add(errors, `${path}.key`, "DUPLICATE_KEY", "Section key must be unique.");
          sectionKeys.add(section.key);
        }
        const bundles = section.section_type === "bundles";
        string(section.name, `${path}.name`, errors, { max: 120, required: publish && !localized && !bundles });
        const position = bundles && section.position === undefined ? index : section.position;
        integer(position, `${path}.position`, errors, 0, UI_LAYOUT_MAX_SECTIONS - 1, true);
        if (positions.has(position)) add(errors, `${path}.position`, "DUPLICATE_POSITION", "Position must be unique.");
        positions.add(position);
        if (publish && localized && position !== index) {
          add(errors, `${path}.position`, "NON_CONTIGUOUS_POSITION", "New-profile sections must be ordered with contiguous positions starting at zero.");
        }
        if (!object(section.data)) add(errors, `${path}.data`, "INVALID_OBJECT", "Must be an object.");
        else if (BUILTIN_SECTION_TYPES.includes(section.section_type) && Object.keys(section.data).length) {
          add(errors, `${path}.data`, "BUILTIN_DATA_UNSUPPORTED", "Built-in section data must be empty.");
        } else if (section.section_type === "admin_promo") promo(section.data, `${path}.data`, errors, publish, localized);
        else if (section.section_type === "dynamic_section") dynamic(section.data, `${path}.data`, errors, publish, localized);
        else if (bundles) inspectBundleSection(section.data, `${path}.data`, errors);
        else if (section.section_type === "composed_section") {
          if (!localized) add(errors, `${path}.section_type`, "UNSUPPORTED_PRODUCT_REFERENCE_FORMAT", "Custom blocks require id_only_v1.");
          else inspectComposedSection(section.data, `${path}.data`, errors, { publish });
        }
      });
    }
  }
  if (value.navigation !== undefined) navigation(value.navigation, errors, publish);
  fab(value.floating_action_button, errors);
  // Only traverse a structurally valid, bounded document.
  if (!errors.length && localized) inspectProductManifest(value, errors);
  if (errors.length) return { valid: false, errors, content: null };
  const content = structuredClone(value);
  if (Array.isArray(content.sections)) {
    content.sections.forEach((section, index) => {
      if (section.section_type === "bundles") {
        section.position ??= index;
        section.data.bundle_ids = section.data.bundle_ids.map((id) => id.toLowerCase());
      }
    });
    content.sections.sort((a, b) => a.position - b.position);
    content.sections.forEach((section, position) => { section.position = position; });
  }
  if (Array.isArray(content.navigation?.items)) {
    content.navigation.items.sort((a, b) => a.order - b.order);
    content.navigation.items.forEach((item, order) => { item.order = order; });
  }
  if (localized) canonicalizeProductReferences(content);
  const bundleIds = collectBundleIds(content);
  if (bundleIds.length || content.bundle_ids !== undefined) content.bundle_ids = bundleIds;
  return { valid: true, errors: [], content };
}

export function inspectTargeting(value) {
  const errors = [];
  const path = "targeting";
  const allowed = ["platforms", "locales", "country_codes", "location_ids",
    "min_app_version", "max_app_version", "audience", "priority", "policy"];
  if (!keys(value, allowed, path, errors)) return { valid: false, errors };
  const platformPolicy = value.policy === PLATFORM_TARGETING_POLICY;
  if (value.policy !== undefined && !platformPolicy) {
    add(errors, `${path}.policy`, "INVALID_TARGETING_POLICY", "Unsupported targeting policy.");
  }
  const platforms = platformPolicy ? PLATFORM_TARGETING_PLATFORMS : PLATFORMS;
  if (platformPolicy && (value.platforms === undefined || (Array.isArray(value.platforms) && !value.platforms.length))) {
    add(errors, `${path}.platforms`, "TARGET_LIST", "Select at least one platform.");
  }
  for (const [field, enumSet, max] of [["platforms", platforms, platforms.size], ["locales", null, 20],
    ["country_codes", null, 250], ["location_ids", null, 100]]) {
    const list = value[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > max || new Set(list).size !== list.length ||
      list.some((item) => typeof item !== "string" || (enumSet && !enumSet.has(item)) ||
        (field === "locales" && !LOCALE.test(item)) ||
        (field === "country_codes" && !COUNTRY.test(item)) ||
        (field === "location_ids" && !UUID.test(item) && !OBJECT_ID.test(item)))) {
      add(errors, `${path}.${field}`, platformPolicy && field === "platforms" ? "TARGET_LIST" : "INVALID_TARGET_LIST",
        "Contains invalid or duplicate target values.");
    }
  }
  for (const field of ["min_app_version", "max_app_version"]) {
    const version = value[field];
    if (version !== undefined && version !== null && (typeof version !== "string" || !SEMVER.test(version))) {
      add(errors, `${path}.${field}`, "INVALID_APP_VERSION", "Must be a semantic version.");
    }
  }
  if (typeof value.min_app_version === "string" && SEMVER.test(value.min_app_version) &&
    typeof value.max_app_version === "string" && SEMVER.test(value.max_app_version)) {
    if (compareVersions(value.min_app_version, value.max_app_version) > 0) {
      add(errors, `${path}.max_app_version`, "INVALID_APP_VERSION_RANGE", "Maximum app version precedes minimum.");
    }
  }
  oneOf(value.audience, AUDIENCES, `${path}.audience`, errors);
  integer(value.priority, `${path}.priority`, errors, 0, 1000);
  return { valid: errors.length === 0, errors };
}

export function publicLayoutContent(content) {
  // The setting is saved with drafts/versions but the current Flutter app cannot apply it.
  return {
    sections: content.sections, navigation: content.navigation,
    ...(content.bundle_ids?.length ? { bundle_ids: content.bundle_ids } : {}),
    ...(content.product_reference_format === UI_LAYOUT_PRODUCT_REFERENCE_FORMAT ? {
      product_reference_format: content.product_reference_format, product_ids: content.product_ids,
    } : {}),
  };
}
