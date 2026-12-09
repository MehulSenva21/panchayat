# Public website CMS: design for review (C0, schema v0.5)

**Status:** **draft for review, 2026-12-08.** Nothing in `prisma/schema/` or `prisma/migrations/` has changed, and
no real database has been touched. The proposed schema and the two-part migration draft were checked only on
throwaway embedded PostgreSQL databases (§15). C1 starts only after this document is approved.

**Scope:** the Daran Gram Panchayat (Kadi Taluka, Mehsana) public website and its admin CMS, built on the existing
platform: database, roles, workflow, audit, files and the Next.js apps. Every page's content comes from the database,
and the same design serves any other Panchayat.

| File | What it is |
|---|---|
| `schema/*.prisma` | Complete proposed schema (16 files). `prisma validate` passes. Changes from `prisma/schema` are listed in §2; the new file is `schema/website.prisma`. |
| `migration-draft/prisma-generated-ddl.sql` | Raw `prisma migrate diff --from-schema prisma/schema --to-schema docs/cms-review/schema --script`. **Purely additive**: no column or table is dropped. |
| `migration-draft/1_cms_structure.sql` | Part 1 (target `20261220000000_cms_structure`): the DDL above, byte for byte, plus the data backfill. |
| `migration-draft/2_cms_rules.sql` | Part 2 (target `20261220000001_cms_rules`): CHECKs, triggers, permissions, role defaults, workflow defaults, audit. |
| `migration-draft/cms-v05-checks.sql` | 74 database assertions; they move to `test/db/fixtures/` in C1 and join `test/db/migration.e2e-spec.ts`. |
| `migration-draft/cms-v05-pre-upgrade.sql` | Test-only fixture: gives the v0.1 sample notice a legacy attachment so the backfill is exercised. |

---

## 1. Decisions

### 1.1 Approved decisions (2026-12-08) and where each is implemented

| # | Decision | Implemented by |
|---|---|---|
| A1 | TipTap rich text, stored as structured JSON | `bodyRich` / `descriptionRich` / `web_pages.body`, one TipTap/ProseMirror document per language; DB CHECK `rich_text_is_valid()` (envelope, 512 KiB); node and mark allow-list in the API and in our own renderer (§7). TipTap is used only in the admin app. |
| A2 | Basic file checks now; ClamAV required before production | Upload pipeline in §8: magic-byte type sniffing, image re-encode with `sharp` (removes metadata and any appended payload), PDF active-content rejection. Scanner driver `basic` (dev / test) or `clamav`; **the API refuses to start in production with `basic`** (env schema rule, C1). Existing DB rules keep non-CLEAN files unpublishable and unserved. |
| A3 | Maker-checker for notices, works and site settings; self-publish for galleries and banners | Platform `workflow_policies` rows (part 2 §8): `requireApproval = true` for `announcement`, `project`, `site-document`, `web-page`, `event`; `false` for `album`, `media-asset`, `banner`. Separation of duties is the existing DB trigger. |
| A4 | Map as a location link only, no embed | `SETTINGS.location.mapUrl` (https, allow-listed hosts) or a link built from the Panchayat's latitude and longitude. No iframe and no map tiles, so the CSP is unchanged. |
| A5 | YouTube / Vimeo links plus small video uploads (≤ 100 MB), no transcoding | Existing `media_assets` (`source = EXTERNAL`, `videoProvider`) and `UPLOAD` videos (MP4/H.264 or WebM only, ≤ 100 MB, served with HTTP range support). External videos play on click (§8.4). |
| A6 | New packages: `sharp` (server) and TipTap (admin only); native drag and drop plus up/down buttons | No other package is added. Ordering is stored in the existing `sortOrder` / `displayOrder` columns. |

### 1.2 Decisions taken in this design (recommended defaults; please confirm or change)

