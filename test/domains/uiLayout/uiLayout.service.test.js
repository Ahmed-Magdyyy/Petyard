import test from "node:test";
import assert from "node:assert/strict";
import { createUiLayoutService } from "../../../src/domains/uiLayout/uiLayout.service.js";
import { createUiLayoutJobProcessor } from "../../../src/domains/uiLayout/uiLayout.jobs.js";
import { UI_LAYOUT_JOB_PUBLISH } from "../../../src/domains/uiLayout/uiLayout.queue.js";
import { UiLayoutError } from "../../../src/domains/uiLayout/uiLayout.error.js";
import { decodePageCursor } from "../../../src/domains/uiLayout/uiLayout.pagination.js";
import { readFileSync } from "node:fs";

const ACTOR = "507f1f77bcf86cd799439011";
const SECTION = "b8e793a5-dcde-49a5-b207-e79cc24b6a88";
const KEY = "ca4581f9-75da-4805-a6e3-c27ff321740b";
let sequence = 0;
let objectSequence = 0;
function uuid() {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function makeQuery(read) {
  let sorter = null;
  let limiter = null;
  const query = {
    session() { return query; },
    select() { return query; },
    sort(value) { sorter = value; return query; },
    limit(value) { limiter = value; return query; },
    then(resolve, reject) {
      let result = read();
      if (Array.isArray(result) && sorter) {
        result = [...result].sort((a, b) => {
          for (const [field, direction] of Object.entries(sorter)) {
            const left = a[field] instanceof Date ? a[field].getTime() : a[field];
            const right = b[field] instanceof Date ? b[field].getTime() : b[field];
            if (left !== right) return direction * (left > right ? 1 : -1);
          }
          return 0;
        });
      }
      if (Array.isArray(result) && limiter !== null) result = result.slice(0, limiter);
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
}

function matches(row, filter) {
  return Object.entries(filter).every(([field, wanted]) => {
    if (field === "$or") return wanted.some((alternative) => matches(row, alternative));
    const actual = field.split(".").reduce((value, key) => value?.[key], row);
    if (wanted instanceof Date) return actual?.getTime() === wanted.getTime();
    if (wanted && typeof wanted === "object" && !Array.isArray(wanted)) {
      if ("$lt" in wanted) return actual instanceof Date
        ? actual.getTime() < wanted.$lt.getTime() : actual < wanted.$lt;
      if ("$lte" in wanted) return actual instanceof Date
        ? actual.getTime() <= wanted.$lte.getTime() : actual <= wanted.$lte;
      if ("$in" in wanted) return wanted.$in.includes(actual);
    }
    return actual === wanted;
  });
}

function document(value) {
  const row = { ...value, createdAt: value.createdAt ?? new Date("2026-09-24T00:00:00Z"),
    updatedAt: value.updatedAt ?? new Date("2026-09-24T00:00:00Z") };
  row.toObject = () => ({ ...row });
  return row;
}

class MemoryModel {
  rows = [];
  findOne(filter) { return makeQuery(() => this.rows.find((row) => matches(row, filter)) ?? null); }
  find(filter) { return makeQuery(() => this.rows.filter((row) => matches(row, filter))); }
  async create(value) {
    if (Array.isArray(value)) return value.map((item) => this.add(item));
    return this.add(value);
  }
  add(value) {
    objectSequence += 1;
    const row = document({ _id: objectSequence.toString(16).padStart(24, "0"), ...value });
    this.rows.push(row);
    return row;
  }
  async findOneAndUpdate(filter, update, options = {}) {
    let row = this.rows.find((candidate) => matches(candidate, filter));
    if (!row && options.upsert) row = this.add({ ...filter, ...update.$setOnInsert });
    if (!row) return null;
    const before = document(row);
    Object.assign(row, update.$set ?? {});
    for (const [field, amount] of Object.entries(update.$inc ?? {})) row[field] += amount;
    row.updatedAt = new Date("2026-09-24T00:00:01Z");
    return options.new === false ? before : row;
  }
  async updateOne(filter, update, options = {}) {
    let row = this.rows.find((candidate) => matches(candidate, filter));
    if (!row && options.upsert) row = this.add(filter);
    if (!row) return { matchedCount: 0 };
    Object.assign(row, update.$set ?? {});
    for (const [field, amount] of Object.entries(update.$inc ?? {})) row[field] += amount;
    return { matchedCount: 1 };
  }
}

function content() {
  return {
    sections: [{ id: SECTION, section_type: "banners", name: "Banners", position: 0, data: {} }],
    navigation: { items: [
      { key: "home", label_key: "home", icon_key: "home", destination: "home", order: 0, enabled: true },
    ] },
    floating_action_button: { enabled: false },
  };
}

function fixture({ getOrSet, getMinimumAppVersion, getExtensionsMinimumVersion, getRenderers, getNativeMinimumVersion,
  inspectReferences = async () => [], inspectBundleReferences, isLiveSlotsEnabled } = {}) {
  sequence = 0;
  objectSequence = 0;
  const models = {
    layoutModel: new MemoryModel(), draftModel: new MemoryModel(),
    versionModel: new MemoryModel(), activeModel: new MemoryModel(),
    previewModel: new MemoryModel(), auditModel: new MemoryModel(),
    operationModel: new MemoryModel(),
  };
  let clock = new Date("2026-09-24T00:00:00Z");
  const service = createUiLayoutService({
    ...models, inspectReferences, inspectBundleReferences, isLiveSlotsEnabled, getMinimumAppVersion, getExtensionsMinimumVersion, getRenderers,
    getNativeMinimumVersion, uuid, now: () => clock,
    getOrSet: getOrSet ?? (async (_key, _ttl, fetchFresh) => fetchFresh()),
    startSession: async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} }),
  });
  return { service, models, setTime: (value) => { clock = new Date(value); } };
}

const idOnlyContent = () => JSON.parse(readFileSync(new URL("../../fixtures/uiLayout.idOnly.json", import.meta.url), "utf8")).content;

async function platformDraft(service, name, targeting = {}, authored = content()) {
  const draft = await service.createDraft({ name, source: { type: "blank" },
    targetingPolicy: "platform_v1", actorId: ACTOR });
  return service.saveDraft({ id: draft.id, revision: draft.revision, actorId: ACTOR,
    body: { name, targeting: { ...draft.targeting, ...targeting }, content: authored } });
}

