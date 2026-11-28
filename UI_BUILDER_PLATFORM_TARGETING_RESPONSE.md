# Petyard UI Builder platform targeting

## 1. Environment and routes

**Verified locally.** The backend implementation is in the Windows Petyard checkout based on `0a9a6df` (`ai-assistant-staging`). The requests and responses below are sanitized examples of the local contract. Replace the sample IDs, tokens, timestamps, and checksums with values from your environment.

**Blocked for deployed verification.** The revision deployed to staging or production and the renderer capabilities available on those environments were not verified in this work. Test against an approved staging environment before enabling the customer clients. The existing release flags, data, and legacy Home cutover were outside this change.

| Method and path | Access | Purpose |
| --- | --- | --- |
| GET `/api/v1/admin/ui-builder/catalog` | Super Admin | Read supported platforms, release flags, and content schemas. |
| POST, GET `/api/v1/admin/home-layouts/drafts` | Super Admin | Create or list drafts. |
| GET, PATCH, DELETE `/api/v1/admin/home-layouts/drafts/{draft_id}` | Super Admin | Read, save a full snapshot, or archive a draft. |
| POST `/api/v1/admin/home-layouts/drafts/{draft_id}/validate` | Super Admin | Validate the currently saved revision. |
| POST `/api/v1/admin/home-layouts/drafts/{draft_id}/preview` | Super Admin | Create a temporary, frozen preview of a saved revision. |
| GET `/api/v1/home-layout/preview?token={token}` | Preview token | Read the frozen preview. |
| DELETE `/api/v1/admin/home-layouts/previews/{preview_id}` | Super Admin | Revoke the preview. |
| POST `/api/v1/admin/home-layouts/drafts/{draft_id}/publish` | Super Admin, release enabled | Publish now or schedule. |
| POST `/api/v1/admin/home-layouts/drafts/{draft_id}/cancel-schedule` | Super Admin | Cancel a scheduled draft and return it to editing. |
| GET `/api/v1/admin/home-layouts/history` | Super Admin | List published and superseded versions. |
| GET `/api/v1/admin/home-layouts/versions/{version_id}` | Super Admin | Read a version's saved content and scope. |
| POST `/api/v1/admin/home-layouts/versions/{version_id}/rollback` | Super Admin, release enabled | Re-release that version's recorded content and scope. |
| GET `/api/v1/admin/home-layouts/audit` | Super Admin | Read lifecycle audit events. |
| GET `/api/v1/ui-layouts/customer_home` | Guest or valid customer bearer token | Get the selected published snapshot. |
| GET, PATCH `/api/v1/home-layout` | Existing legacy access rules | Legacy Home runtime and order editor. The GET remains legacy with the existing cutover flag off. |

All paths already existed. The assets catalog, multipart upload, product picker and product batch routes use the existing contracts. This guide supplements the [UI Builder integration guide](UI_BUILDER_FRONTEND_INTEGRATION_GUIDE.md) and [ID-only content guide](UI_BUILDER_ID_ONLY_INTEGRATION_GUIDE.md).

## 2. Platform and customer identification

**Verified locally.** On a new blank draft, send `targeting_policy: "platform_v1"` when creating it. The server preselects all four. On a full snapshot save, send `targeting.policy: "platform_v1"` and one to four distinct values. The backend stores the canonical sorted set. The order of selection has no effect. Omitting the selection, sending `[]`, sending duplicates, or using unknown or malformed values returns HTTP 422 with a finding at `targeting.platforms`.

| Admin label | Wire value | Customer client uses it for |
| --- | --- | --- |
| Web | `web` | Desktop browser, including a desktop browser with a narrow window. |
| Mobile web | `mobile_web` | Phone or tablet browser, mobile browser PWA, or a WebView rendering the mobile website. |
| iOS | `ios` | Native iOS renderer on a phone or tablet. |
| Android | `android` | Native Android renderer on a phone or tablet. |

The customer client sends `X-UI-Layout-Targeting: platform_v1` together with `X-App-Platform`. The integration that owns the renderer sets the platform. A phone or tablet in desktop site mode still uses `mobile_web` when the client knows it is the mobile browser surface. iOS Safari, Chrome on Android, and WebViews rendering the mobile website send `mobile_web`. A native app that renders Home itself sends its native platform. A desktop-installed web PWA uses `web`. If a browser integration cannot determine its surface reliably, omit the platform. The API does not infer it from the user agent, viewport, device profile, authentication, or other headers. A recognized explicit value controls routing. A combined value such as `web, ios` or an unrecognized value falls back like a missing platform for `platform_v1`.