| # | Question | Recommended rule (used in the draft) | Alternative |
|---|---|---|---|
| D1 | Events were not named in A3 | **Maker-checker**, like notices: an event is an official public statement (date, place). | Self-publish, like galleries. One `workflow_policies` row to change, no migration. |
| D2 | Who publishes galleries and banners under self-publish? | Holders of `media.publish`. The draft adds it to **CONTENT_MANAGER**; PANCHAYAT_ADMIN already has it. OPERATOR keeps `media.manage` only, so an operator's upload waits for a publisher. | Leave CONTENT_MANAGER without it (then only PANCHAYAT_ADMIN publishes media). |
| D3 | Rich text and the mobile app | Plain-text `body` / `description` stay required. **The API derives them from the rich text on every save**, so the mobile app, push notifications and search keep working unchanged. | Mobile also renders rich text (a mobile change, out of scope). |
| D4 | URL slugs | ASCII lower-case words and dashes (`water-supply-tuesday`), unique per Panchayat. The editor suggests one from the English title, or a date-based slug when there is no English title; the editor can edit it. Gujarati titles are fully supported; only the URL is ASCII (Gujarati URLs get percent-encoded when shared). Existing rows get their id as slug. | Gujarati slugs (the media-tag CHECK already allows them). |
| D5 | Editing something already published under maker-checker | **R1: changes go through a pending revision; the live version stays online until the change is approved.** This needs one more table (`content_revisions`: entity, proposed data, status, author, base `updatedAt`), **not yet in this draft**. If D5 is approved as recommended, it is added to the C1 migration and to this document first. | Unpublish → edit → re-approve. Simpler, but the notice is offline until the Sarpanch approves. |
| D6 | The old single `announcements.attachmentFileId` | Copied into `announcement_attachments` and left in place, marked deprecated; no API writes it. A later release drops it. | Drop it in this migration (no API reads it today). |
| D7 | Contractor name and project spending on public work pages | **Hidden by default** (`isContractorPublic`, `isExpenditurePublic` = false); the Talati switches them on per work. Spending shows only **published** finance records (the D8 payee privacy of stage 7 applies). | Shown by default. |
| D8 | Phone and e-mail of members | Shown only with the existing `isPhonePublic` / new `isEmailPublic` consent flags (default false). The Panchayat office phone and e-mail (profile) are the public contact. | — |

---

## 2. Schema changes (v0.4 → v0.5)

### 2.1 What is reused (nothing duplicated)

| Website need (brief) | Existing model reused | Added in v0.5 |
|---|---|---|
| Village profile, contact, office hours, map, demographics | `GramPanchayat` (about, address, phone, e-mail, hours, lat/lng, census fields, cover photo) | — (the setup screen in C1 edits these) |
| Members / staff | `PanchayatFunctionary` | `bio` (LocalizedText), `isEmailPublic` |
| Notices | `Announcement` | `slug`, `bodyRich`, `isPinned`, `coverAssetId`, `seo`; table `announcement_attachments` (many files, ordered, per language) |
| Events | `Event` (+ galleries via `Album.eventId`) | `slug`, `descriptionRich`, `registrationUrl`, `isFeatured`, `seo` |
| Gallery (photos, videos) | `MediaAsset`, `Album`, `AlbumItem`, `MediaCategory`, `MediaTag` | `Album.slug`, `Album.seo` |
| Hero slider, posters, popups | `Banner`, `BannerImage` | `Banner.webPageId` (link to a page), `overlayOpacity`; `BannerImage.variant` (DESKTOP / MOBILE), `focalX`, `focalY` |
| Development works | `Project`, `ProjectPhoto` (before / during / after), `ProjectProgressUpdate` | `slug`, `descriptionRich`, `isContractorPublic`, `isExpenditurePublic`, `seo` |
| Schemes | `Scheme` (central, state and Panchayat schemes) | — (public URL uses `code`) |
| Downloads, RTI, forms, circulars | `Document` + `DocumentFile` (versioned, per language) | — |
| Gram Sabha | `GramSabhaMeeting`, `Resolution` | — |
| Approvals and history | `ContentStatus`, `WorkflowPolicy`, `VerificationRecord` (append-only, separation of duties), `AuditLog` (hash chain) | 8 platform policy rows; audit triggers on website tables |
| Files | `FileObject` (scan status, visibility, scan history) | — (storage code in C1) |

### 2.2 New models (`schema/website.prisma`)

- **`SiteDocument`** (`site_documents`): versioned site configuration per Panchayat and kind (`SETTINGS`, `NAVIGATION`,
  `HOMEPAGE`, `FOOTER`, `IMPORTANT_LINKS`, `SEO_DEFAULTS`). There is at most one published version and one open version
  (DRAFT…APPROVED) per kind. A published version is frozen. Publishing archives the previous version, so the history
  stays complete, and rolling back means copying an old version into a new draft. `basedOnId` lets the API refuse to
  publish a draft started from an outdated version.
