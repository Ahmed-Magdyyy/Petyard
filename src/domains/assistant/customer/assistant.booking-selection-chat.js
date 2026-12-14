import { createHash } from "node:crypto";
import { bookingReadsEnabled } from "../shared/assistant.config.js";
import { bookingContextInput } from "./assistant.booking-context.js";
import { storedBookingDto } from "./assistant.booking-cards.js";
import { advanceBookingSelection } from "./assistant.booking-selection.js";

const neutral = { action: "none", services: [], locationId: "", date: "", hour24: null, sourceQuote: "" };
export const selectionBinding = run => createHash("sha256").update(JSON.stringify({ owner: String(run.owner), chat: String(run.chat),
  contextVersion: run.contextVersion, subjectId: run.subjectId ?? null, profile: run.subjectFingerprint ?? null,
  configuration: run.config.signature, location: bookingContextInput(run.bookingContext ?? { location: null }).location })).digest("hex");

export async function loadBookingSelection(run, chat, config, session = null, now = new Date()) {
  if (!bookingReadsEnabled(config)) return null;
  const { AssistantMessage } = await import("../shared/assistant.models.js");
  const message = await AssistantMessage.findOne({ owner: run.owner, chat: run.chat, role: "assistant", subjectId: run.subjectId ?? null,
    sequence: { $gt: chat.contextAfterSequence, $lt: run.userSequence }, bookingSelectionJson: { $exists: true },
    expiresAt: { $gt: now }, createdAt: { $gt: new Date(now.getTime() - config.memoryDays * 86400000) } })
    .sort({ sequence: -1 }).maxTimeMS(5000).session(session).lean();
  if (!message || typeof message.bookingSelectionJson !== "string" || Buffer.byteLength(message.bookingSelectionJson) > 4096) return null;
  try {
    const state = JSON.parse(message.bookingSelectionJson), catalog = storedBookingDto(message.bookingJson);
    const result = advanceBookingSelection({ intent: neutral, catalog, binding: selectionBinding(run), previous: state });
    if (result.discardedPrevious) return null;
    return { messageId: String(message._id), state: result.state, catalog };
  } catch { return null; }
}

export function bookingSelectionContext(previous) {
  return previous ? { selection: previous.state.selection,
    services: previous.catalog.services.map(service => [service.type, service.options.map(option => [option.key, option.name])]),
    locations: previous.catalog.locations.map(location => [location.id, location.name]) } : null;
}

export function selectionCard(raw, catalog, subjectId) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 4096 || !catalog) return null;
  try {
    const state = JSON.parse(raw), result = advanceBookingSelection({ intent: neutral, catalog, binding: state.binding, previous: state });
    if (result.discardedPrevious) return null;
    const petId = typeof subjectId === "string" && /^pet:[a-f\d]{24}$/i.test(subjectId) ? subjectId.slice(4) : null;
    return { status: result.status, dataMode: "selection_snapshot", generatedAt: result.catalogGeneratedAt,
      selection: { ...result.state.selection, petId }, missing: result.missing, unavailable: result.unavailable,
      timezone: "Africa/Cairo", estimateOnly: true, slotReserved: false, requiresExplicitConfirmation: true,
      requiresRefreshBeforeConfirmation: true, requiresPetAndContactReview: true,
      action: result.previewSelection && catalog.action ? { type: "review_booking_selection", requiresFreshLocation: true,
        booking: { ...result.previewSelection, ...(petId ? { petId } : {}) } } : null };
  } catch { return null; }
}