| Header | Origin and effect |
| --- | --- |
| `X-UI-Layout-Targeting` | Customer integration opt-in. Omit it to keep the original selector. An unsupported policy value returns HTTP 400. |
| `X-App-Platform` | The renderer's own surface. In the original selector, `web`, `ios`, and `android` retain their meaning. An old mobile browser that still sends `web` and omits the policy header follows the old selector. Send both new headers when switching it to `mobile_web`. |
| `X-App-Version` | Optional technical renderer version in `major.minor.patch` format. Native apps use their release version. Web and Mobile web send the renderer version agreed with the backend for that surface. An invalid supplied value returns HTTP 400. Missing version information is insufficient for gated content. |
| `X-App-Locale` | Optional locale such as `en` or `en-US`. Omission uses the request's language resolution when available. |
| `X-Country-Code`, `X-Location-Id` | Optional known commerce context. Country uses two uppercase letters. Location uses a UUID or ObjectId. Send only known values from the existing customer context. |
| `Authorization` | Optional valid customer bearer token. The backend decides `logged_in` or `guest`. A platform header grants no permissions. |

**Implemented but unverified on customer surfaces.** Customer clients still need to wire these values, confirm desktop-mode and WebView classification, and agree on a stable web renderer version. The backend validates and selects based on the supplied context.

## 3. Selection, campaigns, and exact replacement

**Verified locally.** For opted-in reads, the backend matches the active publication against platform, locale, country, location, audience, and any inherited version limits. It tries compatible publications in this order.

1. One selected platform, then two, then three, then all four.
2. Within the same platform count, higher `priority` first. Use the catalog's `priority_presets.baseline` (`0`) and `priority_presets.campaign` (`1`) for newly authored scopes. Show the admin action in the UI and populate the value from the catalog. Priority is stored to preserve existing scopes and must stay stable when replacing one. A legacy campaign can have a different saved value.
3. Equal-count, equal-priority publications that intersect on platform and the other targeting filters are rejected on validation and release unless the exact current scope is being updated. Publication time does not affect precedence under the new policy. A stable version ID order is a defensive tie-break for unexpected stored data.
4. If no compatible new-policy candidate matches, try compatible legacy candidates using the existing legacy ordering. Without the policy header, consider only legacy candidates.
5. If neither selector produces a compatible result, return HTTP 404 `UI_LAYOUT_NOT_PUBLISHED`. Clients can fall back to legacy Home when its cutover flag remains off.

For example, Android-only baseline wins over an iOS + Android campaign on Android. The campaign still wins on iOS. Republish the all-platform default and both overrides keep winning where they apply. To introduce a subset layout, create it with the narrower selection. Its release leaves the broader active pointer intact. To replace a publication, preserve the policy, platform set, other filters, saved legacy bounds, and priority. Use the active publication's `version_id` as `replace_version_id`. The transaction verifies that the active pointer still holds that version. A conflict in any overlapping scope at equal precedence still needs resolution before release.

A scheduled publication freezes one revision. Under `platform_v1`, two pending schedules cannot claim overlapping scopes at the same platform count and priority. An intentional narrower override, a higher-priority campaign, or a disjoint audience can still be scheduled alongside a broader layout. A publication becomes active at its scheduled time and has no automatic end, so changing the requested time alone does not resolve a scope conflict. Immediate publication is still possible while a schedule is pending. The worker rechecks current pointers, conflicts, and feature approval at activation. To end the effect of a campaign or override, release suitable content into that scope or use its recorded history. The first release of a scope has no earlier version to roll back to.

## 4. Admin integration and HTTP examples

**Verified locally.** Successful admin requests return `data` and `meta.request_id` except for HTTP 204. Admin examples assume `Authorization: Bearer <super_admin_access_token>`. Send `Content-Type: application/json` with JSON bodies. Values shown as examples should be replaced with the actual response values before the next request.

### 4.1 Read the catalog

```http
GET /api/v1/admin/ui-builder/catalog
Authorization: Bearer <super_admin_access_token>

HTTP/1.1 200 OK
Cache-Control: no-store
```

The `data.platform_targeting` field is additive. The rest of the catalog still describes the content schema, assets, and current release flags. Example of the new object when no renderer approvals are configured.

```json
{
  "policy": "platform_v1",
  "platforms": ["web", "mobile_web", "ios", "android"],
  "defaults": ["web", "mobile_web", "ios", "android"],
  "priority_presets": {"baseline": 0, "campaign": 1},
  "client_platform_header": "X-App-Platform",
  "client_policy_header": "X-UI-Layout-Targeting",
  "compatibility": "backend_managed",
  "approved_features": {
    "web": {"id_only_v1": false, "banner_carousel": false, "subcategory_actions": false},
    "mobile_web": {"id_only_v1": false, "banner_carousel": false, "subcategory_actions": false},
    "ios": {"id_only_v1": false, "banner_carousel": false, "subcategory_actions": false},
    "android": {"id_only_v1": false, "banner_carousel": false, "subcategory_actions": false}
  }
}
```