- **`WebPage`** (`web_pages`): free content pages in four sections: `ABOUT` (history, geography, culture),
  `SERVICES` (citizen services), `INFORMATION` (RTI text, charter, accessibility) and `CONTACT` (the body text; contact
  details come from the profile). Each page has a slug, title, summary, rich body, cover, SEO, sort order, workflow
  status and schedule.
- **`AnnouncementAttachment`** (`announcement_attachments`).
- Enums `SiteDocumentKind`, `WebPageSection`, `BannerImageVariant`.

```mermaid
erDiagram
  gram_panchayats ||--o{ site_documents : "configures"
  site_documents |o--o{ site_documents : "basedOn"
  gram_panchayats ||--o{ web_pages : "owns"
  media_assets |o--o{ web_pages : "cover"
  media_assets |o--o{ announcements : "cover"
  announcements ||--o{ announcement_attachments : "files"
  files ||--o{ announcement_attachments : ""
  web_pages |o--o{ banners : "link"
  banners ||--o{ banner_images : "per language + variant"
```

### 2.3 Data migration (part 1)

- Slugs for existing Panchayat notices, events, albums and all works are set to the row id (valid, unique, keeps old
  links working).
- `announcements.attachmentFileId` → first `announcement_attachments` row (D6).
- `banner_images` unique key `(bannerId, languageTag)` becomes `(bannerId, languageTag, variant)`; existing images
  become `DESKTOP`.
- Nothing is dropped or rewritten in place.

---

## 3. What each public page reads

All reads go through the public API (§9); the public site has no database access and no hard-coded content.
Today's `web/apps/public/src/lib/navigation.ts` and the placeholder `[section]` pages are replaced in C4.

| Public page | Source |
|---|---|
| Header, menu, footer, language switch | `SETTINGS`, `NAVIGATION`, `FOOTER` (published versions) |
| Home | `HOMEPAGE` sections → banners (HOME_CAROUSEL), pinned + latest notices, upcoming / featured events, works in progress, latest albums, schemes, members, profile summary, census figures, important links |
| About the village (and sub-pages) | `GramPanchayat` profile + `web_pages` section ABOUT |
| Members | `panchayat_functionaries` (active, ordered; contact only with consent flags) |
| Notices / notice | `announcements` (Panchayat scope + state / district / taluka notices that cover it) + attachments |
| Events / event | `events` + linked albums |
| Gallery / album | `albums`, `album_items`, `media_assets` |
| Works / work | `projects`, published `project_photos`, published progress updates, optional published spending |
| Schemes / scheme | `schemes` (central + Gujarat + this Panchayat) |
| Downloads | `documents` + current `document_files` |
| Citizen services, information pages | `web_pages` SERVICES / INFORMATION |
| Contact | profile (address, phone, e-mail, hours, location link) + `web_pages` CONTACT |
| Finance (existing) | stage 7 public finance API, unchanged |

"Public" always means: Panchayat `isActive`; row `PUBLISHED`; not deleted; `publishAt` is null or in the past;
`expiresAt` is null or in the future; and every file is CLEAN.

---

## 4. Rules enforced by the database (migration part 2)

