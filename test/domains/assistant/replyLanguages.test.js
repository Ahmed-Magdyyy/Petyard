import test from "node:test";
import assert from "node:assert/strict";
import { instructions, customerOutputSchema as outputSchema, replyForOutcome, validateResult } from "../../../src/domains/assistant/customer/assistant.policy.js";
import { catalogIntentCases } from "./fixtures/catalogIntentCases.js";
import { buildCatalogIntentRequest } from "./fixtures/catalogIntentRequest.js";
import { testConfig, structuredReply } from "./fixtures/foundationPolicy.js";

test("English and Arabic are the only output languages while Arabizi inputs retain their meaning requirements", async () => {
  assert.deepEqual(outputSchema.properties.replyLanguage.enum, ["ar", "en"]);
  assert.match(instructions, /Reply in English to English input/);
  assert.match(instructions, /Egyptian Arabic written in Arabic script to Arabic or Arabizi input/);
  assert.match(instructions, /Understanding Arabizi remains required: preserve meaning, negation and pet references/);
  assert.match(instructions, /Keep verbatim evidence and quote fields in the user's original wording and script/);
  for (const fixture of catalogIntentCases) {
    assert.equal(fixture.replyLanguage, fixture.language === "en" ? "en" : "ar");
    const { request } = await buildCatalogIntentRequest(fixture);
    assert.ok(request.instructions.startsWith(instructions));
    assert.deepEqual(request.outputSchema.properties.replyLanguage.enum, ["ar", "en"]);
    assert.equal(request.messages.at(-1).content, fixture.input);
  }
});

test("keeps model-written scope replies in the user's language and rejects identity disclosure", () => {
  const run = { input: "A fictional question", subjectId: null }, config = testConfig();
  const result = (scope, replyLanguage, reply) => ({ structured: structuredReply({ scope, replyLanguage, reply }),
    finishReason: "completed", toolCalls: [] });
  for (const [scope, language, reply] of [
    ["identity", "en", "I can help with your pets here in Petyard."],
    ["urgent", "ar", "كلم أقرب طوارئ بيطرية دلوقتي."],
    ["off_topic", "ar", "معنديش مواعيد مباريات، بس أقدر أساعدك تختار لعبة لكلبك."],
    ["off_topic", "en", "I can't look up football scores, but I can help with pet care."],
  ]) assert.equal(validateResult(result(scope, language, reply), run, config, []).reply, reply);
  assert.throws(() => validateResult(result("identity", "en", "I'm G P T."), run, config, []), { code: "invalid_assistant_result" });
  assert.throws(() => validateResult(result("urgent", "en", "Wait until tomorrow."), run, config, []), { code: "urgent_guidance_missing" });
  assert.throws(() => validateResult(result("off_topic", "arabizi", "n/a"), run, config, []), { code: "invalid_structured_output" });
});

test("tool prose cannot publish a generated booking or order confirmation", () => {
  assert.throws(() => replyForOutcome({ outcomeReplies: { results: "Your appointment is confirmed." } }, "results"),
    { code: "invalid_assistant_result" });
  assert.equal(replyForOutcome({ outcomeReplies: { results: "Review the selected branch before confirming." } }, "results"),
    "Review the selected branch before confirming.");
});

test("an Arabic reply preserves the user's exact Arabizi evidence for memory", () => {
  const input = "3ayez afkar le3b baseeta ma3 Milo fel beit";
  const run = { input, subjectId: "pet:111111111111111111111111" };
  const result = { structured: structuredReply({ reply: "ممكن تلعب معاه بكرة مناسبة وتراقبه.", replyLanguage: "ar",
    memoryKey: "discussion_summary", memorySubjectId: run.subjectId, memoryValue: input, sourceQuote: input }),
  finishReason: "completed", toolCalls: [] };
  const valid = validateResult(result, run, testConfig(), [run.subjectId]);
  assert.equal(valid.reply, result.structured.reply);
  assert.equal(valid.memory.value, input);
  assert.equal(valid.memory.sourceQuote, input);
});

test("address preferences use conversational replies and the existing user memory without a pet profile", () => {
  const input = "كلمني بالمذكر";
  const reply = "تمام، هكلمك بالمذكر.";
  const structured = structuredReply({ scope: "petyard", primaryTopic: "account_app_help", replyLanguage: "ar", reply,
    memoryKey: "communication_preference", memorySubjectId: "user", memoryValue: input, sourceQuote: input });
  const validate = (text, data) => validateResult({ structured: data, finishReason: "completed", toolCalls: [] },
    { input: text, subjectId: null }, testConfig(), ["user"]);
  assert.equal(validate(input, structured).reply, reply);
  assert.deepEqual(validate(input, structured).memory, { key: "communication_preference", value: input, sourceQuote: input, subjectId: "user", kind: "preference" });
  assert.equal(validate("طيب عموما انا ولد", structured).memory, null);
});