Read `data.capabilities.publish_now` and `scheduled_publish` to decide whether to offer those release actions. Use the per-platform `approved_features` map for new-policy authoring. The saved draft validation remains authoritative for whether the exact content and selection can publish.

### 4.2 Create or clone a draft

```http
POST /api/v1/admin/home-layouts/drafts
Authorization: Bearer <super_admin_access_token>
Content-Type: application/json

{"layout_key":"customer_home","name":"Default Home","source":{"type":"blank"},"targeting_policy":"platform_v1"}
```

HTTP 201 returns the draft with `revision: 1`, `status: "draft"`, an assigned `id`, all four sorted platforms, and empty sections and navigation. Keep the draft ID and returned revision together. `layout_key` identifies the type of layout. The server-generated `layout_id` inside responses identifies the stored layout and is separate from the draft and publication IDs.

To start from a published snapshot, send `"source":{"type":"published","version_id":"<history_version_id>"}`. The clone keeps the source policy, targeting, and content. An extra create policy value does not convert a published clone. Use an explicit save to convert it if needed. Keep `based_on_version_id` for editor context. For release confirmation, use the version that validation says is currently active in the exact scope.

### 4.3 Save the full draft

```http
PATCH /api/v1/admin/home-layouts/drafts/11111111-1111-4111-8111-111111111111
Authorization: Bearer <super_admin_access_token>
Content-Type: application/json
If-Match: "1"
X-Client-Mutation-Id: 77777777-7777-4777-8777-777777777777

{
  "name": "Default Home",
  "targeting": {
    "policy": "platform_v1",
    "platforms": ["web", "mobile_web", "ios", "android"],
    "locales": [],
    "country_codes": [],
    "location_ids": [],
    "audience": "all",
    "priority": 0
  },
  "content": {
    "sections": [{"id":"55555555-5555-4555-8555-555555555555","section_type":"banners","name":"Banners","position":0,"data":{}}],
    "navigation": {"items":[{"key":"home","label_key":"home","icon_key":"home","destination":"home","order":0,"enabled":true}]},
    "floating_action_button": {"enabled":false}
  },
  "change_note": "Prepare the all-platform default"
}
```

```http
HTTP/1.1 200 OK
Cache-Control: no-store
Content-Type: application/json

{
  "data":{
    "id":"11111111-1111-4111-8111-111111111111","layout_id":"22222222-2222-4222-8222-222222222222",
    "layout_key":"customer_home","name":"Default Home","status":"draft","schema_version":1,"revision":2,"based_on_version_id":null,
    "targeting":{"policy":"platform_v1","platforms":["android","ios","mobile_web","web"],"locales":[],"country_codes":[],"location_ids":[],"audience":"all","priority":0},
    "has_inherited_version_limits":false,
    "content":{
      "sections":[{"id":"55555555-5555-4555-8555-555555555555","section_type":"banners","name":"Banners","position":0,"data":{}}],
      "navigation":{"items":[{"key":"home","label_key":"home","icon_key":"home","destination":"home","order":0,"enabled":true}]},
      "floating_action_button":{"enabled":false}
    },
    "change_note":"Prepare the all-platform default","scheduled_for":null,"schedule_failure":null,
    "created_at":"2026-11-28T10:00:00Z","updated_at":"2026-11-28T10:01:00Z"
  },
  "meta":{"request_id":"example-save"}
}
```

Save is a full snapshot. Keep `name`, complete `targeting`, and complete `content` in each request. The policy marker must be present on each new-policy save. Omitted or empty locale, country, and location arrays apply no restriction on that dimension. `audience` accepts `all`, `guest`, and `logged_in`. `priority` accepts the existing integer range 0–1000 and defaults to 0. Use the selected preset or the saved value when editing an existing scope. `change_note` is an optional note up to 500 characters on save. A supplied non-null version bound on a new-policy save returns `VERSION_LIMITS_MANAGED_BY_BACKEND`.

Use the latest returned `revision` for the next quoted `If-Match` and for preview or release. Use one fresh mutation UUID per logical save. Retry an identical request with the same UUID when its response was lost. A changed request with the same UUID returns HTTP 409. A stale revision returns HTTP 409 `UI_DRAFT_REVISION_CONFLICT` with revision information. Reload and reconcile edits before retrying. A missing or malformed `If-Match` returns HTTP 400.

### 4.4 Validate, then preview

```http
POST /api/v1/admin/home-layouts/drafts/11111111-1111-4111-8111-111111111111/validate
Authorization: Bearer <super_admin_access_token>
Content-Type: application/json

{}

HTTP/1.1 200 OK

{"data":{"valid":true,"draft_id":"11111111-1111-4111-8111-111111111111","revision":2,"errors":[],"warnings":[],"validated_at":"2026-11-28T10:02:00Z"},"meta":{"request_id":"example-validate"}}
```