| § | Rule | Objects |
|---|---|---|
| 1 | Rich-text envelope: `{lang: {type:"doc", content:[…]}}`, ≤ 512 KiB; SEO object shape; registered languages inside SEO | `rich_text_is_valid()`, `seo_is_valid()`, `enforce_registered_seo_languages()` |
| 2 | LocalizedText CHECKs on new columns; the per-table language triggers of v0.2 are **re-created with the full column list** (announcements, events, projects, functionaries); new triggers for `web_pages`, `announcement_attachments` | `*_l10n_check`, `*_rich_check`, `*_l10n_languages` |
| 3 | Slug format; slug required to publish a Panchayat row; platform / state rows have none; unique per Panchayat among non-deleted rows (part 1 indexes) | `*_slug_check`, `*_slug_required_check`, `*_slug_scope_check`, `*_slug_key` |
| 4 | POSTED is finance-only on the new tables; publication time present; page schedule order; no empty published page | `*_content_status_not_posted_check`, `*_published_at_check`, `web_pages_schedule_check`, `web_pages_body_published_check` |
| 5 | Site documents: version > 0; `data` is an object ≤ 256 KiB; lineage (same Panchayat and kind, older, published); **published versions frozen and never deleted** | `site_documents_*_check`, `site_documents_lineage`, `site_documents_freeze` |
| 6.1 | Cover images: an IMAGE asset, not deleted, from the platform, the row's state or its own Panchayat | `content_cover_asset_check()` on announcements, web_pages |
| 6.2 | Notice attachments: file from the same Panchayat; **a published notice only has CLEAN + PUBLIC files** (checked on attach and on publish); the deprecated column is covered by the v0.2 CLEAN rule | `announcement_attachments_check`, `announcements_publish_attachments`, `announcements_clean_files` |
| 6.3 | Banners: at most one link target (now including pages); page link in the same Panchayat; overlay 0–80 %; focal point 0–100 % | `banners_link_check` (re-created), `banners_web_page_owner`, `banners_overlay_check`, `banner_images_focal_check` |
| 6.4–6.5 | Event registration link is https; a public e-mail requires an e-mail | `events_registration_url_check`, `panchayat_functionaries_email_public_check` |
| 7 | Permissions `website.settings.manage` / `website.settings.publish` and role defaults (§6.3); existing RBAC guards apply (AUDITOR read-only, etc.) | `permissions`, `role_permissions` |
| 8 | Workflow policy defaults (A3, D1) | `workflow_policies` |
| 9 | Hash-chained audit of every change to `site_documents`, `web_pages`, `announcements`, `announcement_attachments`, `events`, `albums`, `album_items`, `banners`, `banner_images`, `media_assets`, `projects` | `rbac_audit()` triggers |