function releaseInput(draft, extra = {}) {
  return { id: draft.id, revision: draft.revision, changeNote: draft.name, idempotencyKey: uuid(), actorId: ACTOR, ...extra };
}

const publicTarget = (platform, appVersion) => ({ targetingPolicy: "platform_v1", platform, appVersion });

test("slots replace only selected platforms and bundle delivery survives a pause", async () => {
  let published = false;
  const bundleId = "a".repeat(24);
  const { service, models } = fixture({
    isLiveSlotsEnabled: () => true, getNativeMinimumVersion: () => "5.2.0",
    getRenderers: () => ({ web: { bundles_v1: true }, android: { bundles_v1: true } }),
    inspectBundleReferences: async (layout) => layout.bundle_ids?.length && !published
      ? [{ code: "BUNDLE_NOT_PUBLISHED", bundle_id: bundleId }] : [],
  });
  const baselineDraft = await service.createDraft({ name: "Legacy", source: { type: "blank" }, actorId: ACTOR });
  const saved = await service.saveDraft({ id: baselineDraft.id, revision: 1,
    body: { name: "Legacy", targeting: baselineDraft.targeting, content: content() }, actorId: ACTOR });
  const baseline = await service.publish(releaseInput(saved));
  const initial = (await service.getLiveSlots()).slots;
  assert.ok(initial.every((slot) => slot.layoutId === saved.id && slot.slotRevision === baseline.version_number));
  const expectedSlots = Object.fromEntries(initial.map((slot) => [slot.platform, slot.slotRevision]));
  const bundleContent = content();
  bundleContent.sections.push({ id: uuid(), section_type: "bundles",
    data: { title: { en: "Picks" }, design: "featured", bundle_ids: [bundleId] } });
  const platforms = ["android", "web"];
  const rich = await platformDraft(service, "Bundles", { platforms }, bundleContent);
  const confirm = Object.fromEntries(platforms.map((p) => [p, expectedSlots[p]]));
  assert.equal((await service.validateDraft({ id: rich.id })).errors[0].code, "BUNDLE_NOT_PUBLISHED");
  await assert.rejects(service.publish(releaseInput(rich, { platforms, expectedSlots: confirm })),
    { code: "UI_LAYOUT_VALIDATION_FAILED" });
  published = true;
  const promoted = await service.publish(releaseInput(rich, { platforms, expectedSlots: confirm }));
  assert.equal(promoted.replaced.length, 2);
  assert.equal(promoted.slots.find((s) => s.platform === "ios").layoutId, saved.id);
  const canRead = (platform, version) => ({ ...publicTarget(platform, version), features: ["bundles_v1"] });
  assert.equal((await service.getPublic(canRead("web"))).version_id, promoted.version_id);
  assert.equal((await service.getPublic(canRead("android", "5.1.8"))).version_id, baseline.version_id);
  assert.equal((await service.getPublic(publicTarget("web"))).version_id, baseline.version_id);
  published = false;
  assert.deepEqual((await service.getPublic(canRead("android", "5.2.0"))).bundle_ids, [bundleId]);

  const replacement = await platformDraft(service, "Replacement", { platforms });
  const beforeConflict = models.versionModel.rows.length;
  await assert.rejects(service.publish(releaseInput(replacement, { platforms, expectedSlots: confirm })), { code: "UI_LIVE_SLOT_CONFLICT" });
  assert.equal(models.versionModel.rows.length, beforeConflict);
  const first = await service.publish(releaseInput(replacement, { platforms: ["android"],
    expectedSlots: { android: promoted.slots.find((s) => s.platform === "android").slotRevision } }));
  assert.equal((await service.getDraft(rich.id)).status, "published");
  const other = await platformDraft(service, "Web replacement", { platforms: ["web"] });
  await service.publish(releaseInput(other, { platforms: ["web"],
    expectedSlots: { web: first.slots.find((s) => s.platform === "web").slotRevision } }));
  assert.equal((await service.getDraft(rich.id)).status, "draft");
});

test("scheduled slot releases are rechecked and rollback fills the recorded platforms", async () => {
  const { service, models, setTime } = fixture({ isLiveSlotsEnabled: () => true });
  const web = await platformDraft(service, "Web baseline", { platforms: ["web"] });
  const initial = await service.publish(releaseInput(web, { platforms: ["web"], expectedSlots: { web: 0 } }));
  const slotRevision = initial.slots.find((slot) => slot.platform === "web").slotRevision;
  const scheduled = await platformDraft(service, "Scheduled", { platforms: ["web"] });
  await service.schedule(releaseInput(scheduled, {
    scheduledFor: "2026-09-24T00:10:00Z", platforms: ["web"], expectedSlots: { web: slotRevision },
  }));
  const replacement = await platformDraft(service, "New web", { platforms: ["web"] });
  const live = await service.publish(releaseInput(replacement, { platforms: ["web"], expectedSlots: { web: slotRevision } }));
  setTime("2026-09-24T00:11:00Z");
  const [due] = await service.dueSchedules();
  await assert.rejects(service.publishScheduledDraft(due), { code: "UI_LIVE_SLOT_CONFLICT" });
  assert.equal(models.versionModel.rows.length, 2);
  assert.equal((await service.getPublic(publicTarget("web"))).version_id, live.version_id);
  const rollback = await service.rollback({ versionId: initial.version_id, changeNote: "Restore web",
    idempotencyKey: uuid(), actorId: ACTOR, platforms: ["web"],
    expectedSlots: { web: live.slots.find((slot) => slot.platform === "web").slotRevision } });
  assert.equal(rollback.slots.find((slot) => slot.platform === "web").layoutId, web.id);
  assert.equal(rollback.slots.find((slot) => slot.platform === "ios").layoutId, null);
  assert.equal((await service.getPublic(publicTarget("web"))).version_id, rollback.version_id);
});