The endpoint validates whatever is saved at request time. Compare `data.revision` with the revision you intend to release and require `data.valid: true`. The server rechecks at release. When the exact scope already has an active version, `warnings` includes an `ACTIVE_SCOPE_REPLACEMENT` entry with `current.version_id`, name, and its saved scope. Present the scope for approval and keep that returned ID for replacement. When a pending schedule has an overlapping scope at the same platform count and priority, `warnings` includes `UI_SCHEDULE_TARGET_CONFLICT`. The finding has `path: "targeting"`, a `message`, and the same `conflicts` and `allowed_actions` shown in the schedule response below. It can accompany `valid: true` because it applies to scheduling.

```http
POST /api/v1/admin/home-layouts/drafts/11111111-1111-4111-8111-111111111111/preview
Authorization: Bearer <super_admin_access_token>
Content-Type: application/json

{"revision":2,"platform":"mobile_web","locale":"en","device_profile":"mobile","expires_in_seconds":1800}

HTTP/1.1 201 Created
Cache-Control: no-store

{"data":{"preview_id":"66666666-6666-4666-8666-666666666666","token":"sanitized-preview-token-replace-with-server-value","expires_at":"2026-11-28T10:33:00Z","revision":2,"preview_url":"/api/v1/home-layout/preview?token=sanitized-preview-token-replace-with-server-value"},"meta":{"request_id":"example-create-preview"}}
```

Open `preview_url` as returned. Keep the token private and temporary. Save `preview_id` if the editor needs to revoke the preview. The preview supports any of the four platform hints, even outside the draft's selected platforms. It freezes the saved revision and echoes the supplied context in `meta.requested_context`. It shows authored content for testing and does not perform customer selection or simulate renderer approval. Optional `location_id` is a UUID or ObjectId. The expiry defaults to 1800 seconds and accepts integers from 60 to 3600.

```http
GET /api/v1/home-layout/preview?token=sanitized-preview-token-replace-with-server-value

HTTP/1.1 200 OK
Cache-Control: no-store, private
Pragma: no-cache

{"data":{"layout_id":"22222222-2222-4222-8222-222222222222","version_id":null,"version_number":null,"schema_version":1,"published_at":null,"sections":[{"id":"55555555-5555-4555-8555-555555555555","section_type":"banners","name":"Banners","position":0,"data":{}}],"navigation":{"items":[{"key":"home","label_key":"home","icon_key":"home","destination":"home","order":0,"enabled":true}]},"checksum":"sha256:<preview-checksum>"},"meta":{"preview":true,"draft_id":"11111111-1111-4111-8111-111111111111","revision":2,"requested_context":{"platform":"mobile_web","locale":"en","device_profile":"mobile"},"request_id":"example-read-preview"}}
```

An expired or revoked token returns HTTP 410 while it is retained. An invalid, missing, or cleaned-up token returns HTTP 404. A stale revision when creating a preview returns HTTP 409.

### 4.5 Publish now

```http
POST /api/v1/admin/home-layouts/drafts/11111111-1111-4111-8111-111111111111/publish
Authorization: Bearer <super_admin_access_token>
Content-Type: application/json
Idempotency-Key: 88888888-8888-4888-8888-888888888888

{"revision":2,"mode":"now","change_note":"Publish Default Home"}

HTTP/1.1 201 Created

{"data":{"version_id":"33333333-3333-4333-8333-333333333333","version_number":1,"status":"published","published_at":"2026-11-28T10:05:00Z","checksum":"sha256:<default-checksum>","superseded_version_id":null},"meta":{"request_id":"example-publish"}}
```

Use a nonempty `change_note` up to 500 characters. Use an idempotency UUID per logical release. Retry the same body with the same key after an uncertain response. Use a fresh key for a new release request. Keep the returned `version_id` for history, cloning or future replacement. `version_number` is the sequence for this layout, and is separate from the draft's revision and the technical renderer version. `superseded_version_id` names the previous active version in the same scope, when there was one.

After the default exists, create, save and publish an Android override with `"platforms":["android"]`. Give it its own draft ID and release key. Its first release omits `replace_version_id`. The Android example below assumes that this release returned `44444444-4444-4444-8444-444444444444`.

### 4.6 Replace an override or schedule the replacement

Clone the current Android publication, preserve its complete targeting, edit content, save and validate. The validation warning identifies the current active version. The request below replaces that exact Android scope on the scheduled date. Use a UTC timestamp at least two minutes in the future. To replace it immediately, use `"mode":"now"` and omit `scheduled_for`. The immediate receipt will include the old Android version in `superseded_version_id`.

