import { PLATFORM_TARGETING_PLATFORMS } from "./uiLayout.constants.js";
import { UiLayoutError } from "./uiLayout.error.js";
import { iso } from "./uiLayout.serialization.js";

export const liveSlotsEnabled = () => process.env.UI_BUILDER_LIVE_SLOTS_ENABLED === "true";

export function slotData(slot) {
  return { platform: slot.platform, layoutId: slot.layoutId, name: slot.name,
    publishedAt: iso(slot.publishedAt), slotRevision: slot.slotRevision };
}

export function projectSlots(currentSlots, platforms, layoutId) {
  const targeted = currentSlots.filter((slot) => platforms.includes(slot.platform));
  return {
    unchanged: targeted.filter((slot) => slot.layoutId === layoutId).map((slot) => slot.platform),
    wouldReplace: targeted.filter((slot) => slot.layoutId && slot.layoutId !== layoutId)
      .map(({ platform, layoutId, name, slotRevision }) => ({ platform, layoutId, name, slotRevision })),
  };
}

export function assertSlotRevisions(slots, platforms, expectedSlots, replaceVersionId) {
  const targeted = slots.filter((slot) => platforms.includes(slot.platform));
  if ((expectedSlots && targeted.some((slot) => expectedSlots[slot.platform] !== slot.slotRevision)) ||
    (replaceVersionId && !targeted.some((slot) => slot.versionId === replaceVersionId))) {
    throw new UiLayoutError("UI_LIVE_SLOT_CONFLICT", "One or more live slots changed. Refresh before publishing.", 409,
      { slots: targeted.map(slotData) });
  }
}

export function requireLiveSlots(isEnabled) {
  if (!isEnabled) throw new UiLayoutError("PLATFORM_RELEASE_UNAVAILABLE", "Live platform publishing is unavailable.", 503);
}

export function readSlotPlatforms(value) {
  if (!Array.isArray(value) || !value.length || value.length > PLATFORM_TARGETING_PLATFORMS.size ||
    new Set(value).size !== value.length || value.some((platform) => !PLATFORM_TARGETING_PLATFORMS.has(platform))) {
    throw new UiLayoutError("TARGET_LIST", "Choose one or more distinct supported platforms.", 400);
  }
  return [...value].sort();
}