test("platform policies preserve old delivery and rank one, two, three, then all platforms before priority", async () => {
  const cache = new Map();
  const { service } = fixture({ getOrSet: async (key, _ttl, fresh) => {
    if (!cache.has(key)) cache.set(key, await fresh());
    return cache.get(key);
  } });
  const legacy = await service.createDraft({ name: "Legacy", source: { type: "blank" }, actorId: ACTOR });
  const old = await service.saveDraft({ id: legacy.id, revision: 1, actorId: ACTOR,
    body: { name: legacy.name, targeting: legacy.targeting, content: content() } });
  const legacyVersion = await service.publish(releaseInput(old));
  const all = await platformDraft(service, "All", { priority: 1 });
  assert.deepEqual(all.targeting.platforms, ["android", "ios", "mobile_web", "web"]);
  const allVersion = await service.publish(releaseInput(all));
  assert.equal((await service.getPublic(publicTarget("android"))).version_id, allVersion.version_id);
  const three = await service.publish(releaseInput(await platformDraft(service, "Three",
    { platforms: ["mobile_web", "ios", "android"], priority: 1 })));
  assert.equal((await service.getPublic(publicTarget("android"))).version_id, three.version_id);
  const two = await service.publish(releaseInput(await platformDraft(service, "Two",
    { platforms: ["ios", "android"], priority: 1 })));
  assert.equal((await service.getPublic(publicTarget("android"))).version_id, two.version_id);
  const android = await service.publish(releaseInput(await platformDraft(service, "Android", { platforms: ["android"] })));
  const ios = await service.publish(releaseInput(await platformDraft(service, "iOS", { platforms: ["ios"] })));
  const mobile = await service.publish(releaseInput(await platformDraft(service, "Mobile web", { platforms: ["mobile_web"] })));
  const desktop = await service.publish(releaseInput(await platformDraft(service, "Desktop", { platforms: ["web"] })));
  const republished = await service.publish(releaseInput(await platformDraft(service, "Republished", { priority: 1 }),
    { replaceVersionId: allVersion.version_id }));
  for (const [platform, expected] of [["android", android], ["ios", ios], ["mobile_web", mobile], ["web", desktop],
    [null, republished]]) {
    assert.equal((await service.getPublic(publicTarget(platform))).version_id, expected.version_id);
  }
  assert.equal((await service.getPublic({ platform: "android" })).version_id, legacyVersion.version_id);
  const restricted = await service.publish(releaseInput(await platformDraft(service, "Signed-in campaign",
    { platforms: ["ios", "android"], audience: "logged_in", priority: 0 })));
  assert.ok(restricted.version_id);
  assert.equal((await service.getPublic(publicTarget("ios"))).version_id, ios.version_id);
  const tie = await platformDraft(service, "Overlapping pair", { platforms: ["ios", "web"], priority: 1 });
  const finding = (await service.validateDraft({ id: tie.id })).errors[0];
  assert.equal(finding.code, "TARGETING_OVERLAP");
  assert.deepEqual(finding.conflicts.map(({ version_id }) => version_id), [two.version_id]);
  assert.equal(finding.conflicts[0].name, "Two");
  const history = await service.history();
  assert.equal(history.items.find((entry) => entry.version_id === three.version_id).status, "published");
  assert.equal(history.items.find((entry) => entry.version_id === allVersion.version_id).status, "superseded");
});

test("platform compatibility blocks all unsupported platforms and falls back with a warm cache", async () => {
  const cache = new Map();
  const { service } = fixture({ getRenderers: () => ({ android: {
    id_only_v1: "5.1.9", banner_carousel: "5.2.0", subcategory_actions: "5.2.1",
  } }), getOrSet: async (key, _ttl, fresh) => {
    if (!cache.has(key)) cache.set(key, await fresh());
    return cache.get(key);
  } });
  const fallback = await service.publish(releaseInput(await platformDraft(service, "Standard")));
  const authored = idOnlyContent();
  const props = authored.sections[1].data.root.children[0].props;
  delete props.image_url;
  props.image_urls = ["https://media.petyardstores.com/ui-builder/one.webp", "https://media.petyardstores.com/ui-builder/two.webp"];
  authored.sections[0].data.action = { type: "subcategory", value: "68cf1234567890abcdef1239" };
  authored.sections[0].data.show_see_all = true;
  const mixed = await platformDraft(service, "Mixed", { platforms: ["android", "ios"] }, authored);
  const validation = await service.validateDraft({ id: mixed.id });
  assert.equal(validation.valid, false);
  assert.deepEqual(validation.errors.map(({ code, platform, feature }) => [code, platform, feature]),
    ["id_only_v1", "banner_carousel", "subcategory_actions"].map((feature) => ["PLATFORM_FEATURE_UNSUPPORTED", "ios", feature]));
  await assert.rejects(service.publish(releaseInput(mixed)), (error) => error.statusCode === 422);
  const override = await platformDraft(service, "Android rich", { platforms: ["android"] }, authored);
  const preview = await service.createPreview({ id: override.id, revision: override.revision,
    actorId: ACTOR, context: { platform: "mobile_web" } });
  assert.deepEqual((await service.getPreview(preview.token)).data.sections, authored.sections);
  const published = await service.publish(releaseInput(override));
  assert.equal((await service.getPublic(publicTarget("android", "5.2.1"))).version_id, published.version_id);
  for (const [platform, version] of [["android", "5.2.0"], ["android", null], ["mobile_web", "5.2.1"], [null, "5.2.1"]]) {
    assert.equal((await service.getPublic(publicTarget(platform, version))).version_id, fallback.version_id);
  }
  assert.equal((await service.getPublic(publicTarget("android", "5.2.1"))).version_id, published.version_id);
  await assert.rejects(service.getPublic({ platform: "android" }), (error) => error.code === "UI_LAYOUT_NOT_PUBLISHED");
});