```http
POST /api/v1/admin/home-layouts/drafts/99999999-9999-4999-8999-999999999999/publish
Authorization: Bearer <super_admin_access_token>
Content-Type: application/json
Idempotency-Key: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa

{"revision":2,"mode":"schedule","scheduled_for":"2026-11-29T10:00:00Z","change_note":"Replace Android Home","replace_version_id":"44444444-4444-4444-8444-444444444444"}

HTTP/1.1 201 Created

{"data":{"draft_id":"99999999-9999-4999-8999-999999999999","status":"scheduled","revision":2,"scheduled_for":"2026-11-29T10:00:00Z"},"meta":{"request_id":"example-schedule"}}
```

If `queue_pending: true` appears in `data`, the schedule was saved and awaits worker reconciliation. Keep the draft ID and read it to check `status`, `scheduled_for` and `schedule_failure`. A worker failure leaves the active publication in place. A failed `platform_v1` schedule exposes the exact `schedule_failure` code and, when available, `schedule_failure_details`. Cancel the schedule with an empty object at `/cancel-schedule`, then reload the higher draft revision before a new attempt. A successful cancel returns HTTP 204 and clears both failure fields. Inspect history to obtain the publication version ID after a successful activation.

If the current version changed before the request, or if the ID was omitted for an occupied scope, the API returns HTTP 409. Below, the selected version has already been superseded.

```json
{
  "error":{
    "code":"UI_TARGET_REPLACEMENT_CONFLICT",
    "message":"The selected version is not the current publication for this exact scope.",
    "request_id":"example-stale-replacement",
    "details":{
      "replace_version_id":"44444444-4444-4444-8444-444444444444",
      "current":{"version_id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","name":"Current Android Home","policy":"platform_v1","platforms":["android"],"locales":[],"country_codes":[],"location_ids":[],"audience":"all","priority":0,"has_inherited_version_limits":false},
      "allowed_actions":["refresh_publications","change_targeting"]
    }
  }
}
```

If `current` is null, the supplied ID did not identify a publication active for this exact scope. Refresh validation/history before confirmation. The API never removes a broader publication to create a subset override.

If another draft already holds an overlapping pending schedule at the same precedence, the schedule request returns this HTTP 409 before queueing. The rejected draft stays editable with the same revision.

```json
{
  "error":{
    "code":"UI_SCHEDULE_TARGET_CONFLICT",
    "message":"A pending publication overlaps this scope at the same platform precedence and priority.",
    "request_id":"example-pending-conflict",
    "details":{
      "scheduled_for":"2026-11-29T10:00:00Z",
      "conflicts":[{
        "draft_id":"dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        "name":"Scheduled Android Home",
        "revision":3,
        "scheduled_for":"2026-11-29T11:00:00Z",
        "replace_version_id":"44444444-4444-4444-8444-444444444444",
        "policy":"platform_v1","platforms":["android"],"locales":[],"country_codes":[],"location_ids":[],
        "audience":"all","priority":0,"has_inherited_version_limits":false
      }],
      "allowed_actions":["review_pending_schedule","change_targeting"]
    }
  }
}
```

Use `conflicts[].draft_id` with the draft GET to open the other scheduled draft. Show its name, scheduled time, platform selection and audience. Its `revision` is the revision it plans to publish and `replace_version_id` is its confirmed active version, if any. The admin can review and cancel the other schedule through its own draft ID, or change this draft's targeting and validate again.

If an immediate publication changes the active version after a schedule is accepted, a later GET of the scheduled draft includes these fields in `data` after the worker fails it. Other draft fields remain as returned by the normal GET.

```json
{
  "id":"99999999-9999-4999-8999-999999999999",
  "status":"scheduled",
  "revision":2,
  "scheduled_for":"2026-11-29T10:00:00Z",
  "schedule_failure":"UI_TARGET_REPLACEMENT_CONFLICT",
  "schedule_failure_details":{
    "replace_version_id":"44444444-4444-4444-8444-444444444444",
    "current":{"version_id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","name":"Current Android Home","policy":"platform_v1","platforms":["android"],"locales":[],"country_codes":[],"location_ids":[],"audience":"all","priority":0,"has_inherited_version_limits":false},
    "allowed_actions":["refresh_publications","change_targeting"]
  }
}
```

`schedule_failure_details` has the same shape as the triggering error's `details`. Replacement failures use an object and publish validation failures use an array of findings. Older failed schedules may only have the code. Treat a non-null `schedule_failure` as failed even when `status` is still `scheduled`. The audit event also records available findings for support. A canceled or failed schedule no longer blocks a new one.

### 4.7 Read the customer layout and handle fallback

The examples show two selected snapshots with different version IDs. In this example the Android override uses gated content. The version numbers and approval thresholds are illustrative.