Kept in the API (they cannot be expressed in SQL without duplicating the API's validation): the TipTap allow-list, the
per-kind JSON schemas of site documents, references to assets and pages inside site documents (§5), and "a cover or
banner asset is shown only if it is itself PUBLISHED and CLEAN".

---

## 5. Site configuration documents (`site_documents.data`)

Each document is validated by a Zod schema shared by the API and the admin app
(`web/packages/validation`, mirrored in the API DTOs). Unknown keys are rejected. `L` = LocalizedText,
`Link` = `{type:"route", route}` | `{type:"page", pageId}` | `{type:"item", contentType, id}` | `{type:"url", url}`
(https only, no credentials, ≤ 1000 characters). Built-in routes: `home`, `about`, `members`, `notices`, `events`,
`gallery`, `works`, `schemes`, `downloads`, `services`, `finance`, `contact`.

| Kind | Shape (limits) |
|---|---|
| `SETTINGS` | `siteName: L` (required) · `tagline?: L` · `logoAssetId?` · `faviconAssetId?` · `defaultLanguage` (enabled language) · `languages[]` (≥ 1, includes the default) · `socialLinks[] ≤ 8 {platform: facebook\|youtube\|instagram\|x\|whatsapp, url}` · `location?: {mapUrl?}` (hosts: google.com/maps, maps.app.goo.gl, openstreetmap.org) · `theme: {primary}` (one of a fixed accessible palette) · `noticeBar?: {text: L, link?: Link, until?}` |
| `NAVIGATION` | `items[] ≤ 8 {id, label: L, link: Link, children[] ≤ 12 {id, label, link}}` (two levels) |
| `HOMEPAGE` | `sections[]`, each type at most once: `HERO`, `NOTICES`, `EVENTS`, `WORKS`, `GALLERY`, `SCHEMES`, `MEMBERS`, `ABOUT`, `STATS`, `QUICK_LINKS`, `CONTACT`; `{type, visible, title?: L, limit? 1–12}` |
| `FOOTER` | `columns[] ≤ 4 {title: L, links[] ≤ 10 {label: L, link}}` · `text?: L` · `showContact: boolean` |
| `IMPORTANT_LINKS` | `links[] ≤ 30 {id, label: L, url, description?: L}` |
| `SEO_DEFAULTS` | `titleTemplate: L` (each value contains `%s`) · `description: L` · `shareImageAssetId?` |

On publish, the API checks that every referenced asset is a published, CLEAN image of this Panchayat (or the state or
platform), and that every linked page or item exists and belongs to the Panchayat. A link to something that is later
unpublished is hidden by the renderer and reported on the admin dashboard as a broken link; it is never shown.

A Panchayat with no published `SETTINGS` gets a neutral site (its name from `gram_panchayats.name`, the default
sections, no invented text); C1's setup screen creates the first drafts.

---

## 6. Workflow, statuses and permissions

### 6.1 Brief statuses → stored state (no new enum values)

| Shown in admin | Stored |
|---|---|
| Draft | `DRAFT` (last action not REJECTED) |
| Rejected (with comment) | `DRAFT`, last `verification_records.action = REJECTED` |
| Pending review | `SUBMITTED` (or `VERIFIED` where a policy needs verification) |
| Approved | `APPROVED` |
| Scheduled | `PUBLISHED`, `publishAt > now()` |
| Published | `PUBLISHED`, live by the §3 rule |
| Expired | `PUBLISHED`, `expiresAt ≤ now()` |
| Unpublished | `APPROVED`, last action `UNPUBLISHED` |
| Archived | `ARCHIVED` |

Times are stored in UTC and entered and shown in **Asia/Kolkata**. Scheduling exists where the table has
`publishAt` / `expiresAt` (notices, events, albums, banners, assets, pages); works, schemes and documents are published
immediately.

### 6.2 Transitions (one service for all content types, as finance's `workflow.service.ts`)

| Action | From → to | Permission (content type → key) | Notes |
|---|---|---|---|
| submit | DRAFT → SUBMITTED | create key | |
| verify | SUBMITTED → VERIFIED | `content.verify` | only when the policy sets `verificationLevel` |
| approve | SUBMITTED / VERIFIED → APPROVED | `content.approve` | not the submitter (DB trigger) |
| reject | SUBMITTED / VERIFIED / APPROVED → DRAFT | `content.approve` | comment required |
| publish | APPROVED → PUBLISHED; **self-publish types also DRAFT / SUBMITTED → PUBLISHED** | publish key | sets `publishedAt`; optional `publishAt` / `expiresAt` |
| unpublish | PUBLISHED → APPROVED | publish key | comment required |
| archive | APPROVED / PUBLISHED → ARCHIVED | publish key | |

Content type → (create key, publish key): notices `announcements.manage` / `announcements.publish`; works
`projects.manage` / `projects.publish`; events, albums, assets, banners `media.manage` / `media.publish`; pages
`content.create` / `content.publish`; site documents `website.settings.manage` / `website.settings.publish`. Each step
writes a `verification_records` row with the snapshot hash, inside the same transaction as the change (`withActor`).
Every permission is checked against the row's Panchayat scope (`access.assertPanchayat`), as in finance.

### 6.3 Role defaults after v0.5 (platform rows; states may override)

| Role | Website rights (new in bold) |
|---|---|
| PANCHAYAT_ADMIN | everything below, **website.settings.manage + publish** |
| TALATI | notices, works, pages: create, verify, publish; **website.settings.manage + publish** |
| SARPANCH / UP_SARPANCH | approve (`content.approve`); notices and works manage |
| CONTENT_MANAGER | create / submit content; media manage; **media.publish** (D2); **website.settings.manage** |
| OPERATOR | create / submit content; media manage |
| AUDITOR | read unpublished, audit (read-only) |
| SUPER_ADMIN, STATE_ADMIN | **both new keys** |

---

## 7. Rich text

- **Editor (admin only):** TipTap with only these extensions: paragraph, heading (h2–h4), bold, italic, underline,
  bullet / ordered list, blockquote, horizontal rule, hard break, link, table (no merged cells), and image (a media-asset
  id, not a URL). No HTML import (pasted HTML is converted to the allowed nodes), no colours, no fonts, no embeds, no code
  blocks.
- **API validation:** a Zod schema of the same node and mark tree. Links: `https:`, `mailto:`, `tel:` or an internal
  path; `rel="noopener noreferrer nofollow"` and `target="_blank"` for external links are added by the renderer. Image
  nodes must reference a published, CLEAN image asset of the same scope. Limits: depth ≤ 12, ≤ 5,000 nodes, ≤ 512 KiB
  (also the DB limit).
- **Renderer:** our own React renderer in a shared package (used by the public site and by admin preview), mapping each
  node to a fixed element. There is **no `dangerouslySetInnerHTML`**, so there is nothing to sanitise and the CSP stays
  nonce-only.
- **Plain text (D3):** the API derives `body` / `description` from the rich text (block-aware, links as text, ≤ 20,000
  characters) on every save.

---

## 8. Files: storage, checks, images, serving

> **Already built for profile photos (migration `20261216000000_user_profile`):** the `ObjectStorage` interface with
> the local driver (`src/infrastructure/storage/`), image checks and `sharp` re-encoding (`src/modules/files/image-checks.ts`),
> `FILE_SCANNER=basic` (refused in production; unset there, uploads answer 503), and private serving through each
> site's session endpoint. C1 extends these for CMS files instead of adding new ones.

### 8.1 Upload (C1)

`POST /api/v1/admin/files` (multipart, one file; the API decides visibility). Limits per kind:

| Kind | Types (sniffed from bytes, never from the name or the browser's type) | Max |
|---|---|---|
| Image | JPEG, PNG, WebP (no SVG, no GIF animation) | 15 MB, ≤ 40 MP |
| Document | PDF | 25 MB |
| Video | MP4 (H.264/AAC), WebM | 100 MB (A5) |

Steps: stream to a temporary file with a size cap → sniff → SHA-256 → type checks. Images are decoded and
**re-encoded with `sharp`**: EXIF/XMP is removed and orientation applied. For work photos only, the GPS position and
time are first copied into `files.metadata` and the project-photo columns (public figures by design). PDFs that
contain `/JavaScript`, `/JS`, `/OpenAction`, `/AA`, `/Launch`, `/EmbeddedFile`, `/RichMedia` or `/XFA`, or that are
encrypted, are refused. Then the file is stored under a random key and a `files` row is created (`PENDING_SCAN`).

### 8.2 Scanning

A BullMQ job runs the configured scanner (`basic` = the checks above recorded as a scan; `clamav` = clamd over a
socket). It sets `CLEAN`, `QUARANTINED` (forced PRIVATE by the DB) or `SCAN_FAILED` (retried), and records the result
in `file_scan_events` through `app.scan_engine`. **Production configuration refuses `basic`** (A2).

### 8.3 Image renditions

After CLEAN, the media worker writes `optimizedFileId` (WebP, longest side 1600 px) and `thumbnailFileId` (WebP,
480 px), both also CLEAN. The original is kept unchanged, as the v0.2 media rules require. Banner images get a crop
centred on the focal point.

### 8.4 Serving

- **Storage:** `STORAGE_DRIVER=local` (dev, `STORAGE_LOCAL_DIR`) now; an S3-compatible driver later, behind the same
  interface (§14).
- **Public:** `GET /api/v1/public/files/{id}/{original|optimized|thumbnail}` answers only for CLEAN files that are
  used by something currently public. It sends `ETag`, `Cache-Control: public, max-age=300`,
  `X-Content-Type-Options: nosniff`, the stored MIME type (never sniffed), and `Content-Disposition: attachment` for
  PDFs and `inline` for images and video. Range requests are supported for video.
- The public site proxies `/media/*` to that endpoint, so images come from its own origin and the CSP `img-src 'self'`
  stays as it is.
- **Admin:** private and unpublished files go through the admin BFF with a session check (`files.read-private` or the
  owning module's permission). Previews use the same path.
- **External videos (A5):** shown as a poster (the asset's own thumbnail if uploaded, otherwise a neutral placeholder)
  plus a "Play on YouTube / Vimeo" link that opens the video. Nothing loads from YouTube or Vimeo until clicked. An
  in-page player would need `frame-src https://www.youtube-nocookie.com https://player.vimeo.com` and is left out
  unless you ask for it.

---

## 9. API contract

Paths follow the existing style (`/api/v1/public/panchayats/:gramPanchayatId/finance`).

**Public** (no auth, rate-limited, cached, Panchayat must be active):

```
GET /public/panchayats/by-slug/{slug}                → { id, name, slug, languages, cacheVersion }
GET /public/panchayats/{id}/site                     → published SETTINGS + NAVIGATION + FOOTER + IMPORTANT_LINKS + SEO_DEFAULTS
GET /public/panchayats/{id}/home                     → HOMEPAGE sections, each already filled with its items
GET /public/panchayats/{id}/profile                  → profile, census figures, location link
GET /public/panchayats/{id}/members
GET /public/panchayats/{id}/notices?cursor&category&lang     /notices/{slug}
GET /public/panchayats/{id}/events?from&to&cursor            /events/{slug}
GET /public/panchayats/{id}/albums?category&cursor           /albums/{slug}
GET /public/panchayats/{id}/works?status&year&cursor         /works/{slug}
GET /public/panchayats/{id}/schemes?sector&level             /schemes/{code}
GET /public/panchayats/{id}/documents?category&cursor        /documents/{id}
GET /public/panchayats/{id}/pages?section                    /pages/{section}/{slug}
GET /public/panchayats/{id}/search?q                          (titles and plain text; pg_trgm)
GET /public/panchayats/{id}/sitemap                           (URLs + last-modified, for the site's sitemap.xml)
GET /public/files/{id}/{variant}
```

Responses carry every language present (`LocalizedText` as stored) plus `availableLanguages`. The site chooses the
language: the `gp_lang` cookie first, then `SETTINGS.defaultLanguage`, then any available language, marked with
`lang` so screen readers switch voice. Missing translations are never machine-filled.

Public responses never include: `createdBy`, workflow fields, verification comments, private files, phone or e-mail
numbers without consent, contractor names or spending unless switched on (D7), or unpublished linked items.
"Verified by … on …" comes from `verification_records`, showing only the role and the date.

**Admin** (`/api/v1/admin/website/...`, staff session, permission + Panchayat scope on every call):

- CRUD for notices, attachments, events, albums and items, assets, banners and images, works (website fields only;
  the existing project and finance fields keep their owners), pages, functionaries and profile.
- `POST …/{type}/{id}/workflow/{action}`.
- Site documents: get draft, save draft (optimistic `updatedAt`), submit, approve, publish, history, copy old version
  to draft.
- `POST …/reorder` (ids in order).
- `GET …/{type}/{id}/preview`.
- Approvals inbox (`SUBMITTED` / `VERIFIED` items the caller may act on).
- Schedule calendar.
- Audit view (existing `audit.read`).
- Uploads (§8).

Errors use the existing `AppException` codes plus `SLUG_TAKEN`, `STALE_VERSION`, `FILE_NOT_CLEAN`,
`FILE_TYPE_REFUSED`, `CONTENT_INVALID` (with field paths).

---

## 10. Caching, publishing and scheduling

- Redis key `cms:ver:{gramPanchayatId}` (integer). Every publish, unpublish, archive, published-row edit,
  site-document publish, and file status change of a used file runs `INCR` **after commit**.
- Public API responses are cached in Redis under `cms:{gp}:{ver}:{route}:{query}` (TTL 10 min) and sent with
  `ETag = "{ver}-{hash}"`. A bump makes every old entry unreachable, so no pattern deletes are needed.
- The public site renders every request (as today, `await connection()`). It asks the API with `If-None-Match`, so a
  change is visible on the next page view.
- **Scheduler:** a BullMQ repeatable job every minute. It finds Panchayats with a `publishAt` or `expiresAt` in
  `(lastRun, now]` (indexed columns) and bumps their version, then sends push notifications for notices with
  `sendPush` whose `publishAt` has arrived (existing notification module, `pushSentAt` prevents duplicates). The last
  run time is stored in Redis. A missed minute is caught up by the next run, because the window starts at `lastRun`.
- Without Redis the API still answers from the database (cache misses only); readiness already reports Redis.

---

## 11. Admin preview

The rendering components live in one shared package (`web/packages/site-ui`: layout, sections, rich-text renderer,
cards), used by the public site and the admin app. Admin preview renders an unsaved or unpublished item with those
components **inside the admin app**, with data from the admin API (`content.read-unpublished`), under the admin CSP and
with `noindex`. Unpublished content is never served on the public origin, and no preview tokens or secret links exist.

---

## 12. Security and privacy (checklist for C7)

- Authorization is always in the API (permission + Panchayat scope + DB tenant FKs); admin route guards are
  convenience only.
- Only published, active, non-expired rows and CLEAN files are served (DB triggers + API filters + file endpoint
  rule).
- No HTML is stored or rendered from user content (§7).
- Uploads are sniffed, re-encoded, PDF-checked and scanned (ClamAV in production). There is no SVG, and every file is
  served with `nosniff` and an explicit `Content-Disposition`.
- Personal data: member phone and e-mail only with consent flags; no citizen data on the website; EXIF removed; the
  functionary and profile audit is written by the API with phone and e-mail masked (the DB-level audit triggers
  deliberately exclude those tables).
- Links: https only; `javascript:` and `data:` refused by the schema; `rel` set by the renderer.
- CSP unchanged (nonce, `img-src 'self'`), no third-party scripts, no analytics, no external fonts (already
  self-hosted).
- Rate limits on public endpoints (existing throttler); the search query is ≤ 100 characters and parameterized.
- Secrets stay server-side; the public site gets the Panchayat slug from a server-only env value
  (`PUBLIC_SITE_PANCHAYAT_SLUG`, not `NEXT_PUBLIC_*`).

## 13. Mobile app compatibility

Only additions: new nullable or defaulted columns and new tables. Existing columns keep their meaning, `body` /
`description` stay filled (D3), and no endpoint the app uses changes. The deprecated attachment column stays (D6).

## 14. Items needing real data or a decision from you (nothing will be invented)

1. **Content** from the Panchayat: logo, approved name spelling (Gujarati and English), about text, office details,
   members (with consent for any phone or e-mail), the first notices, photos. The site stays neutral until these are
   entered (§5).
2. Who holds which role at Daran (PANCHAYAT_ADMIN, TALATI, SARPANCH, CONTENT_MANAGER, OPERATOR); the accounts are
   created by an administrator through the existing staff flow.
3. Production hosting for ClamAV, object storage (S3-compatible bucket and region, or a server disk with backups), and
   the public domain name. None of these are needed for local development.
4. D1–D8 above, especially **D5** (adds one table if approved as recommended).

---

## 15. Test-database run (2026-12-08)

Run only on embedded PostgreSQL started by `scripts/local-services.mjs` (temporary data directory, deleted afterwards).
No real or shared database was used. Script: a scratch runner (not committed) that does the following:

| Step | Result |
|---|---|
| `prisma validate` on `docs/cms-review/schema` | passed |
| A. Upgrade path: v0.1 migration → `v01-sample-data.sql` → v0.2, v0.3, v0.4 migrations → `cms-v05-pre-upgrade.sql` → part 1 → part 2 | applied without error |
| A. `cms-v05-checks.sql` | **74 / 74 assertions passed**: backfill and preservation (slugs, attachment copy, unchanged text), permissions and role defaults, workflow defaults, rich text, re-created language triggers (old and new columns), SEO, slugs (format, uniqueness, soft-delete reuse, scope), site documents (open / published uniqueness, freeze, no delete, lineage, archive-then-publish), pages, covers, attachments (owner, private, unscanned, publish-after-scan), legacy attachment rule, banners, events, functionaries, audit rows with actor, audit chain intact |
| B. Fresh database: `prisma migrate deploy` with the 7 existing migrations + the 2 drafts | 9 applied |
| B. Drift: `prisma migrate diff --from-config-datasource --to-schema docs/cms-review/schema --exit-code` | **no difference** |

Correction found by the run: the "one open version" index first used an `IN (…)` predicate, which PostgreSQL stores as
`= ANY (ARRAY[…])`, so Prisma reported drift. The predicate is now `"publishedAt" IS NULL`, and the CHECK
`site_documents_published_at_check` makes that equivalent to "status DRAFT…APPROVED" (an extra assertion covers it).

Not yet run (C1): the full `npm run verify` with the migration installed, and the new assertions inside
`test/db/migration.e2e-spec.ts`.

## 16. Stages after approval

| Stage | Delivers |
|---|---|
| C1 | Install the migration (copy the drafts into `prisma/migrations/`, schema into `prisma/schema/`); storage driver, upload endpoint, file checks, `sharp`, scan job (basic + ClamAV), file serving; Panchayat setup screen (profile, first site documents); DB fixtures in the e2e suite; `npm run verify` |
| C2 | Shared workflow service for content, cache versioning, scheduler; notices + attachments and events APIs (admin + public) |
| C3 | Albums, assets, banners, works (website fields), pages, functionaries, schemes and documents (public), site documents, SEO, sitemap, search |
| C4 | Public website on the API (`site-ui` package, every page in §3, language handling, no hard-coded content) |
| C5 | Admin CMS framework; settings, navigation, homepage, footer, links, banners screens |
| C6 | Remaining admin modules, approvals inbox, schedule, audit view, preview |
| C7 | Tests (API, DB, browser), security review against §12, mobile checks, final report |