test("platform approval permits publication independently and gates only native delivery by version", async () => {
  let nativeMinimum = null;
  const platforms = ["web", "mobile_web", "ios", "android"];
  const renderers = Object.fromEntries(platforms.map((platform) => [platform, { id_only_v1: true }]));
  const cache = new Map();
  const { service } = fixture({
    getMinimumAppVersion: () => null,
    getRenderers: () => renderers,
    getNativeMinimumVersion: () => nativeMinimum,
    getOrSet: async (key, _ttl, fresh) => {
      if (!cache.has(key)) cache.set(key, await fresh());
      return cache.get(key);
    },
  });
  const fallback = await service.publish(releaseInput(await platformDraft(service, "Standard")));
  const approved = await platformDraft(service, "All platforms", { priority: 1 }, idOnlyContent());
  const validation = await service.validateDraft({ id: approved.id });
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.warnings, []);
  const featured = await service.publish(releaseInput(approved));
  for (const platform of ["web", "mobile_web"]) {
    assert.equal((await service.getPublic(publicTarget(platform))).version_id, featured.version_id);
  }
  assert.equal((await service.getPublic(publicTarget("android", "5.2.0"))).version_id, fallback.version_id);
  nativeMinimum = "5.2.0";
  for (const platform of ["android", "ios"]) {
    assert.equal((await service.getPublic(publicTarget(platform, "5.1.8"))).version_id, fallback.version_id);
    assert.equal((await service.getPublic(publicTarget(platform))).version_id, fallback.version_id);
    assert.equal((await service.getPublic(publicTarget(platform, "5.2.0"))).version_id, featured.version_id);
  }
});

test("exact-scope replacement, scheduled conflicts, rollback, and legacy conversion preserve recorded scopes", async () => {
  const { service, models, setTime } = fixture();
  const legacy = await service.createDraft({ name: "Legacy web", source: { type: "blank" }, actorId: ACTOR });
  const legacyBody = { name: legacy.name, targeting: { ...legacy.targeting, platforms: ["web"],
    min_app_version: "2.0.0", max_app_version: "3.0.0" }, content: content() };
  const legacySave = await service.saveDraft({ id: legacy.id, revision: 1, body: legacyBody, mutationId: KEY, actorId: ACTOR });
  const converted = await service.saveDraft({ id: legacy.id, revision: 2, actorId: ACTOR,
    body: { ...legacyBody, targeting: { ...legacySave.targeting, platforms: ["web", "mobile_web"],
      policy: "platform_v1", min_app_version: null, max_app_version: null } } });
  assert.deepEqual(converted.targeting.platforms, ["mobile_web", "web"]);
  assert.equal(converted.targeting.min_app_version, undefined);
  assert.equal(converted.has_inherited_version_limits, true);
  assert.equal(models.draftModel.rows[0].targeting.min_app_version, "2.0.0");
  assert.equal(models.draftModel.rows[0].targeting.max_app_version, "3.0.0");
  assert.equal(models.activeModel.rows.length, 0);
  assert.deepEqual(await service.saveDraft({ id: legacy.id, revision: 1, body: legacyBody, mutationId: KEY, actorId: ACTOR }), legacySave);

  const fallback = await service.publish(releaseInput(await platformDraft(service, "Standard")));
  const first = await service.publish(releaseInput(await platformDraft(service, "Android", { platforms: ["android"] })));
  const clone = await service.createDraft({ name: "Android scheduled",
    source: { type: "published", version_id: first.version_id }, actorId: ACTOR });
  assert.deepEqual(clone.targeting.platforms, ["android"]);
  const validated = await service.validateDraft({ id: clone.id });
  assert.equal(validated.warnings[0].current.version_id, first.version_id);
  await assert.rejects(service.publish(releaseInput(clone)),
    (error) => error.statusCode === 409 && error.details.current.version_id === first.version_id);
  await service.schedule(releaseInput(clone, { replaceVersionId: first.version_id, scheduledFor: "2026-09-24T00:03:00Z" }));
  const replacement = await platformDraft(service, "New Android", { platforms: ["android"] });
  const publishInput = releaseInput(replacement, { replaceVersionId: first.version_id });
  const second = await service.publish(publishInput);
  assert.equal(second.superseded_version_id, first.version_id);
  assert.deepEqual(await service.publish(publishInput), second);
  setTime("2026-09-24T00:03:01Z");
  const [due] = await service.dueSchedules();
  await assert.rejects(service.publishScheduledDraft(due),
    (error) => error.code === "UI_TARGET_REPLACEMENT_CONFLICT" && error.details.current.version_id === second.version_id);
  const worker = createUiLayoutJobProcessor({ service, draftModel: models.draftModel, auditModel: models.auditModel,
    now: () => new Date("2026-09-24T00:03:01Z"), notify: async () => {} });
  await assert.rejects(worker.process({ name: UI_LAYOUT_JOB_PUBLISH, data: { draftId: clone.id, revision: clone.revision } }),
    /UI_TARGET_REPLACEMENT_CONFLICT/);
  const failed = await service.getDraft(clone.id);
  assert.equal(failed.schedule_failure, "UI_TARGET_REPLACEMENT_CONFLICT");
  assert.equal(failed.schedule_failure_details.current.version_id, second.version_id);
  assert.deepEqual(failed.schedule_failure_details.current.platforms, ["android"]);
  assert.deepEqual(models.auditModel.rows.find((row) => row.action === "schedule_failed").details.findings,
    failed.schedule_failure_details);
  assert.equal((await service.getPublic(publicTarget("android"))).version_id, second.version_id);
  await service.cancelSchedule({ id: clone.id, actorId: ACTOR });
  const reopened = await service.getDraft(clone.id);
  assert.equal(reopened.revision, clone.revision + 1);
  assert.equal(reopened.schedule_failure, null);
  assert.equal(reopened.schedule_failure_details, undefined);
  const restored = await service.rollback({ versionId: first.version_id, changeNote: "Restore Android",
    idempotencyKey: uuid(), actorId: ACTOR });
  assert.equal(restored.superseded_version_id, second.version_id);
  assert.equal((await service.getPublic(publicTarget("android"))).version_id, restored.version_id);
  assert.equal((await service.getPublic(publicTarget("ios"))).version_id, fallback.version_id);
});