```http
GET /api/v1/ui-layouts/customer_home
X-UI-Layout-Targeting: platform_v1
X-App-Platform: android
X-App-Version: 5.2.1
X-App-Locale: en

HTTP/1.1 200 OK
ETag: "sha256:<android-checksum>"
Cache-Control: private, max-age=0, must-revalidate
Vary: Authorization, X-UI-Layout-Targeting, X-App-Platform, X-App-Version, X-App-Locale, Accept-Language, X-Location-Id, X-Country-Code
Content-Type: application/json

{"data":{"layout_id":"22222222-2222-4222-8222-222222222222","version_id":"44444444-4444-4444-8444-444444444444","version_number":2,"schema_version":1,"published_at":"2026-11-28T10:07:00Z","checksum":"sha256:<android-checksum>","sections":[{"id":"55555555-5555-4555-8555-555555555555","section_type":"banners","name":"Banners","position":0,"data":{}}],"navigation":{"items":[{"key":"home","label_key":"home","icon_key":"home","destination":"home","order":0,"enabled":true}]},"product_reference_format":"id_only_v1","product_ids":[]},"meta":{"cache_ttl_seconds":0,"request_id":"example-android"}}
```

```http
GET /api/v1/ui-layouts/customer_home
X-UI-Layout-Targeting: platform_v1
X-App-Platform: android
X-App-Version: 5.1.8
X-App-Locale: en
If-None-Match: "sha256:<android-checksum>"

HTTP/1.1 200 OK
ETag: "sha256:<default-checksum>"
Cache-Control: private, max-age=0, must-revalidate
Vary: Authorization, X-UI-Layout-Targeting, X-App-Platform, X-App-Version, X-App-Locale, Accept-Language, X-Location-Id, X-Country-Code
Content-Type: application/json

{"data":{"layout_id":"22222222-2222-4222-8222-222222222222","version_id":"33333333-3333-4333-8333-333333333333","version_number":1,"schema_version":1,"published_at":"2026-11-28T10:05:00Z","checksum":"sha256:<default-checksum>","sections":[{"id":"55555555-5555-4555-8555-555555555555","section_type":"banners","name":"Banners","position":0,"data":{}}],"navigation":{"items":[{"key":"home","label_key":"home","icon_key":"home","destination":"home","order":0,"enabled":true}]}},"meta":{"cache_ttl_seconds":0,"request_id":"example-fallback"}}
```

Send the stored ETag in `If-None-Match` only for the matching request context. If the selected snapshot is identical, the response is HTTP 304 with no body. Otherwise it is HTTP 200 with the full replacement snapshot. The content is flattened under `data`. When supplied, `product_reference_format` selects the content profile and `product_ids` is the manifest for the existing product batch API. Customer responses omit admin targeting and the draft-only floating button setting.

If an opted-in request has no recognized platform, one-, two-, and three-platform scopes are ineligible. An all-platform standard layout can still be selected if its other filters match. An eligible standard legacy publication is the next fallback. An absent compatible snapshot returns the following response. The client may then request the existing `GET /api/v1/home-layout` when legacy Home is still enabled.

```http
HTTP/1.1 404 Not Found
Cache-Control: no-store

{"error":{"code":"UI_LAYOUT_NOT_PUBLISHED","message":"No compatible published layout is available.","request_id":"example-no-layout","details":[]}}
```

### 4.8 Interpret validation and conflict findings

Validation HTTP 200 can contain `valid: false`. Release returns HTTP 422 `UI_LAYOUT_VALIDATION_FAILED` with the findings in `error.details[]`. The outer error envelope remains the existing one. For example, a draft targeting Android and Web with the same priority as an intersecting iOS and Android campaign can return the following on release.

```json
{
  "error":{
    "code":"UI_LAYOUT_VALIDATION_FAILED","message":"Layout cannot be published.","request_id":"example-overlap",
    "details":[{
      "path":"targeting","code":"TARGETING_OVERLAP","message":"Target overlaps an active layout at the same priority.",
      "platforms":["android","web"],
      "conflicts":[{"version_id":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","name":"Native campaign","platforms":["android","ios"],"locales":[],"country_codes":[],"location_ids":[],"audience":"all","priority":1,"policy":"platform_v1","has_inherited_version_limits":false}],
      "allowed_actions":["change_targeting","match_exact_scope_to_replace"]
    }]
  }
}
```

