-- DRAFT for review: NOT applied, NOT in prisma/migrations. Target: 20261220000001_cms_rules/migration.sql
-- =============================================================================
-- v0.5 public website CMS, part 2 of 2: rules, permissions, workflow defaults, audit.
--
-- Prisma does not introspect CHECKs, triggers or functions, so none of this causes schema drift.
-- Section numbers match DESIGN.md §4.
-- =============================================================================

-- ===== 1. Shared validators ====================================================

-- Rich text: { "<lang>": { "type": "doc", "content": [ ... ] } }, at most 512 KiB in total.
-- Node and mark allow-lists are enforced by the API (and again by the renderer); the database only
-- guarantees the envelope, so a bad write can never make a public page fail to parse.
CREATE FUNCTION rich_text_is_valid(j jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT j IS NULL OR (
    jsonb_typeof(j) = 'object'
    AND octet_length(j::text) <= 524288
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(j) e
       WHERE e.key !~ '^[a-z]{2,3}$'
          OR jsonb_typeof(e.value) <> 'object'
          OR e.value ->> 'type' IS DISTINCT FROM 'doc'
          OR jsonb_typeof(e.value -> 'content') IS DISTINCT FROM 'array'))
$$;

-- SEO overrides: { title?: LocalizedText, description?: LocalizedText, imageAssetId?: uuid, noIndex?: boolean }.
CREATE FUNCTION seo_is_valid(j jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT j IS NULL OR (
    jsonb_typeof(j) = 'object'
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(j) k WHERE k NOT IN ('title', 'description', 'imageAssetId', 'noIndex'))
    AND (j -> 'title' IS NULL OR (localized_text_is_valid(j -> 'title') AND j -> 'title' <> '{}'::jsonb))
    AND (j -> 'description' IS NULL OR (localized_text_is_valid(j -> 'description') AND j -> 'description' <> '{}'::jsonb))
    AND (j -> 'imageAssetId' IS NULL OR (j ->> 'imageAssetId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    AND (j -> 'noIndex' IS NULL OR jsonb_typeof(j -> 'noIndex') = 'boolean'))
$$;

-- Registered languages inside seo.title / seo.description (enforce_registered_languages() only looks at
-- top-level columns).
CREATE FUNCTION enforce_registered_seo_languages() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bad text;
BEGIN
  SELECT k INTO bad
    FROM (SELECT jsonb_object_keys(NEW.seo -> 'title') AS k WHERE jsonb_typeof(NEW.seo -> 'title') = 'object'
          UNION ALL
          SELECT jsonb_object_keys(NEW.seo -> 'description') WHERE jsonb_typeof(NEW.seo -> 'description') = 'object') x
   WHERE NOT EXISTS (SELECT 1 FROM languages l WHERE l.code = x.k) LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Unregistered language "%" in %.seo', bad, TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ===== 2. Localized and rich text ================================================

-- New tables.
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_title_l10n_check" CHECK (localized_text_is_valid("title"));
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_title_nonempty_check" CHECK ("title" <> '{}'::jsonb);
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_summary_l10n_check" CHECK (localized_text_is_valid("summary"));
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_body_rich_check" CHECK (rich_text_is_valid("body"));
CREATE TRIGGER "web_pages_l10n_languages" BEFORE INSERT OR UPDATE ON "web_pages"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('title', 'summary', 'body');

ALTER TABLE "announcement_attachments" ADD CONSTRAINT "announcement_attachments_title_l10n_check" CHECK (localized_text_is_valid("title"));
CREATE TRIGGER "announcement_attachments_l10n_languages" BEFORE INSERT OR UPDATE ON "announcement_attachments"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('title');

-- New columns on existing tables. The v0.2 per-table language trigger lists every translatable column,
-- so it is re-created with the new ones added (same name, same function).
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_bodyRich_rich_check" CHECK (rich_text_is_valid("bodyRich"));
DROP TRIGGER "announcements_l10n_languages" ON "announcements";
CREATE TRIGGER "announcements_l10n_languages" BEFORE INSERT OR UPDATE ON "announcements"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('title', 'body', 'bodyRich');

ALTER TABLE "events" ADD CONSTRAINT "events_descriptionRich_rich_check" CHECK (rich_text_is_valid("descriptionRich"));
DROP TRIGGER "events_l10n_languages" ON "events";
CREATE TRIGGER "events_l10n_languages" BEFORE INSERT OR UPDATE ON "events"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('title', 'description', 'venue', 'descriptionRich');

ALTER TABLE "projects" ADD CONSTRAINT "projects_descriptionRich_rich_check" CHECK (rich_text_is_valid("descriptionRich"));
DROP TRIGGER "projects_l10n_languages" ON "projects";
CREATE TRIGGER "projects_l10n_languages" BEFORE INSERT OR UPDATE ON "projects"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('title', 'description', 'locationText', 'descriptionRich');

ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_bio_l10n_check" CHECK (localized_text_is_valid("bio"));
DROP TRIGGER "panchayat_functionaries_l10n_languages" ON "panchayat_functionaries";
CREATE TRIGGER "panchayat_functionaries_l10n_languages" BEFORE INSERT OR UPDATE ON "panchayat_functionaries"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('name', 'designationTitle', 'bio');

-- SEO overrides.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['web_pages', 'announcements', 'events', 'albums', 'projects'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (seo_is_valid("seo"))', t, t || '_seo_check');
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF "seo" ON %I FOR EACH ROW EXECUTE FUNCTION enforce_registered_seo_languages()',
                   t || '_seo_languages', t);
  END LOOP;
END $$;

-- ===== 3. Slugs ==================================================================

-- ASCII lower-case words joined by single dashes, 1-120 characters. Uniqueness per Panchayat among
-- non-deleted rows is the partial unique index of part 1. Panchayat rows need a slug to be published;
-- platform / state rows (no Panchayat website of their own) are addressed by id.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['web_pages', 'announcements', 'events', 'albums', 'projects'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("slug" ~ ''^[a-z0-9]+(-[a-z0-9]+)*$'')', t, t || '_slug_check');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['announcements', 'events', 'albums'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("slug" IS NOT NULL OR "contentStatus" <> ''PUBLISHED'' OR "scopeLevel" <> ''PANCHAYAT'')',
                   t, t || '_slug_required_check');
  END LOOP;
END $$;
ALTER TABLE "projects" ADD CONSTRAINT "projects_slug_required_check" CHECK ("slug" IS NOT NULL OR "contentStatus" <> 'PUBLISHED');
-- A slug belongs to the Panchayat website: platform / state rows have none.
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_slug_scope_check" CHECK ("slug" IS NULL OR "scopeLevel" = 'PANCHAYAT');
ALTER TABLE "events" ADD CONSTRAINT "events_slug_scope_check" CHECK ("slug" IS NULL OR "scopeLevel" = 'PANCHAYAT');
ALTER TABLE "albums" ADD CONSTRAINT "albums_slug_scope_check" CHECK ("slug" IS NULL OR "scopeLevel" = 'PANCHAYAT');

-- ===== 4. Workflow status ========================================================

-- POSTED is finance-only (v0.4 rule, applied by name to the tables that existed then).
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_content_status_not_posted_check" CHECK ("contentStatus" <> 'POSTED');
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_content_status_not_posted_check" CHECK ("contentStatus" <> 'POSTED');
-- Published rows carry their publication time.
-- site_documents: publishedAt is set exactly for published / archived versions. The "one open version"
-- index (part 1) uses "publishedAt" IS NULL as its predicate, which this CHECK makes equal to
-- "contentStatus" IN (DRAFT .. APPROVED) (an IN-list predicate would be reported as drift by Prisma).
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_published_at_check"
  CHECK (("contentStatus" IN ('PUBLISHED', 'ARCHIVED')) = ("publishedAt" IS NOT NULL));
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_published_at_check"
  CHECK ("contentStatus" <> 'PUBLISHED' OR "publishedAt" IS NOT NULL);
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_schedule_check"
  CHECK ("expiresAt" IS NULL OR "publishAt" IS NULL OR "expiresAt" > "publishAt");
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_body_published_check"
  CHECK ("contentStatus" <> 'PUBLISHED' OR "body" <> '{}'::jsonb);

-- ===== 5. Site configuration documents =========================================

ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_version_check" CHECK ("version" > 0);
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_data_check"
  CHECK (jsonb_typeof("data") = 'object' AND octet_length("data"::text) <= 262144);
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_based_on_check" CHECK ("basedOnId" IS DISTINCT FROM "id");

-- The version a draft started from: same Panchayat, same kind, older version, and one that was published.
CREATE FUNCTION site_documents_lineage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b site_documents%ROWTYPE;
BEGIN
  IF NEW."basedOnId" IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO b FROM site_documents WHERE id = NEW."basedOnId";
  IF b."gramPanchayatId" <> NEW."gramPanchayatId" OR b.kind <> NEW.kind OR b.version >= NEW.version
     OR b."contentStatus" NOT IN ('PUBLISHED', 'ARCHIVED') THEN
    RAISE EXCEPTION 'site_documents: version % must be based on an older published version of the same Panchayat and kind', NEW.version
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "site_documents_lineage" BEFORE INSERT OR UPDATE OF "basedOnId", "gramPanchayatId", "kind", "version" ON "site_documents"
  FOR EACH ROW EXECUTE FUNCTION site_documents_lineage();

-- Published versions are history: frozen, never deleted. Allowed changes: PUBLISHED -> ARCHIVED
-- (superseded or withdrawn) and nothing at all once ARCHIVED. Open versions (DRAFT..APPROVED) may be
-- edited and discarded (deleted).
CREATE FUNCTION site_documents_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."contentStatus" NOT IN ('PUBLISHED', 'ARCHIVED') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Published site configuration (version %) cannot be deleted', OLD.version USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."contentStatus" = 'PUBLISHED' AND NEW."contentStatus" = 'ARCHIVED'
     AND (NEW.data, NEW.version, NEW.kind, NEW."gramPanchayatId", NEW."basedOnId", NEW."publishedAt", NEW."createdById")
         IS NOT DISTINCT FROM (OLD.data, OLD.version, OLD.kind, OLD."gramPanchayatId", OLD."basedOnId", OLD."publishedAt", OLD."createdById") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Site configuration version % is % and cannot be changed; create a new version', OLD.version, OLD."contentStatus"
    USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER "site_documents_freeze" BEFORE UPDATE OR DELETE ON "site_documents"
  FOR EACH ROW EXECUTE FUNCTION site_documents_freeze();

-- ===== 6. Media and files ======================================================

-- 6.1 Cover images (notices, pages): an IMAGE asset, not deleted, whose scope covers the row: the
-- platform, the row's state, or the row's own Panchayat. TG_ARGV[0]: asset column.
CREATE FUNCTION content_cover_asset_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  a media_assets%ROWTYPE;
  row_state uuid;
BEGIN
  IF rec ->> TG_ARGV[0] IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO a FROM media_assets WHERE id = (rec ->> TG_ARGV[0])::uuid;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key reports it
  IF a.kind <> 'IMAGE' OR a."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION '%.% must be an image that is not deleted', TG_TABLE_NAME, TG_ARGV[0] USING ERRCODE = 'check_violation';
  END IF;
  row_state := COALESCE((rec ->> 'stateId')::uuid,
                        (SELECT g."stateId" FROM gram_panchayats g WHERE g.id = (rec ->> 'gramPanchayatId')::uuid),
                        (SELECT t."stateId" FROM talukas t WHERE t.id = (rec ->> 'talukaId')::uuid),
                        (SELECT d."stateId" FROM districts d WHERE d.id = (rec ->> 'districtId')::uuid));
  IF NOT (a."scopeLevel" = 'NATIONAL'
          OR (a."scopeLevel" = 'STATE' AND a."stateId" = row_state)
          OR (a."scopeLevel" = 'PANCHAYAT' AND a."gramPanchayatId" = (rec ->> 'gramPanchayatId')::uuid)) THEN
    RAISE EXCEPTION '%.%: the image belongs to another Panchayat or state', TG_TABLE_NAME, TG_ARGV[0] USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "announcements_cover_asset" BEFORE INSERT OR UPDATE OF "coverAssetId", "gramPanchayatId", "stateId", "districtId", "talukaId" ON "announcements"
  FOR EACH ROW EXECUTE FUNCTION content_cover_asset_check('coverAssetId');
CREATE TRIGGER "web_pages_cover_asset" BEFORE INSERT OR UPDATE OF "coverAssetId", "gramPanchayatId" ON "web_pages"
  FOR EACH ROW EXECUTE FUNCTION content_cover_asset_check('coverAssetId');

-- 6.2 Notice attachments.
ALTER TABLE "announcement_attachments" ADD CONSTRAINT "announcement_attachments_language_check" CHECK ("languageTag" ~ '^[a-z]{2,3}$');
ALTER TABLE "announcement_attachments" ADD CONSTRAINT "announcement_attachments_order_check" CHECK ("displayOrder" >= 0);
CREATE TRIGGER "announcement_attachments_language_tag" BEFORE INSERT OR UPDATE OF "languageTag" ON "announcement_attachments"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_language_tag('languageTag');

-- The file must belong to the notice's Panchayat (or be an unowned platform / state file), and while
-- the notice is PUBLISHED it must be CLEAN, PUBLIC and not deleted.
CREATE FUNCTION announcement_attachments_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n announcements%ROWTYPE;
  f files%ROWTYPE;
BEGIN
  SELECT * INTO n FROM announcements WHERE id = NEW."announcementId";
  SELECT * INTO f FROM files WHERE id = NEW."fileId";
  IF n.id IS NULL OR f.id IS NULL THEN RETURN NEW; END IF; -- the foreign keys report it
  IF f."gramPanchayatId" IS NOT NULL AND f."gramPanchayatId" IS DISTINCT FROM n."gramPanchayatId" THEN
    RAISE EXCEPTION 'Notice attachment uses a file of another Panchayat' USING ERRCODE = 'check_violation';
  END IF;
  IF n."contentStatus" = 'PUBLISHED' AND (f."scanStatus" <> 'CLEAN' OR f.visibility <> 'PUBLIC' OR f."deletedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'announcement_attachments: file % is %/% and cannot be attached to a published notice', f.id, f."scanStatus", f.visibility
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "announcement_attachments_check" BEFORE INSERT OR UPDATE ON "announcement_attachments"
  FOR EACH ROW EXECUTE FUNCTION announcement_attachments_check();

-- Publishing a notice: the deprecated single attachment (v0.2 rule, TG_ARGV) and every listed attachment
-- must be CLEAN; listed attachments must also be PUBLIC.
CREATE TRIGGER "announcements_clean_files" BEFORE INSERT OR UPDATE ON "announcements"
  FOR EACH ROW EXECUTE FUNCTION require_clean_files_when_published('attachmentFileId');
CREATE FUNCTION announcements_publish_attachments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bad uuid;
BEGIN
  IF NEW."contentStatus" <> 'PUBLISHED' OR OLD."contentStatus" = 'PUBLISHED' THEN RETURN NEW; END IF;
  SELECT f.id INTO bad FROM announcement_attachments a JOIN files f ON f.id = a."fileId"
   WHERE a."announcementId" = NEW.id AND (f."scanStatus" <> 'CLEAN' OR f.visibility <> 'PUBLIC' OR f."deletedAt" IS NOT NULL)
   LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'announcements: attachment file % has not passed scanning or is not public; the notice cannot be published', bad
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "announcements_publish_attachments" BEFORE UPDATE OF "contentStatus" ON "announcements"
  FOR EACH ROW EXECUTE FUNCTION announcements_publish_attachments();

-- 6.3 Banners: the link CHECK of v0.2 is replaced to count the new page link; a page link must be a
-- page of the banner's own Panchayat.
ALTER TABLE "banners" DROP CONSTRAINT "banners_link_check";
ALTER TABLE "banners" ADD CONSTRAINT "banners_link_check" CHECK (
  num_nonnulls("linkUrl", "announcementId", "projectId", "schemeId", "eventId", "albumId", "documentId", "webPageId") <= 1 AND
  ("linkUrl" IS NULL OR "linkUrl" ~ '^https://[^\s]+$'));
ALTER TABLE "banners" ADD CONSTRAINT "banners_overlay_check" CHECK ("overlayOpacity" BETWEEN 0 AND 80);
CREATE FUNCTION banners_web_page_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."webPageId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM web_pages p WHERE p.id = NEW."webPageId" AND p."gramPanchayatId" = NEW."gramPanchayatId") THEN
    RAISE EXCEPTION 'banners.webPageId must be a page of the banner''s own Panchayat' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "banners_web_page_owner" BEFORE INSERT OR UPDATE OF "webPageId", "gramPanchayatId" ON "banners"
  FOR EACH ROW EXECUTE FUNCTION banners_web_page_owner();
ALTER TABLE "banner_images" ADD CONSTRAINT "banner_images_focal_check" CHECK ("focalX" BETWEEN 0 AND 100 AND "focalY" BETWEEN 0 AND 100);

-- 6.4 Events.
ALTER TABLE "events" ADD CONSTRAINT "events_registration_url_check" CHECK ("registrationUrl" IS NULL OR "registrationUrl" ~ '^https://[^\s]+$');

-- 6.5 Functionaries: a public e-mail needs an e-mail (the v0.1 phone flag has no such rule; the API
-- treats isPhonePublic without a phone as "nothing to show").
ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_email_public_check"
  CHECK (NOT "isEmailPublic" OR "email" IS NOT NULL);

-- ===== 7. Permissions and default role permissions ===============================
-- Content types reuse the existing permissions (DESIGN.md §6): notices announcements.*, works projects.*,
-- events / albums / banners / assets media.*, pages content.*. Only site configuration is new.
INSERT INTO "permissions" ("key", "description", "isAdministrative", "isReadOnly", "updatedAt") VALUES
  ('website.settings.manage',  '{"en":"Edit website settings, menus, homepage and footer (drafts)","gu":"વેબસાઇટ સેટિંગ્સ, મેનૂ, હોમપેજ અને ફૂટર સંપાદિત કરો (ડ્રાફ્ટ)"}', false, false, now()),
  ('website.settings.publish', '{"en":"Publish approved website settings","gu":"મંજૂર વેબસાઇટ સેટિંગ્સ પ્રકાશિત કરો"}', false, false, now());

INSERT INTO "role_permissions" ("id", "role", "permissionKey", "updatedAt")
SELECT gen_random_uuid(), d.role::"Role", d.key, now()
FROM (
  SELECT r AS role, k AS key FROM unnest(ARRAY['SUPER_ADMIN', 'STATE_ADMIN', 'PANCHAYAT_ADMIN', 'TALATI']) r,
         unnest(ARRAY['website.settings.manage', 'website.settings.publish']) k
  UNION ALL SELECT 'CONTENT_MANAGER', 'website.settings.manage'
  -- Decision 3 (self-publish for galleries and banners): the content manager publishes media directly.
  UNION ALL SELECT 'CONTENT_MANAGER', 'media.publish'
) d
WHERE NOT EXISTS (SELECT 1 FROM role_permissions x
                   WHERE x.role = d.role::"Role" AND x."permissionKey" = d.key AND x."stateId" IS NULL);

-- ===== 8. Workflow policy defaults (decision 3) ==================================
-- Platform rows (stateId NULL); a state may add its own row. Maker-checker: notices, events, works,
-- pages and site configuration. Self-publish: albums, media assets, banners. Existing platform rows
-- (if an administrator already created one) are kept.
INSERT INTO "workflow_policies" ("id", "contentType", "requireApproval", "verificationLevel", "autoPublishOnApproval", "updatedAt")
SELECT gen_random_uuid(), p.type, p.approval, NULL, false, now()
FROM (VALUES ('announcement', true), ('event', true), ('project', true), ('web-page', true), ('site-document', true),
             ('album', false), ('media-asset', false), ('banner', false)) AS p(type, approval)
ON CONFLICT ("contentType") WHERE "stateId" IS NULL DO NOTHING;

-- ===== 9. Audit ==================================================================
-- Every change to website content goes to the hash-chained audit log (rbac_audit(): actor from
-- app.actor_id, request id, before / after). Functionaries and the Panchayat profile hold phone numbers
-- and e-mail addresses, so they are audited by the API with those fields masked instead (DESIGN.md §9).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['site_documents', 'web_pages', 'announcements', 'announcement_attachments', 'events',
                           'albums', 'album_items', 'banners', 'banner_images', 'media_assets', 'projects'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION rbac_audit()',
                   t || '_audit', t);
  END LOOP;
END $$;