test("pending schedules flag equal-rank overlapping scopes and keep narrower and disjoint scopes independent", async () => {
  const { service, models } = fixture();
  await service.publish(releaseInput(await platformDraft(service, "Default")));
  const native = await platformDraft(service, "Native guest", { platforms: ["android", "ios"], audience: "guest" });
  const nativeInput = releaseInput(native, { scheduledFor: "2026-09-24T00:07:00Z" });
  const nativeReceipt = await service.schedule(nativeInput);
  assert.deepEqual(await service.schedule(nativeInput), nativeReceipt);
  assert.equal(models.layoutModel.rows[0].scheduleRevision, 1);
  assert.equal((await service.validateDraft({ id: native.id })).warnings.length, 0);
  const appsAndWeb = await platformDraft(service, "Android and Web", { platforms: ["android", "web"] });
  const overlapInput = releaseInput(appsAndWeb, { scheduledFor: "2026-09-24T00:04:00Z" });
  const validation = await service.validateDraft({ id: appsAndWeb.id });
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.warnings[0].conflicts, [{
    draft_id: native.id, name: "Native guest", revision: native.revision, scheduled_for: nativeInput.scheduledFor,
    replace_version_id: null, policy: "platform_v1", platforms: ["android", "ios"], locales: [], country_codes: [],
    location_ids: [], audience: "guest", priority: 0, has_inherited_version_limits: false,
  }]);
  await assert.rejects(service.schedule(overlapInput), (error) => error.statusCode === 409 &&
    error.code === "UI_SCHEDULE_TARGET_CONFLICT" && error.details.scheduled_for === overlapInput.scheduledFor &&
    error.details.conflicts[0].draft_id === native.id);
  assert.equal((await service.getDraft(appsAndWeb.id)).status, "draft");

  for (const targeting of [
    { platforms: ["android"] },
    { platforms: ["android", "ios"], audience: "logged_in" },
    { platforms: ["android", "ios"], priority: 1 },
    { platforms: ["web", "mobile_web"] },
  ]) {
    const draft = await platformDraft(service, "Independent schedule", targeting);
    assert.equal((await service.validateDraft({ id: draft.id })).warnings.length, 0);
    const result = await service.schedule(releaseInput(draft, { scheduledFor: "2026-09-24T00:06:00Z" }));
    assert.equal(result.status, "scheduled");
  }
  const exact = await platformDraft(service, "Same scope", { platforms: ["android", "ios"], audience: "guest" });
  await assert.rejects(service.schedule(releaseInput(exact, { scheduledFor: nativeInput.scheduledFor })),
    (error) => error.code === "UI_SCHEDULE_TARGET_CONFLICT");
  await service.cancelSchedule({ id: native.id, actorId: ACTOR });
  const result = await service.schedule(releaseInput(exact, { scheduledFor: nativeInput.scheduledFor }));
  assert.equal(result.status, "scheduled");
});

test("carousel/subcategory snapshots survive the lifecycle, with separate renderer gates and cache identity", async () => {
  let extensionMinimum = null;
  const keys = [];
  const { service, models, setTime } = fixture({ getMinimumAppVersion: () => "2.0.0",
    getExtensionsMinimumVersion: () => extensionMinimum,
    getOrSet: async (key, _ttl, fresh) => { keys.push(key); return fresh(); } });
  const global = await service.createDraft({ name: "Fallback", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: global.id, revision: 1, body: { name: "Fallback", targeting: global.targeting, content: content() }, actorId: ACTOR });
  const fallback = await service.publish({ id: global.id, revision: 2, changeNote: "Fallback", idempotencyKey: uuid(), actorId: ACTOR });
  const draft = await service.createDraft({ name: "Carousel", source: { type: "blank" }, actorId: ACTOR });
  const authored = idOnlyContent();
  const props = authored.sections[1].data.root.children[0].props;
  delete props.image_url;
  props.image_urls = ["https://media.petyardstores.com/ui-builder/one.webp", "https://media.petyardstores.com/ui-builder/two.webp"];
  authored.sections[0].data.action = { type: "subcategory", value: "68cf1234567890abcdef1239" };
  authored.sections[0].data.show_see_all = true;
  const body = { name: "Carousel", targeting: { ...draft.targeting, min_app_version: "3.0.0", priority: 100 }, content: authored };
  const saved = await service.saveDraft({ id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR });
  assert.deepEqual(saved.content, authored);
  assert.deepEqual(await service.saveDraft({ id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR }), saved);
  const preview = await service.createPreview({ id: draft.id, revision: 2, actorId: ACTOR });
  assert.deepEqual((await service.getPreview(preview.token)).data.sections, authored.sections);
  assert.equal((await service.validateDraft({ id: draft.id, actorId: ACTOR })).valid, false);
  for (const operation of [
    () => service.publish({ id: draft.id, revision: 2, changeNote: "Blocked", idempotencyKey: uuid(), actorId: ACTOR }),
    () => service.schedule({ id: draft.id, revision: 2, changeNote: "Blocked", scheduledFor: "2026-09-24T00:03:00Z", idempotencyKey: uuid(), actorId: ACTOR }),
  ]) await assert.rejects(operation(), (error) => error.code === "UI_LAYOUT_VALIDATION_FAILED" &&
    error.details.some((finding) => finding.code === "CLIENT_VERSION_UNSUPPORTED"));
  assert.equal(models.versionModel.rows.length, 1);
  extensionMinimum = "3.0.0";
  const published = await service.publish({ id: draft.id, revision: 2, changeNote: "Approved fixture", idempotencyKey: uuid(), actorId: ACTOR });
  assert.deepEqual((await service.getVersion(published.version_id)).content, authored);
  assert.equal((await service.history({})).items[0].version_id, published.version_id);
  assert.equal((await service.getPublic({ appVersion: "2.0.0" })).version_id, fallback.version_id);
  const publicSnapshot = await service.getPublic({ appVersion: "3.0.0" });
  assert.deepEqual(publicSnapshot.sections, authored.sections);
  assert.equal(publicSnapshot.checksum, published.checksum);
  const oldKey = keys.at(-1);
  const clone = await service.createDraft({ name: "Next", source: { type: "published", version_id: published.version_id }, actorId: ACTOR });
  assert.deepEqual(clone.content, authored);
  await service.schedule({ id: clone.id, revision: 1, changeNote: "Schedule", scheduledFor: "2026-09-24T00:03:00Z", idempotencyKey: uuid(), actorId: ACTOR });
  setTime("2026-09-24T00:03:01Z");
  const [due] = await service.dueSchedules(); await service.publishScheduledDraft(due);
  const rollback = await service.rollback({ versionId: published.version_id, changeNote: "Restore", idempotencyKey: uuid(), actorId: ACTOR });
  assert.deepEqual((await service.getVersion(rollback.version_id)).content, authored);
  extensionMinimum = null;
  assert.equal((await service.getPublic({ appVersion: "3.0.0" })).version_id, fallback.version_id);
  assert.notEqual(keys.at(-1), oldKey);
  const count = models.versionModel.rows.length;
  await assert.rejects(service.rollback({ versionId: published.version_id, changeNote: "Now blocked", idempotencyKey: uuid(), actorId: ACTOR }),
    (error) => error.code === "UI_LAYOUT_VALIDATION_FAILED");
  assert.equal(models.versionModel.rows.length, count);
});