| Finding or response | What the client should do |
| --- | --- |
| `INVALID_TARGET_LIST` at `targeting.platforms` | Fix the selected enum values and save again. |
| `INVALID_TARGETING_POLICY`, `TARGETING_POLICY_REQUIRED` | Send the supported policy on the full new-policy save. |
| `VERSION_LIMITS_MANAGED_BY_BACKEND` | Remove min/max values from the new-policy request. Saved legacy bounds carry forward internally. |
| `PLATFORM_FEATURE_UNSUPPORTED` | Display the finding's `platform` and `feature`. Pick supported platforms, change the content, or request renderer approval. |
| `GLOBAL_LAYOUT_REQUIRED` | Release an unrestricted all-platform default or ensure an existing unrestricted legacy fallback is active. |
| `TARGETING_OVERLAP` | Use the conflict's name, version ID, scope and priority to review. Change the scope or intentionally match and replace the exact scope. |
| HTTP 409 `UI_DRAFT_REVISION_CONFLICT` | Refresh and reconcile the draft. |
| HTTP 409 `UI_TARGET_REPLACEMENT_CONFLICT` | Refresh the active publication and confirm the intended scope again. |
| HTTP 409 `UI_SCHEDULE_TARGET_CONFLICT` | Review the pending schedule IDs and scopes or change the new draft's targeting. |
| HTTP 503 `UI_LAYOUT_RELEASE_DISABLED`, `UI_SCHEDULE_UNAVAILABLE` | Keep the draft and check catalog availability or contact the backend operator. |

## 5. Automatic compatibility and release approvals

**Verified locally with simulated renderer versions.** The backend derives these requirements from saved content.

| Feature key | Detected from | Existing release protection |
| --- | --- | --- |
| `id_only_v1` | ID-only product-reference content profile, including composed section trees. | Existing `UI_BUILDER_ID_ONLY_MIN_APP_VERSION` must be configured. |
| `banner_carousel` | Authored image slide arrays. | Existing `UI_BUILDER_EXTENSIONS_MIN_APP_VERSION` must be configured. |
| `subcategory_actions` | A subcategory action on any supported action owner. | Existing `UI_BUILDER_EXTENSIONS_MIN_APP_VERSION` must be configured. |

For new-policy publications, each selected platform needs approval for every required feature within any inherited version bounds. Approval comes from the backend environment's `UI_BUILDER_PLATFORM_RENDERERS` JSON registry. Each platform maps to feature keys with minimum supported renderer versions. For example, `{"android":{"id_only_v1":"5.2.1"}}` is an illustrative configuration, pending real renderer evidence. Missing, invalid, or unconfigured values deny approval. The effective native minimum is the higher of the per-platform and corresponding existing minimum. Web and Mobile web use their approved renderer version because those version series can differ from the native release series. The legacy minimum still needs to be configured to open each relevant release gate. Keep the API and scheduled worker on the same registry settings. No request from an admin or customer can set an approval.

Standard content uses the base rendering contract. If any required feature lacks approval, release is blocked even if a preview works. Customer delivery also checks the actual platform/version. If a specific layout is incompatible, the backend considers the next compatible layout without dropping individual authored sections. Opted-in requests apply the approved renderer checks to advanced legacy fallback content too. Legacy requests continue to use the preexisting compatibility rules.

Example finding inside `errors` or `error.details`.

```json
{"path":"targeting.platforms","code":"PLATFORM_FEATURE_UNSUPPORTED","platform":"mobile_web","feature":"banner_carousel","message":"No approved customer renderer supports this feature within this platform's saved scope.","allowed_actions":["change_platforms","change_content","request_renderer_approval"]}
```

**Blocked for real approvals.** The historical native `5.1.9+50` evidence does not establish feature support for four current surfaces. Native, desktop web, and mobile web owners must supply a tested version for every approved feature. Backend operations can then configure only the proven approvals in the target environment and verify what catalog and customer delivery advertise there.

## 6. Legacy handling, migration, and rollback

**Verified locally.** Existing drafts, publications, scheduled snapshots, and history remain on their saved policy. Missing policy means legacy. Legacy platform `[]` still means unrestricted, and legacy `web` matches the `web` header. Existing non-null min/max bounds still behave as before. For a legacy full save, omitted or null bounds clear them under the original contract. Invalid supplied legacy bounds are rejected. Keep legacy clients on that contract during transition.

To convert an existing editable draft, deliberately send a full PATCH with `targeting.policy: "platform_v1"` and the reviewed explicit platform set. If starting from a publication, clone first. Convert legacy `[]` to all four when the intention is unrestricted platform coverage. To convert legacy `web`, first confirm whether it historically covered mobile browsers. Select both `web` and `mobile_web` if both were covered. A clone, save, or conversion itself never publishes. For conversion, both omitted and null bounds carry forward any existing values internally. `has_inherited_version_limits` is a read-only boolean for new-policy drafts and versions, while the editable `targeting` omits the numeric bounds. Converting creates a separate new-policy release scope. It does not deactivate its legacy source or overwrite earlier versions.

To roll back an existing scope, fetch the historical version and send `POST /api/v1/admin/home-layouts/versions/{version_id}/rollback` with `Idempotency-Key` and `{"change_note":"Restore approved Home"}`. HTTP 201 returns a new version receipt. The backend checks current compatibility, references, and conflicting scopes before writing a new immutable publication with the original targeting. History links the new publication through `rollback_of_version_id`. To reverse the first release of an override, one option is to clone known-good default content and release it into the exact override scope with the current override's ID. Other scopes keep their active pointers. Reverting customer negotiation to the old contract is an additional rollout control for customer clients.

