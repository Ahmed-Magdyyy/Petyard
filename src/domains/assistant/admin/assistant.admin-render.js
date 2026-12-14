import { reject } from "../shared/assistant.errors.js";
import { protectAssistantIdentity } from "../customer/assistant.policy.js";

export function renderBusinessResponse(plan, cards, config) {
  const language = plan.language === "arabizi" ? "ar" : plan.language;
  const outcome = plan.outcome === "reports" && cards.every(card => card.status !== "success") ? "execution_error" : plan.outcome;
  const text = outcome === "execution_error" ? plan.unavailableReply : plan.reply;
  if (!["en", "ar"].includes(language) || typeof text !== "string" || !text.trim() || text.length > config.maxOutputChars) {
    reject("invalid_admin_plan", 503);
  }
  if (["identity", "unsupported"].includes(outcome)) protectAssistantIdentity(text, config);
  return { text, language, outcome };
}