test("carousel slide changes affect preview checksums without mutating the previous preview", async () => {
  const { service } = fixture({ getMinimumAppVersion: () => null, getExtensionsMinimumVersion: () => null });
  const draft = await service.createDraft({ name: "Slides", source: { type: "blank" }, actorId: ACTOR });
  const authored = idOnlyContent();
  const props = authored.sections[1].data.root.children[0].props;
  delete props.image_url; props.image_urls = ["https://media.petyardstores.com/one.webp", "https://media.petyardstores.com/two.webp"];
  const body = { name: "Slides", targeting: draft.targeting, content: authored };
  await service.saveDraft({ id: draft.id, revision: 1, body, actorId: ACTOR });
  const first = await service.createPreview({ id: draft.id, revision: 2, actorId: ACTOR });
  const firstData = (await service.getPreview(first.token)).data;
  props.image_urls.reverse();
  await service.saveDraft({ id: draft.id, revision: 2, body, actorId: ACTOR });
  const second = await service.createPreview({ id: draft.id, revision: 3, actorId: ACTOR });
  assert.notEqual((await service.getPreview(second.token)).data.checksum, firstData.checksum);
  assert.deepEqual((await service.getPreview(first.token)).data, firstData);
});

test("prepared ID-only drafts and immutable previews work while new-format publication remains disabled", async () => {
  const { service, models } = fixture({ getMinimumAppVersion: () => null });
  const draft = await service.createDraft({ name: "Prepared", source: { type: "blank" }, actorId: ACTOR });
  const body = { name: "Prepared", targeting: draft.targeting, content: idOnlyContent() };
  const saved = await service.saveDraft({ id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR });
  assert.deepEqual(saved.content, body.content);
  assert.deepEqual(await service.saveDraft({ id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR }), saved);
  const validation = await service.validateDraft({ id: draft.id, actorId: ACTOR });
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((error) => error.code === "CLIENT_VERSION_UNSUPPORTED"));
  const preview = await service.createPreview({ id: draft.id, revision: 2, actorId: ACTOR });
  const response = await service.getPreview(preview.token);
  assert.equal(response.data.product_reference_format, "id_only_v1");
  assert.deepEqual(response.data.product_ids, body.content.product_ids);
  assert.deepEqual(response.data.sections, body.content.sections);
  const changed = structuredClone(body); changed.content.sections[0].data.title.en = "Edited";
  await service.saveDraft({ id: draft.id, revision: 2, body: changed, mutationId: uuid(), actorId: ACTOR });
  assert.deepEqual((await service.getPreview(preview.token)).data, response.data);
  for (const operation of [
    () => service.publish({ id: draft.id, revision: 3, changeNote: "Blocked", idempotencyKey: uuid(), actorId: ACTOR }),
    () => service.schedule({ id: draft.id, revision: 3, changeNote: "Blocked", scheduledFor: "2026-09-24T00:03:00Z", idempotencyKey: uuid(), actorId: ACTOR }),
  ]) await assert.rejects(operation(), (error) => error.code === "UI_LAYOUT_VALIDATION_FAILED" &&
    error.details.some((detail) => detail.code === "CLIENT_VERSION_UNSUPPORTED"));
  assert.equal(models.versionModel.rows.length, 0);
  assert.equal(models.activeModel.rows.length, 0);
  assert.equal((await service.getDraft(draft.id)).status, "draft");
});

test("new-profile publish, history, clone, scheduling and rollback preserve content and protect old clients", async () => {
  let minimum = "2.0.0";
  const { service, setTime } = fixture({ getMinimumAppVersion: () => minimum });
  const first = await service.createDraft({ name: "Legacy fallback", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: first.id, revision: 1,
    body: { name: "Fallback", targeting: first.targeting, content: content() }, actorId: ACTOR });
  const fallback = await service.publish({ id: first.id, revision: 2, changeNote: "Fallback", idempotencyKey: uuid(), actorId: ACTOR });
  const next = await service.createDraft({ name: "New format", source: { type: "published", version_id: fallback.version_id }, actorId: ACTOR });
  const authored = idOnlyContent();
  const saved = await service.saveDraft({ id: next.id, revision: 1, actorId: ACTOR,
    body: { name: "New format", content: authored, targeting: { ...next.targeting, min_app_version: "2.0.0", priority: 100 } } });
  assert.equal((await service.validateDraft({ id: next.id, actorId: ACTOR })).valid, true);
  const published = await service.publish({ id: next.id, revision: 2, changeNote: "Blocks", idempotencyKey: uuid(), actorId: ACTOR });
  assert.deepEqual((await service.getVersion(published.version_id)).content, authored);
  for (const request of [{}, { appVersion: "1.9.0" }]) {
    const old = await service.getPublic(request); assert.equal(old.version_id, fallback.version_id);
    assert.equal(old.product_reference_format, undefined);
  }
  const live = await service.getPublic({ appVersion: "2.0.0" });
  assert.equal(live.version_id, published.version_id);
  assert.deepEqual(live.sections, authored.sections); assert.deepEqual(live.product_ids, authored.product_ids);
  const clone = await service.createDraft({ name: "Copy", source: { type: "published", version_id: published.version_id }, actorId: ACTOR });
  assert.deepEqual(clone.content, authored); assert.deepEqual(clone.targeting, saved.targeting);
  await service.schedule({ id: clone.id, revision: 1, scheduledFor: "2026-09-24T00:03:00Z",
    changeNote: "Scheduled blocks", idempotencyKey: uuid(), actorId: ACTOR });
  setTime("2026-09-24T00:03:01Z");
  const [due] = await service.dueSchedules(); await service.publishScheduledDraft(due);
  const rollback = await service.rollback({ versionId: published.version_id,
    changeNote: "Rollback blocks", idempotencyKey: uuid(), actorId: ACTOR });
  assert.deepEqual((await service.getVersion(rollback.version_id)).content, authored);
  assert.equal((await service.getPublic({ appVersion: "2.0.0" })).version_id, rollback.version_id);
  minimum = null;
  assert.equal((await service.getPublic({ appVersion: "2.0.0" })).version_id, fallback.version_id);
});

