import { ManualBundle, supportedBundleOrigin } from "../bundle/bundle.model.js";
import { OBJECT_ID, UI_LAYOUT_MAX_BUNDLE_IDS } from "./uiLayout.constants.js";
import { add, keys, localizedText, object } from "./uiLayout.fields.js";

export const bundleDesigns = ["carousel", "featured"];

export function inspectBundleSection(data, path, errors) {
  if (!keys(data, ["title", "design", "bundle_ids"], path, errors, ["title", "design", "bundle_ids"])) return;
  if (!object(data.title)) add(errors, `${path}.title`, "LOCALIZED_TEXT_INVALID", "Use an en/ar title map.");
  else localizedText(data.title, `${path}.title`, errors, { max: 120, required: true, localized: true });
  if (!bundleDesigns.includes(data.design)) add(errors, `${path}.design`, "INVALID_ENUM", "Use carousel or featured.");
  const ids = data.bundle_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > UI_LAYOUT_MAX_BUNDLE_IDS ||
    (data.design === "featured" && ids.length !== 1) ||
    ids.some((id) => typeof id !== "string" || !OBJECT_ID.test(id)) ||
    new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) {
    add(errors, `${path}.bundle_ids`, "INVALID_BUNDLE_IDS", "Use unique bundle IDs in display order. Carousel takes 1 to 20 and featured takes 1.");
  }
}

export function collectBundleIds(content) {
  return [...new Set((content?.sections ?? []).filter((section) => section.section_type === "bundles")
    .flatMap((section) => section.data.bundle_ids.map((id) => id.toLowerCase())))];
}

export async function inspectPublishedBundleReferences(content, { model = ManualBundle, session = null } = {}) {
  const ids = collectBundleIds(content);
  if (!ids.length) return [];
  const rows = await model.find({ _id: { $in: ids }, status: "published" })
    .select("_id origin aiEvidenceJson").session(session).maxTimeMS(5000).lean();
  const published = new Set(rows.filter(supportedBundleOrigin).map((row) => String(row._id)));
  return ids.filter((id) => !published.has(id)).map((bundle_id) => ({
    path: "content.bundle_ids", code: "BUNDLE_NOT_PUBLISHED", bundle_id,
    message: "Publish this bundle before publishing the layout.",
  }));
}
