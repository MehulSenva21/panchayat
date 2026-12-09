-- v0.5 CMS migration checks (DRAFT; moves to test/db/fixtures/ in C1).
-- Runs on a database migrated v0.1 sample data -> v0.4 -> v0.5 (parts 1 and 2), after
-- cms-v05-pre-upgrade.sql gave the sample notice a legacy attachment before v0.5 ran.
-- Each passing assertion emits one NOTICE starting with "ok  "; the first failure raises.
-- All rows are synthetic test fixtures in a throw-away database.

CREATE FUNCTION pg_temp.must_fail(label text, stmt text, pattern text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ~* pattern THEN RAISE NOTICE 'ok  rejects: %', label; RETURN; END IF;
    RAISE EXCEPTION 'NEGATIVE FAIL %: wrong error "%"', label, SQLERRM;
  END;
  RAISE EXCEPTION 'NEGATIVE FAIL %: statement was accepted', label;
END $$;
CREATE FUNCTION pg_temp.must_pass(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE stmt;
  RAISE NOTICE 'ok  accepts: %', label;
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'POSITIVE FAIL %: %', label, SQLERRM;
END $$;
CREATE FUNCTION pg_temp.eq(label text, actual anyelement, expected anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'CHECK FAIL %: got %, expected %', label, actual, expected;
  END IF;
  RAISE NOTICE 'ok  %', label;
END $$;

-- Fixture ids: GP = sample GP (...04), GP2 = a second Panchayat created here.
SELECT set_config('app.actor_id', '00000000-0000-7000-8000-000000000012', false);

-- ===== Preservation and backfill ================================================
SELECT pg_temp.eq('backfill: published sample notice slug = its id',
  (SELECT slug FROM announcements WHERE id = '00000000-0000-7000-8000-000000000052'), '00000000-0000-7000-8000-000000000052');
SELECT pg_temp.eq('backfill: every project has a slug',
  (SELECT count(*) FROM projects WHERE slug IS NULL OR slug <> id::text), 0::bigint);
SELECT pg_temp.eq('backfill: legacy attachment copied into announcement_attachments',
  (SELECT count(*) FROM announcement_attachments WHERE "announcementId" = '00000000-0000-7000-8000-000000000052'
      AND "fileId" = '00000000-0000-7000-8000-000000000030' AND "displayOrder" = 0 AND "languageTag" = 'und'), 1::bigint);
SELECT pg_temp.eq('preserved: legacy attachment column unchanged',
  (SELECT "attachmentFileId" FROM announcements WHERE id = '00000000-0000-7000-8000-000000000052'), '00000000-0000-7000-8000-000000000030'::uuid);
SELECT pg_temp.eq('preserved: notice text unchanged',
  (SELECT body FROM announcements WHERE id = '00000000-0000-7000-8000-000000000052'), '{"gu":"સભા યોજાશે"}'::jsonb);
SELECT pg_temp.eq('catalogue: two website permissions',
  (SELECT count(*) FROM permissions WHERE key LIKE 'website.%' AND NOT "isAdministrative" AND NOT "isReadOnly"), 2::bigint);
SELECT pg_temp.eq('defaults: website.settings.publish holders',
  (SELECT string_agg(role::text, ',' ORDER BY role::text) FROM role_permissions WHERE "permissionKey" = 'website.settings.publish' AND "stateId" IS NULL),
  'PANCHAYAT_ADMIN,STATE_ADMIN,SUPER_ADMIN,TALATI');
SELECT pg_temp.eq('defaults: CONTENT_MANAGER may edit settings drafts and publish media',
  (SELECT count(*) FROM role_permissions WHERE role = 'CONTENT_MANAGER' AND "permissionKey" IN ('website.settings.manage', 'media.publish')), 2::bigint);
SELECT pg_temp.eq('defaults: CONTENT_MANAGER cannot publish settings',
  (SELECT count(*) FROM role_permissions WHERE role = 'CONTENT_MANAGER' AND "permissionKey" = 'website.settings.publish'), 0::bigint);
SELECT pg_temp.eq('workflow: maker-checker types',
  (SELECT string_agg("contentType", ',' ORDER BY "contentType") FROM workflow_policies WHERE "stateId" IS NULL AND "requireApproval"),
  'announcement,event,project,site-document,web-page');
SELECT pg_temp.eq('workflow: self-publish types',
  (SELECT string_agg("contentType", ',' ORDER BY "contentType") FROM workflow_policies WHERE "stateId" IS NULL AND NOT "requireApproval"),
  'album,banner,media-asset');
SELECT pg_temp.must_fail('rbac: AUDITOR cannot hold a write permission',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "updatedAt") VALUES (gen_random_uuid(), 'AUDITOR', 'website.settings.manage', now())$q$, 'read-only');

-- Fixtures for the rule checks.
SELECT pg_temp.must_pass('fixture: second Panchayat, images, a video, files',
  $q$INSERT INTO gram_panchayats (id, "talukaId", "districtId", "stateId", name, slug, "updatedAt") VALUES
       ('00000000-0000-7000-8000-0000000005a4', '00000000-0000-7000-8000-000000000003', '00000000-0000-7000-8000-000000000002',
        '00000000-0000-7000-8000-000000000001', '{"en":"Second Gram"}', 'second-gram', now());
     INSERT INTO files (id, "storageKey", "originalName", "mimeType", "sizeBytes", sha256, visibility, "gramPanchayatId") VALUES
       ('00000000-0000-7000-8000-0000000005f1', 'k/c1.pdf', 'c1.pdf', 'application/pdf', 10, repeat('1', 64), 'PUBLIC', '00000000-0000-7000-8000-000000000004'),
       ('00000000-0000-7000-8000-0000000005f2', 'k/c2.pdf', 'c2.pdf', 'application/pdf', 10, repeat('2', 64), 'PUBLIC', '00000000-0000-7000-8000-0000000005a4'),
       ('00000000-0000-7000-8000-0000000005f3', 'k/i1.jpg', 'i1.jpg', 'image/jpeg', 10, repeat('3', 64), 'PUBLIC', '00000000-0000-7000-8000-000000000004'),
       ('00000000-0000-7000-8000-0000000005f4', 'k/i2.jpg', 'i2.jpg', 'image/jpeg', 10, repeat('4', 64), 'PUBLIC', '00000000-0000-7000-8000-0000000005a4'),
       ('00000000-0000-7000-8000-0000000005f5', 'k/v1.mp4', 'v1.mp4', 'video/mp4', 10, repeat('5', 64), 'PUBLIC', '00000000-0000-7000-8000-000000000004'),
       ('00000000-0000-7000-8000-0000000005f6', 'k/c3.pdf', 'c3.pdf', 'application/pdf', 10, repeat('6', 64), 'PRIVATE', '00000000-0000-7000-8000-000000000004');
     UPDATE files SET "scanStatus" = 'CLEAN' WHERE id IN ('00000000-0000-7000-8000-0000000005f1', '00000000-0000-7000-8000-0000000005f3',
       '00000000-0000-7000-8000-0000000005f4', '00000000-0000-7000-8000-0000000005f5', '00000000-0000-7000-8000-0000000005f6');
     INSERT INTO media_assets (id, "scopeLevel", "gramPanchayatId", kind, "fileId", "updatedAt") VALUES
       ('00000000-0000-7000-8000-0000000005b1', 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', 'IMAGE', '00000000-0000-7000-8000-0000000005f3', now()),
       ('00000000-0000-7000-8000-0000000005b2', 'PANCHAYAT', '00000000-0000-7000-8000-0000000005a4', 'IMAGE', '00000000-0000-7000-8000-0000000005f4', now()),
       ('00000000-0000-7000-8000-0000000005b3', 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', 'VIDEO', '00000000-0000-7000-8000-0000000005f5', now())$q$);

-- ===== 1-2. Rich text, localized text, SEO =======================================
SELECT pg_temp.must_fail('rich text: plain string instead of a document',
  $q$UPDATE announcements SET "bodyRich" = '{"gu":"સભા"}' WHERE id = '00000000-0000-7000-8000-000000000052'$q$, 'bodyRich_rich_check');
SELECT pg_temp.must_fail('rich text: not a ProseMirror doc',
  $q$UPDATE announcements SET "bodyRich" = '{"gu":{"type":"paragraph","content":[]}}' WHERE id = '00000000-0000-7000-8000-000000000052'$q$, 'bodyRich_rich_check');
SELECT pg_temp.must_fail('rich text: unregistered language (re-created trigger covers the new column)',
  $q$UPDATE announcements SET "bodyRich" = '{"fr":{"type":"doc","content":[]}}' WHERE id = '00000000-0000-7000-8000-000000000052'$q$, 'Unregistered language "fr" in announcements.bodyRich');
SELECT pg_temp.eq('rich text: over 512 KiB is refused',
  rich_text_is_valid(jsonb_build_object('en', jsonb_build_object('type', 'doc', 'content',
    jsonb_build_array(jsonb_build_object('type', 'text', 'text', repeat('x', 600000)))))), false);
SELECT pg_temp.must_pass('rich text: Gujarati and English documents',
  $q$UPDATE announcements SET "bodyRich" = '{"gu":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"સભા યોજાશે"}]}]},"en":{"type":"doc","content":[]}}'
     WHERE id = '00000000-0000-7000-8000-000000000052'$q$);
SELECT pg_temp.must_fail('l10n: old columns still checked by the re-created trigger',
  $q$UPDATE projects SET "locationText" = '{"fr":"x"}' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'Unregistered language "fr" in projects.locationText');
SELECT pg_temp.must_fail('l10n: functionary bio in an unregistered language',
  $q$INSERT INTO panchayat_functionaries (id, "gramPanchayatId", kind, designation, name, bio, "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'ELECTED', 'SARPANCH', '{"en":"A"}', '{"fr":"x"}', now())$q$, 'Unregistered language "fr" in panchayat_functionaries.bio');
SELECT pg_temp.must_fail('seo: unknown key',
  $q$UPDATE projects SET seo = '{"keywords":"x"}' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'projects_seo_check');
SELECT pg_temp.must_fail('seo: title must be LocalizedText',
  $q$UPDATE projects SET seo = '{"title":"CC Road"}' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'projects_seo_check');
SELECT pg_temp.must_fail('seo: unregistered language in the title',
  $q$UPDATE projects SET seo = '{"title":{"fr":"Route"}}' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'Unregistered language "fr" in projects.seo');
SELECT pg_temp.must_pass('seo: valid overrides',
  $q$UPDATE projects SET seo = '{"title":{"en":"CC Road","gu":"સીસી રોડ"},"noIndex":false,"imageAssetId":"00000000-0000-7000-8000-0000000005b1"}'
     WHERE id = '00000000-0000-7000-8000-000000000070'$q$);

-- ===== 3. Slugs ==================================================================
SELECT pg_temp.must_fail('slug: upper case and spaces',
  $q$UPDATE projects SET slug = 'CC Road' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'projects_slug_check');
SELECT pg_temp.must_fail('slug: Gujarati script (URLs are ASCII)',
  $q$UPDATE projects SET slug = 'સીસી-રોડ' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'projects_slug_check');
SELECT pg_temp.must_fail('slug: double dash',
  $q$UPDATE projects SET slug = 'cc--road' WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'projects_slug_check');
SELECT pg_temp.must_pass('slug: rename a work', $q$UPDATE projects SET slug = 'cc-road-2025' WHERE id = '00000000-0000-7000-8000-000000000070'$q$);
SELECT pg_temp.must_fail('slug: duplicate in the same Panchayat',
  $q$UPDATE projects SET slug = 'cc-road-2025' WHERE id = '00000000-0000-7000-8000-000000000071'$q$, 'projects_slug_key');
SELECT pg_temp.must_fail('slug: a published work needs one',
  $q$UPDATE projects SET slug = NULL WHERE id = '00000000-0000-7000-8000-000000000070'$q$, 'projects_slug_required_check');
SELECT pg_temp.must_fail('slug: a published Panchayat notice needs one',
  $q$INSERT INTO announcements (id, "scopeLevel", "gramPanchayatId", category, title, body, "contentStatus", "publishedAt", "updatedAt") VALUES
     (gen_random_uuid(), 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', 'GENERAL', '{"en":"N"}', '{"en":"B"}', 'PUBLISHED', now(), now())$q$, 'announcements_slug_required_check');
SELECT pg_temp.must_pass('slug: a state notice is published without one',
  $q$INSERT INTO announcements (id, "scopeLevel", "stateId", category, title, body, "contentStatus", "publishedAt", "updatedAt") VALUES
     (gen_random_uuid(), 'STATE', '00000000-0000-7000-8000-000000000001', 'GENERAL', '{"en":"N"}', '{"en":"B"}', 'PUBLISHED', now(), now())$q$);
SELECT pg_temp.must_fail('slug: a state notice may not have one',
  $q$INSERT INTO announcements (id, "scopeLevel", "stateId", category, title, body, slug, "updatedAt") VALUES
     (gen_random_uuid(), 'STATE', '00000000-0000-7000-8000-000000000001', 'GENERAL', '{"en":"N"}', '{"en":"B"}', 'n', now())$q$, 'announcements_slug_scope_check');
SELECT pg_temp.must_pass('slug: same slug in another Panchayat; reusable after soft delete',
  $q$INSERT INTO events (id, "scopeLevel", "gramPanchayatId", title, "startsAt", slug, "updatedAt") VALUES
       ('00000000-0000-7000-8000-0000000005e1', 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', '{"en":"Navratri"}', now(), 'navratri', now()),
       (gen_random_uuid(), 'PANCHAYAT', '00000000-0000-7000-8000-0000000005a4', '{"en":"Navratri"}', now(), 'navratri', now());
     UPDATE events SET "deletedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005e1';
     INSERT INTO events (id, "scopeLevel", "gramPanchayatId", title, "startsAt", slug, "updatedAt") VALUES
       (gen_random_uuid(), 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', '{"en":"Navratri"}', now(), 'navratri', now())$q$);
SELECT pg_temp.must_fail('events: registration link must be https',
  $q$UPDATE events SET "registrationUrl" = 'http://example.org/form' WHERE id = '00000000-0000-7000-8000-0000000005e1'$q$, 'events_registration_url_check');

-- ===== 4-5. Site configuration documents ========================================
SELECT pg_temp.must_pass('site: first settings draft',
  $q$INSERT INTO site_documents (id, "gramPanchayatId", kind, version, data, "updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000005d1', '00000000-0000-7000-8000-000000000004', 'SETTINGS', 1, '{"siteName":{"en":"Sample Gram"}}', now())$q$);
SELECT pg_temp.must_fail('site: only one open version per kind',
  $q$INSERT INTO site_documents (id, "gramPanchayatId", kind, version, data, "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'SETTINGS', 2, '{}', now())$q$, 'site_documents_open_key');
SELECT pg_temp.must_fail('site: data must be an object',
  $q$UPDATE site_documents SET data = '[]' WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'site_documents_data_check');
SELECT pg_temp.must_fail('site: POSTED is finance-only',
  $q$UPDATE site_documents SET "contentStatus" = 'POSTED' WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'not_posted_check');
SELECT pg_temp.must_fail('site: published without a publication time',
  $q$UPDATE site_documents SET "contentStatus" = 'PUBLISHED' WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'published_at_check');
SELECT pg_temp.must_fail('site: an open version has no publication time',
  $q$UPDATE site_documents SET "publishedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'published_at_check');
SELECT pg_temp.must_pass('site: publish version 1',
  $q$UPDATE site_documents SET "contentStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$);
SELECT pg_temp.must_fail('site: a published version is frozen',
  $q$UPDATE site_documents SET data = '{"siteName":{"en":"Changed"}}' WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'cannot be changed');
SELECT pg_temp.must_fail('site: a published version cannot be deleted',
  $q$DELETE FROM site_documents WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'cannot be deleted');
SELECT pg_temp.must_pass('site: version 2 based on version 1',
  $q$INSERT INTO site_documents (id, "gramPanchayatId", kind, version, data, "basedOnId", "updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000005d2', '00000000-0000-7000-8000-000000000004', 'SETTINGS', 2, '{"siteName":{"en":"Sample Gram Panchayat"}}',
      '00000000-0000-7000-8000-0000000005d1', now())$q$);
SELECT pg_temp.must_fail('site: two published versions at once',
  $q$UPDATE site_documents SET "contentStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005d2'$q$, 'site_documents_published_key');
SELECT pg_temp.must_pass('site: archive version 1 and publish version 2 in one transaction',
  $q$UPDATE site_documents SET "contentStatus" = 'ARCHIVED' WHERE id = '00000000-0000-7000-8000-0000000005d1';
     UPDATE site_documents SET "contentStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005d2'$q$);
SELECT pg_temp.must_fail('site: an archived version cannot come back',
  $q$UPDATE site_documents SET "contentStatus" = 'PUBLISHED' WHERE id = '00000000-0000-7000-8000-0000000005d1'$q$, 'cannot be changed');
SELECT pg_temp.must_fail('site: lineage must point to a published version of the same kind',
  $q$INSERT INTO site_documents (id, "gramPanchayatId", kind, version, data, "basedOnId", "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'NAVIGATION', 1, '{}', '00000000-0000-7000-8000-0000000005d2', now())$q$, 'must be based on');
SELECT pg_temp.must_pass('site: a draft can be discarded',
  $q$INSERT INTO site_documents (id, "gramPanchayatId", kind, version, data, "updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000005d3', '00000000-0000-7000-8000-000000000004', 'FOOTER', 1, '{}', now());
     DELETE FROM site_documents WHERE id = '00000000-0000-7000-8000-0000000005d3'$q$);

-- ===== Web pages =================================================================
SELECT pg_temp.must_fail('page: empty title',
  $q$INSERT INTO web_pages (id, "gramPanchayatId", section, slug, title, "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'ABOUT', 'history', '{}', now())$q$, 'web_pages_title_nonempty_check');
SELECT pg_temp.must_fail('page: cannot publish an empty body',
  $q$INSERT INTO web_pages (id, "gramPanchayatId", section, slug, title, "contentStatus", "publishedAt", "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'ABOUT', 'history', '{"en":"History"}', 'PUBLISHED', now(), now())$q$, 'web_pages_body_published_check');
SELECT pg_temp.must_fail('page: cover image of another Panchayat',
  $q$INSERT INTO web_pages (id, "gramPanchayatId", section, slug, title, "coverAssetId", "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'ABOUT', 'history', '{"en":"History"}', '00000000-0000-7000-8000-0000000005b2', now())$q$, 'another Panchayat or state');
SELECT pg_temp.must_fail('page: cover must be an image',
  $q$INSERT INTO web_pages (id, "gramPanchayatId", section, slug, title, "coverAssetId", "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'ABOUT', 'history', '{"en":"History"}', '00000000-0000-7000-8000-0000000005b3', now())$q$, 'must be an image');
SELECT pg_temp.must_fail('page: expiry before publication',
  $q$INSERT INTO web_pages (id, "gramPanchayatId", section, slug, title, "publishAt", "expiresAt", "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'ABOUT', 'history', '{"en":"History"}', now(), now() - interval '1 day', now())$q$, 'web_pages_schedule_check');
SELECT pg_temp.must_pass('page: published page with own cover, scheduled',
  $q$INSERT INTO web_pages (id, "gramPanchayatId", section, slug, title, body, "coverAssetId", "contentStatus", "publishAt", "publishedAt", "updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000005c1', '00000000-0000-7000-8000-000000000004', 'ABOUT', 'history', '{"en":"History","gu":"ઇતિહાસ"}',
      '{"gu":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"ગામનો ઇતિહાસ"}]}]}}',
      '00000000-0000-7000-8000-0000000005b1', 'PUBLISHED', now() + interval '1 day', now(), now())$q$);
SELECT pg_temp.must_fail('notice: cover image of another Panchayat',
  $q$UPDATE announcements SET "coverAssetId" = '00000000-0000-7000-8000-0000000005b2' WHERE id = '00000000-0000-7000-8000-000000000052'$q$, 'another Panchayat or state');

-- ===== 6. Notice attachments =====================================================
SELECT pg_temp.must_fail('attachment: file of another Panchayat',
  $q$INSERT INTO announcement_attachments (id, "announcementId", "fileId") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000052', '00000000-0000-7000-8000-0000000005f2')$q$, 'another Panchayat');
SELECT pg_temp.must_fail('attachment: private file on a published notice',
  $q$INSERT INTO announcement_attachments (id, "announcementId", "fileId") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000052', '00000000-0000-7000-8000-0000000005f6')$q$, 'cannot be attached to a published notice');
SELECT pg_temp.must_fail('attachment: unregistered language tag',
  $q$INSERT INTO announcement_attachments (id, "announcementId", "fileId", "languageTag") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000052', '00000000-0000-7000-8000-0000000005f1', 'fr')$q$, 'Unregistered language');
SELECT pg_temp.must_pass('attachment: clean public file, bilingual, on a published notice',
  $q$INSERT INTO announcement_attachments (id, "announcementId", "fileId", "languageTag", "displayOrder", title) VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000052', '00000000-0000-7000-8000-0000000005f1', 'mul', 1, '{"gu":"પરિપત્ર"}')$q$);
SELECT pg_temp.must_pass('attachment: an unscanned file on a draft notice',
  $q$INSERT INTO announcements (id, "scopeLevel", "gramPanchayatId", category, title, body, slug, "updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000005a1', 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', 'GENERAL', '{"en":"Water cut"}', '{"en":"Tuesday"}', 'water-cut', now());
     INSERT INTO files (id, "storageKey", "originalName", "mimeType", "sizeBytes", sha256, visibility, "gramPanchayatId") VALUES
     ('00000000-0000-7000-8000-0000000005f7', 'k/c4.pdf', 'c4.pdf', 'application/pdf', 10, repeat('7', 64), 'PUBLIC', '00000000-0000-7000-8000-000000000004');
     INSERT INTO announcement_attachments (id, "announcementId", "fileId") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-0000000005a1', '00000000-0000-7000-8000-0000000005f7')$q$);
SELECT pg_temp.must_fail('attachment: publishing waits for the scan',
  $q$UPDATE announcements SET "contentStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005a1'$q$, 'has not passed scanning');
SELECT pg_temp.must_pass('attachment: publishes once the file is CLEAN',
  $q$UPDATE files SET "scanStatus" = 'CLEAN' WHERE id = '00000000-0000-7000-8000-0000000005f7';
     UPDATE announcements SET "contentStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = '00000000-0000-7000-8000-0000000005a1'$q$);
SELECT pg_temp.must_fail('notice: deprecated single attachment must also be CLEAN to publish',
  $q$UPDATE announcements SET "contentStatus" = 'DRAFT' WHERE id = '00000000-0000-7000-8000-000000000052';
     UPDATE announcements SET "contentStatus" = 'PUBLISHED' WHERE id = '00000000-0000-7000-8000-000000000052'$q$, 'cannot be published');

-- ===== Banners ===================================================================
SELECT pg_temp.must_pass('banner: links to a page of its Panchayat, mobile and desktop images',
  $q$INSERT INTO banners (id, "scopeLevel", "gramPanchayatId", title, "webPageId", "updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000005c2', 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', '{"en":"Our history"}', '00000000-0000-7000-8000-0000000005c1', now());
     INSERT INTO banner_images (id, "bannerId", "assetId", "languageTag", variant) VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-0000000005c2', '00000000-0000-7000-8000-0000000005b1', 'und', 'DESKTOP'),
     (gen_random_uuid(), '00000000-0000-7000-8000-0000000005c2', '00000000-0000-7000-8000-0000000005b1', 'und', 'MOBILE')$q$);
SELECT pg_temp.must_fail('banner: one image per language and variant',
  $q$INSERT INTO banner_images (id, "bannerId", "assetId", "languageTag", variant) VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-0000000005c2', '00000000-0000-7000-8000-0000000005b1', 'und', 'MOBILE')$q$, 'banner_images_bannerId_languageTag_variant_key');
SELECT pg_temp.must_fail('banner: two link targets',
  $q$UPDATE banners SET "linkUrl" = 'https://example.org' WHERE id = '00000000-0000-7000-8000-0000000005c2'$q$, 'banners_link_check');
SELECT pg_temp.must_fail('banner: page of another Panchayat',
  $q$INSERT INTO banners (id, "scopeLevel", "gramPanchayatId", title, "webPageId", "updatedAt") VALUES
     (gen_random_uuid(), 'PANCHAYAT', '00000000-0000-7000-8000-0000000005a4', '{"en":"x"}', '00000000-0000-7000-8000-0000000005c1', now())$q$, 'own Panchayat');
SELECT pg_temp.must_fail('banner: overlay above 80 %',
  $q$UPDATE banners SET "overlayOpacity" = 90 WHERE id = '00000000-0000-7000-8000-0000000005c2'$q$, 'banners_overlay_check');
SELECT pg_temp.must_fail('banner: focal point outside the image',
  $q$UPDATE banner_images SET "focalX" = 101 WHERE "bannerId" = '00000000-0000-7000-8000-0000000005c2'$q$, 'banner_images_focal_check');

-- ===== Functionaries =============================================================
SELECT pg_temp.must_fail('functionary: public e-mail without an e-mail',
  $q$INSERT INTO panchayat_functionaries (id, "gramPanchayatId", kind, designation, name, "isEmailPublic", "updatedAt") VALUES
     (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', 'STAFF', 'CLERK', '{"en":"A"}', true, now())$q$, 'email_public_check');

-- ===== 9. Audit ==================================================================
SELECT pg_temp.eq('audit: page, settings and banner writes are in the audit log with the actor',
  (SELECT count(DISTINCT "entityType") FROM audit_logs
    WHERE "entityType" IN ('web_pages', 'site_documents', 'banners', 'announcement_attachments')
      AND "actorId" = '00000000-0000-7000-8000-000000000012'), 4::bigint);
SELECT pg_temp.eq('audit: the hash chain still verifies', (SELECT audit_logs_verify_chain()), NULL::bigint);