test("full PATCH protects revisions, deduplicates retries, and leaves public draft-free", async () => {
  const { service } = fixture();
  const draft = await service.createDraft({
    name: "Home", source: { type: "blank" }, actorId: ACTOR,
  });
  const body = { name: "Home", targeting: draft.targeting, content: content() };
  const saved = await service.saveDraft({
    id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR,
  });
  assert.equal(saved.revision, 2);
  assert.deepEqual(await service.saveDraft({
    id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR,
  }), saved);
  await assert.rejects(service.saveDraft({
    id: draft.id, revision: 1, body, mutationId: uuid(), actorId: ACTOR,
  }), (error) => error instanceof UiLayoutError && error.code === "UI_DRAFT_REVISION_CONFLICT");
  await assert.rejects(service.getPublic({ audience: "guest" }),
    (error) => error.code === "UI_LAYOUT_NOT_PUBLISHED");
  const publication = await service.publish({
    id: draft.id, revision: 2, changeNote: "First launch",
    idempotencyKey: uuid(), actorId: ACTOR,
  });
  assert.equal(publication.version_number, 1);
  const publicResult = await service.getPublic({ audience: "guest" });
  assert.equal(publicResult.sections.length, 1);
  assert.equal(publicResult.floating_action_button, undefined);
  assert.equal(publicResult.version_id, publication.version_id);
  assert.deepEqual(await service.saveDraft({
    id: draft.id, revision: 1, body, mutationId: KEY, actorId: ACTOR,
  }), saved);
});

test("scheduled snapshot publishes once after due time and rollback creates a new version", async () => {
  const { service, setTime } = fixture();
  const first = await service.createDraft({ name: "First", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: first.id, revision: 1,
    body: { name: "First", targeting: first.targeting, content: content() }, actorId: ACTOR });
  const version1 = await service.publish({ id: first.id, revision: 2,
    changeNote: "First", idempotencyKey: uuid(), actorId: ACTOR });
  const second = await service.createDraft({ name: "Second",
    source: { type: "published", version_id: version1.version_id }, actorId: ACTOR });
  const scheduled = await service.schedule({ id: second.id, revision: 1,
    scheduledFor: "2026-09-24T00:03:00Z", changeNote: "Second",
    idempotencyKey: uuid(), actorId: ACTOR });
  assert.equal(scheduled.status, "scheduled");
  assert.equal((await service.dueSchedules()).length, 0);
  setTime("2026-09-24T00:03:01Z");
  const [due] = await service.dueSchedules();
  const version2 = await service.publishScheduledDraft(due);
  assert.equal(version2.version_number, 2);
  const rollback = await service.rollback({ versionId: version1.version_id,
    changeNote: "Return to first", idempotencyKey: uuid(), actorId: ACTOR });
  assert.equal(rollback.version_number, 3);
  assert.equal((await service.getPublic({ audience: "guest" })).version_id, rollback.version_id);
});

test("failed scheduled revalidation preserves the existing live version", async () => {
  const { service, models, setTime } = fixture();
  const first = await service.createDraft({ name: "First", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: first.id, revision: 1,
    body: { name: "First", targeting: first.targeting, content: content() }, actorId: ACTOR });
  const live = await service.publish({ id: first.id, revision: 2,
    changeNote: "First", idempotencyKey: uuid(), actorId: ACTOR });
  const next = await service.createDraft({ name: "Next",
    source: { type: "published", version_id: live.version_id }, actorId: ACTOR });
  await service.schedule({ id: next.id, revision: 1,
    scheduledFor: "2026-09-24T00:03:00Z", changeNote: "Next",
    idempotencyKey: uuid(), actorId: ACTOR });
  models.draftModel.rows.find((row) => row.id === next.id).scheduledSnapshot.content.sections[0].section_type = "unsupported";
  setTime("2026-09-24T00:03:01Z");
  const [due] = await service.dueSchedules();
  await assert.rejects(service.publishScheduledDraft(due),
    (error) => error.code === "UI_LAYOUT_VALIDATION_FAILED");
  assert.equal((await service.getPublic({ audience: "guest" })).version_id, live.version_id);
  assert.equal(models.versionModel.rows.length, 1);
  assert.equal((await service.getDraft(next.id)).status, "scheduled");
});

test("preview is immutable, expires, and can be revoked without changing live content", async () => {
  const { service, setTime } = fixture();
  const draft = await service.createDraft({ name: "Preview", source: { type: "blank" }, actorId: ACTOR });
  const original = content();
  await service.saveDraft({ id: draft.id, revision: 1,
    body: { name: "Preview", targeting: draft.targeting, content: original }, actorId: ACTOR });
  const preview = await service.createPreview({ id: draft.id, revision: 2,
    expiresInSeconds: 60, context: { device_profile: "mobile", locale: "en",
      platform: "android" }, actorId: ACTOR });
  const changed = content();
  changed.sections[0].name = "Changed later";
  await service.saveDraft({ id: draft.id, revision: 2,
    body: { name: "Preview", targeting: draft.targeting, content: changed }, actorId: ACTOR });
  const previewResult = await service.getPreview(preview.token);
  assert.equal(previewResult.data.sections[0].name, "Banners");
  assert.deepEqual(previewResult.meta.requested_context,
    { device_profile: "mobile", locale: "en", platform: "android" });
  await service.revokePreview({ id: preview.preview_id, actorId: ACTOR });
  await assert.rejects(service.getPreview(preview.token),
    (error) => error.code === "UI_PREVIEW_EXPIRED");
  const next = await service.createPreview({ id: draft.id, revision: 3,
    expiresInSeconds: 60, actorId: ACTOR });
  setTime("2026-09-24T00:01:01Z");
  await assert.rejects(service.getPreview(next.token),
    (error) => error.code === "UI_PREVIEW_EXPIRED");
  await assert.rejects(service.getPublic({ audience: "guest" }),
    (error) => error.code === "UI_LAYOUT_NOT_PUBLISHED");
});

