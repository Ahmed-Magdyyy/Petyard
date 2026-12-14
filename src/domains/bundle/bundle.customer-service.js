import * as repository from "./bundle.repository.js";
import { bundleId, bundleInputError, exactBundleFields } from "./bundle.draft-input.js";
import { normalizeFixedBundleComponents } from "./bundle.components.js";
import { buildBundleProductCard, unavailableBundleImage } from "./bundle.product-card.js";
import { isWarehouseOperational } from "../warehouse/warehouse.fulfillment.js";
import { supportedBundleOrigin } from "./bundle.model.js";
import { pickLocalizedField } from "../../shared/utils/i18n.js";

export const BUNDLE_BATCH_LIMIT = 20;
export function batchBundleIds(value) {
  if (typeof value !== "string" || value.length > BUNDLE_BATCH_LIMIT * 25 - 1) bundleInputError("Provide 1 to 20 bundle IDs");
  const ids = value.split(",");
  if (ids.length > BUNDLE_BATCH_LIMIT) bundleInputError("Provide 1 to 20 bundle IDs");
  return ids.map(bundleId);
}

function request(query, listing) {
  exactBundleFields(query, listing ? ["warehouseId", "language", "limit", "cursor"] : ["warehouseId", "language"]);
  const warehouseId = bundleId(query.warehouseId);
  if (!["en", "ar"].includes(query.language)) bundleInputError("language must be en or ar");
  if (!listing) return { warehouseId, language: query.language };
  if (query.limit !== undefined && (typeof query.limit !== "string" || !/^\d+$/.test(query.limit))) bundleInputError("Invalid limit");
  const limit = query.limit === undefined ? 20 : Number(query.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) bundleInputError("Limit must be between 1 and 50");
  return { warehouseId, language: query.language, limit, cursor: query.cursor === undefined ? null : bundleId(query.cursor) };
}

function eligibleDefinition(row, allowPaused = false) {
  if (!row || !supportedBundleOrigin(row) || (row.status !== "published" && !(allowPaused && row.status === "paused")) ||
    !/^[a-f\d]{24}$/i.test(String(row._id)) || !Number.isSafeInteger(row.revision) || row.revision < 1 || !Array.isArray(row.components)) return null;
  try {
    return { ...row, components: normalizeFixedBundleComponents(row.components.map(component => ({ productId: String(component?.productId),
      productType: component?.productType, variantId: component?.variantId == null ? null : String(component.variantId), quantity: component?.quantity }))) };
  } catch (error) {
    if (error.code === "BUNDLE_INVALID_COMPONENTS") return null;
    throw error;
  }
}

function card(bundle, warehouse, products, lang, allowOutOfStock = false) {
  try { return buildBundleProductCard({ bundle, warehouse, products, lang, allowOutOfStock }); }
  catch (error) {
    if (["BUNDLE_COMPONENT_CHANGED", "BUNDLE_COMPONENT_PRICE_INVALID", "BUNDLE_INVALID_PRICE"].includes(error.code)) return null;
    throw error;
  }
}

export function createBundleCatalogService(db = repository) {
  async function warehouseFor(id) {
    await db.requireBundleCatalogStore();
    const warehouse = await db.findBundleWarehouse(id);
    if (!warehouse || String(warehouse._id).toLowerCase() !== id || !isWarehouseOperational(warehouse)) {
      bundleInputError("Selected warehouse is unavailable; refresh your delivery area", "BUNDLE_WAREHOUSE_UNAVAILABLE", 409);
    }
    return warehouse;
  }
  async function productsFor(rows, warehouseId) {
    const ids = [...new Set(rows.flatMap(row => row.components.map(component => component.productId)))];
    return ids.length ? db.findBundleProducts(ids, warehouseId) : [];
  }
  return {
    async list(_actor, query) {
      const input = request(query, true), warehouse = await warehouseFor(input.warehouseId);
      const rows = await db.listPublishedBundles(input.cursor, input.limit + 1);
      const scanned = rows.slice(0, input.limit), eligible = scanned.map(row => eligibleDefinition(row)).filter(Boolean);
      const products = await productsFor(eligible, input.warehouseId);
      return { bundles: eligible.map(row => card(row, warehouse, products, input.language)).filter(Boolean),
        nextCursor: rows.length > input.limit ? bundleId(String(scanned[scanned.length - 1]._id)) : null };
    },
    async get(_actor, id, query) {
      const input = request(query, false), idValue = bundleId(id), warehouse = await warehouseFor(input.warehouseId);
      const row = eligibleDefinition(await db.findPublishedBundle(idValue));
      const result = row && String(row._id).toLowerCase() === idValue ? card(row, warehouse, await productsFor([row]), input.language, true) : null;
      if (!result) bundleInputError("Bundle is unavailable in the selected warehouse", "BUNDLE_NOT_FOUND", 404);
      return { bundle: result };
    },
    async batch(query, defaultLanguage = "en") {
      exactBundleFields(query, ["ids", "warehouse", "language"]);
      const ids = batchBundleIds(query.ids);
      const language = query.language ?? defaultLanguage;
      if (!["en", "ar"].includes(language)) bundleInputError("language must be en or ar");
      const warehouse = await warehouseFor(bundleId(query.warehouse));
      const rows = await db.findCustomerBundlesByIds([...new Set(ids)]);
      const visible = rows.filter(row => supportedBundleOrigin(row) && ["published", "paused"].includes(row.status));
      const eligible = visible.map(row => eligibleDefinition(row, true)).filter(Boolean);
      const products = await productsFor(eligible);
      const projections = new Map(eligible.map(row => [String(row._id).toLowerCase(), {
        card: card(row, warehouse, products, language, true), row,
      }]));
      const byId = new Map(visible.map(row => [String(row._id).toLowerCase(), row]));
      const unavailableName = language === "ar" ? "الباقة غير متاحة" : "Bundle unavailable";
      return ids.map(id => {
        const row = byId.get(id), projection = projections.get(id), result = projection?.card;
        if (result) return { ...result, available: true, description: pickLocalizedField(row, "desc", language) };
        const reason = !row ? "not_found" : row.status === "paused" ? "paused" : "not_in_warehouse";
        return { id, available: false, reason, name: (row && pickLocalizedField(row, "name", language)) || unavailableName,
          image: projection ? unavailableBundleImage(projection.row, products) : row?.image ?? null };
      });
    },
  };
}
export const bundleCatalogService = createBundleCatalogService();