**Proposed for production conversion.** Before enabling opted-in production clients, inventory active and scheduled records using approved read-only access. For each scope, record version/draft ID, policy, platforms, other filters, bounds, priority, scheduled time and current winner. Compare winners before and after the proposed conversion across all four platforms, with missing platform and old/current renderer versions. Check historical mobile browser traffic or obtain the previous web integration contract before converting a `web` scope. Retain the old client path during a coordinated rollout and agree on the overlap period with the client owners. Record a known-good publication per scope and rehearse rollback in staging. There is no automatic data conversion or forced legacy retirement. Production inventory, overlap review, compatibility period and rollback rehearsal are **Blocked** pending environment and rollout approval.

## 7. Persistence, caching, and acceptance

**Verified locally.** All 76 UI Builder tests passed, including the loopback HTTP tests. The 21 JSON bodies in this handoff were parsed and the complete layout examples were checked with the backend validators.

Platforms are persisted with each draft and cloned with the content to a publication or schedule snapshot. Preview freezes content and revision and carries the optional platform hint. History and rollback use the saved publication scope. MongoDB's existing active pointer key is still unique per normalized layout scope. Publication changes the layout's cache epoch atomically with that pointer update.

The internal selection cache separates the policy, platform, renderer version, locale, audience, country, location, effective approval registry, and publication epoch. The response ETag fingerprints the selected public representation, including its published version. The origin marks it private and requires revalidation. `Vary` includes negotiation, compatibility, language, audience and location headers. Customer-side caches should keep ETags alongside the equivalent request context. The preview response stays private and no-store.

| Acceptance item | Status | Evidence or remaining owner action |
| --- | --- | --- |
| Save, validation, selection and fallback | **Verified** | Local tests cover the four values, invalid settings, old and new policies, one-to-four specificity, compatible defaults and feature blockers. |
| Replacement, history, rollback and scheduled conflicts | **Verified** | Service and worker tests cover exact-scope checks, pending overlaps, independent schedules, failed activation details, and scope-preserving rollback with in-memory models. |
| API authorization and cache behavior | **Verified** | Loopback Express tests cover Super Admin access, legacy Home, mobile preview input, and ETag changes. Service tests exercise warm cache selection and publication invalidation. |
| Database transactions, workers and shared caches | **Implemented but unverified** | Backend operations and QA must exercise a staging MongoDB replica set, scheduled publication worker, Redis and any CDN configuration. |
| Save, sync, reopen and no manual versions/priority in the admin UI | **Blocked** | Admin client must wire its negotiation, saved-scope editing, catalog presets and errors, then capture staging requests and responses. |
| Browser/native renderer behavior and features | **Blocked** | Each customer client owner needs to verify standard Home, custom blocks, product references, carousels and subcategory actions on its surface. Include browser/tab/PWA/WebView and old-version fallback cases. |
| Production migration and cutover | **Proposed** | Backend operations and client owners agree on the production audit, approved staging evidence, rollout window and rollback checkpoint. |

### Staging acceptance run

**Proposed.** Use a test layout and accounts backed by staging data. Record the deployed revision, API and worker configuration, build/version on each surface, request ID, draft ID/revision, selected published version ID, and observed result for each case.

1. In the admin app, create a draft and confirm all four defaults. Save a narrower selection, reopen it, preview it, and verify publish sends the saved revision and scope. Confirm the app displays feature and schedule blockers without requesting a version or raw priority.
2. Publish a standard default and an Android override. Check all four surfaces against the published version IDs, then republish the default and confirm the Android response still selects the override. Test blank and unknown platform and older renderer versions. Check that valid legacy requests still select their recorded layout.
3. From the same active version, submit two overlapping schedules for different drafts concurrently. Expect one HTTP 201 and one HTTP 409 with the accepted draft's details. Schedule a narrower override as a separate check and confirm that it can coexist. Confirm the worker activates an uncontested schedule once. For the failure path, replace its expected active version before activation and verify the failed draft's detailed response, audit record, unchanged active publication, and successful cancel/reopen.
4. Warm caches on two different surfaces and use an ETag from one in a request whose selected snapshot differs. Expect the full response for the second surface. Reuse the ETag in its original context and expect HTTP 304 if its snapshot is still current. Repeat after publishing and rollback. Check both Redis behavior and any HTTP cache in front of the service.
5. With customer client owners, exercise standard sections, custom blocks, ID-only products, carousels and subcategory actions on each approved surface. Record the first supporting version per feature and confirm unsupported clients receive the expected compatible fallback. Consult the evidence before configuring renderer approvals for a customer rollout.