test("same publish key cannot be reused with a different request", async () => {
  const { service } = fixture();
  const draft = await service.createDraft({ name: "Home", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: draft.id, revision: 1,
    body: { name: "Home", targeting: draft.targeting, content: content() }, actorId: ACTOR });
  const first = await service.publish({ id: draft.id, revision: 2,
    changeNote: "Launch", idempotencyKey: KEY, actorId: ACTOR });
  assert.deepEqual(await service.publish({ id: draft.id, revision: 2,
    changeNote: "Launch", idempotencyKey: KEY, actorId: ACTOR }), first);
  await assert.rejects(service.publish({ id: draft.id, revision: 2,
    changeNote: "Different", idempotencyKey: KEY, actorId: ACTOR }),
  (error) => error.code === "UI_IDEMPOTENCY_KEY_REUSED");
});

test("targeted versions resolve over the global fallback without replacing it", async () => {
  const { service } = fixture();
  const global = await service.createDraft({ name: "Global", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: global.id, revision: 1,
    body: { name: "Global", targeting: global.targeting, content: content() }, actorId: ACTOR });
  const globalVersion = await service.publish({ id: global.id, revision: 2,
    changeNote: "Global", idempotencyKey: uuid(), actorId: ACTOR });
  const targeted = await service.createDraft({ name: "Android",
    source: { type: "published", version_id: globalVersion.version_id }, actorId: ACTOR });
  const androidContent = content();
  androidContent.sections[0].name = "Android banners";
  await service.saveDraft({ id: targeted.id, revision: 1,
    body: { name: "Android", targeting: { ...targeted.targeting,
      platforms: ["android"], priority: 100 }, content: androidContent }, actorId: ACTOR });
  const androidVersion = await service.publish({ id: targeted.id, revision: 2,
    changeNote: "Android", idempotencyKey: uuid(), actorId: ACTOR });
  assert.equal((await service.getPublic({ platform: "android", audience: "guest" })).version_id,
    androidVersion.version_id);
  assert.equal((await service.getPublic({ platform: "ios", audience: "guest" })).version_id,
    globalVersion.version_id);
});

test("canceling a schedule advances revision so rescheduling gets a new job identity", async () => {
  const { service } = fixture();
  const draft = await service.createDraft({ name: "Home", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: draft.id, revision: 1,
    body: { name: "Home", targeting: draft.targeting, content: content() }, actorId: ACTOR });
  await service.schedule({ id: draft.id, revision: 2,
    scheduledFor: "2026-09-24T00:03:00Z", changeNote: "Original",
    idempotencyKey: uuid(), actorId: ACTOR });
  await service.cancelSchedule({ id: draft.id, actorId: ACTOR });
  const afterCancel = await service.getDraft(draft.id);
  assert.equal(afterCancel.status, "draft");
  assert.equal(afterCancel.revision, 3);
  const second = await service.schedule({ id: draft.id, revision: 3,
    scheduledFor: "2026-09-24T00:05:00Z", changeNote: "Replacement",
    idempotencyKey: uuid(), actorId: ACTOR });
  assert.equal(second.revision, 3);
});

test("publication changes the cache epoch before the next public read", async () => {
  const keys = [];
  const { service } = fixture({ getOrSet: async (key, _ttl, fetchFresh) => {
    keys.push(key);
    return fetchFresh();
  } });
  const first = await service.createDraft({ name: "First", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: first.id, revision: 1,
    body: { name: "First", targeting: first.targeting, content: content() }, actorId: ACTOR });
  const version1 = await service.publish({ id: first.id, revision: 2,
    changeNote: "First", idempotencyKey: uuid(), actorId: ACTOR });
  await service.getPublic({ audience: "guest" });
  const second = await service.createDraft({ name: "Second",
    source: { type: "published", version_id: version1.version_id }, actorId: ACTOR });
  await service.publish({ id: second.id, revision: 1,
    changeNote: "Second", idempotencyKey: uuid(), actorId: ACTOR });
  await service.getPublic({ audience: "guest" });
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.match(keys[0], /:epoch:1:/);
  assert.match(keys[1], /:epoch:2:/);
});

test("scheduled publish retry returns the original result after its scheduled time", async () => {
  const { service, setTime } = fixture();
  const draft = await service.createDraft({ name: "Home", source: { type: "blank" }, actorId: ACTOR });
  await service.saveDraft({ id: draft.id, revision: 1,
    body: { name: "Home", targeting: draft.targeting, content: content() }, actorId: ACTOR });
  const key = uuid();
  const request = { id: draft.id, revision: 2, scheduledFor: "2026-09-24T00:03:00Z",
    changeNote: "Weekend", idempotencyKey: key, actorId: ACTOR };
  const first = await service.schedule(request);
  setTime("2026-09-24T00:10:00Z");
  assert.deepEqual(await service.schedule(request), first);
});

test("scheduling accepts only real UTC ISO timestamps", async () => {
  const { service } = fixture();
  for (const scheduledFor of ["2026-09-24", "2026-09-24T03:00:00+03:00",
    "2026-09-31T00:03:00Z"]) {
    await assert.rejects(service.schedule({ scheduledFor, changeNote: "Campaign" }),
      (error) => error instanceof UiLayoutError && error.code === "UI_SCHEDULE_INVALID_TIME");
  }
});

test("draft and audit cursors do not skip rows with identical timestamps", async () => {
  const { service } = fixture();
  const drafts = [];
  for (const name of ["One", "Two", "Three"]) {
    drafts.push(await service.createDraft({ name, source: { type: "blank" }, actorId: ACTOR }));
  }
  const first = await service.listDrafts({ limit: 1 });
  const second = await service.listDrafts({ limit: 1, before: decodePageCursor(first.next_before) });
  const third = await service.listDrafts({ limit: 1, before: decodePageCursor(second.next_before) });
  assert.deepEqual([first.items[0].id, second.items[0].id, third.items[0].id],
    drafts.map((draft) => draft.id).reverse());
  assert.equal(third.next_before, null);

  const auditFirst = await service.listAudit({ limit: 1 });
  const auditSecond = await service.listAudit({ limit: 1,
    before: decodePageCursor(auditFirst.next_before) });
  const auditThird = await service.listAudit({ limit: 1,
    before: decodePageCursor(auditSecond.next_before) });
  assert.equal(new Set([auditFirst.items[0].draft_id, auditSecond.items[0].draft_id,
    auditThird.items[0].draft_id]).size, 3);
  assert.equal(auditThird.next_before, null);
});
