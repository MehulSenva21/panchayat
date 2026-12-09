-- Tests for the approval round 2 additions: roles, locality tree, legacy departments, file
-- scanning, media library. Runs after constraint-checks.sql (reuses its pg_temp helpers and rows).

-- ===== Decision 1: PANCHAYAT_ADMIN =====
SELECT pg_temp.must_fail('role: PANCHAYAT_ADMIN without a granting administrator',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','PANCHAYAT_ADMIN','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004')$q$, 'granted by an administrator');
SELECT pg_temp.must_fail('role: nobody grants a role to themselves',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000012','PANCHAYAT_ADMIN','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012')$q$, 'themselves');
SELECT pg_temp.must_fail('role: PANCHAYAT_ADMIN must be Panchayat-scoped',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","stateId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','PANCHAYAT_ADMIN','STATE','00000000-0000-7000-8000-000000000001','STATE:00000000-0000-7000-8000-000000000001','00000000-0000-7000-8000-000000000012')$q$, 'panchayat_admin_scope_check');
SELECT pg_temp.must_pass('role: Talati may also be PANCHAYAT_ADMIN when explicitly granted (two roles, same person)',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','PANCHAYAT_ADMIN','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012');
     DO $d$ BEGIN IF (SELECT count(DISTINCT role) FROM role_assignments WHERE "userId" = '00000000-0000-7000-8000-000000000011' AND "revokedAt" IS NULL) < 2 THEN RAISE EXCEPTION 'expected two roles'; END IF; END $d$$q$);
SELECT pg_temp.must_pass('role: holding SARPANCH does not create PANCHAYAT_ADMIN',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','SARPANCH','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012');
     DO $d$ BEGIN IF EXISTS (SELECT 1 FROM role_assignments WHERE "userId" = '00000000-0000-7000-8000-000000000010' AND role = 'PANCHAYAT_ADMIN') THEN RAISE EXCEPTION 'implied admin role'; END IF; END $d$$q$);

-- ===== Decision 2: configurable locality types and nesting =====
SELECT pg_temp.must_pass('locality type: a state adds its own kind',
  $q$INSERT INTO locality_types (id, code, "stateId", name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000001a1','VAS','00000000-0000-7000-8000-000000000001','{"en":"Vas","gu":"વાસ"}',now())$q$);
SELECT pg_temp.must_fail('locality type: duplicate platform code', $q$INSERT INTO locality_types (id, code, name, "updatedAt") VALUES (gen_random_uuid(),'FALIA','{"en":"x"}',now())$q$, 'unique');
SELECT pg_temp.must_fail('locality type: bad code', $q$INSERT INTO locality_types (id, code, name, "updatedAt") VALUES (gen_random_uuid(),'falia 2','{"en":"x"}',now())$q$, 'code_check');
SELECT pg_temp.must_fail('locality type: other state''s kind not usable here',
  $q$INSERT INTO states (id, code, name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000b1','MH','{"en":"Maharashtra"}',now());
     INSERT INTO locality_types (id, code, "stateId", name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000001a2','PADA','00000000-0000-7000-8000-0000000000b1','{"en":"Pada"}',now());
     INSERT INTO localities (id,"gramPanchayatId","villageId","typeId",name,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','00000000-0000-7000-8000-0000000001a2','{"en":"x"}',now())$q$, 'another state');
SELECT pg_temp.must_pass('locality tree: society > street in the same village',
  $q$INSERT INTO localities (id,"gramPanchayatId","villageId","typeId",name,"updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000001b1','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005',(SELECT id FROM locality_types WHERE code='SOCIETY' AND "stateId" IS NULL),'{"en":"Shanti Society","gu":"શાંતિ સોસાયટી"}',now());
     INSERT INTO localities (id,"gramPanchayatId","villageId","parentId","typeId",name,"updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000001b2','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','00000000-0000-7000-8000-0000000001b1',(SELECT id FROM locality_types WHERE code='STREET'),'{"gu":"શેરી 1"}',now())$q$);
SELECT pg_temp.must_fail('locality tree: a street cannot contain sub-localities',
  $q$INSERT INTO localities (id,"gramPanchayatId","villageId","parentId","typeId",name,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','00000000-0000-7000-8000-0000000001b2',(SELECT id FROM locality_types WHERE code='AREA'),'{"en":"x"}',now())$q$, 'cannot contain');
SELECT pg_temp.must_fail('locality tree: parent in another village',
  $q$INSERT INTO localities (id,"gramPanchayatId","villageId","parentId","typeId",name,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000000c5','00000000-0000-7000-8000-0000000001b1',(SELECT id FROM locality_types WHERE code='AREA'),'{"en":"x"}',now())$q$, 'another village');
SELECT pg_temp.must_fail('locality tree: parent in another Panchayat',
  $q$INSERT INTO localities (id,"gramPanchayatId","villageId","parentId","typeId",name,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000000a4','00000000-0000-7000-8000-0000000000a5','00000000-0000-7000-8000-0000000001b1',(SELECT id FROM locality_types WHERE code='AREA'),'{"en":"x"}',now())$q$, 'foreign key|another village');
SELECT pg_temp.must_fail('locality tree: no cycles',
  $q$UPDATE localities SET "parentId" = '00000000-0000-7000-8000-0000000001b2', "typeId" = (SELECT id FROM locality_types WHERE code='AREA') WHERE id = '00000000-0000-7000-8000-0000000001b1';
     UPDATE locality_types SET "allowsChildren" = true WHERE code = 'STREET';
     UPDATE localities SET "parentId" = '00000000-0000-7000-8000-0000000001b2' WHERE id = '00000000-0000-7000-8000-0000000001b1'$q$, 'cycle|cannot contain');
SELECT pg_temp.must_fail('locality type: cannot forbid children while some exist', $q$UPDATE locality_types SET "allowsChildren" = false WHERE code = 'SOCIETY'$q$, 'already have sub-localities');
SELECT pg_temp.must_fail('locality type in use cannot be deleted', $q$DELETE FROM locality_types WHERE code = 'SOCIETY'$q$, 'foreign key');

-- ===== Decision 3: legacy departments =====
SELECT pg_temp.must_fail('department: reclassification without actor and reason',
  $q$UPDATE departments SET level = 'STATE', "stateId" = '00000000-0000-7000-8000-000000000001', "reviewStatus" = 'CONFIRMED' WHERE "legacyName" IS NOT NULL$q$, 'app.actor_id');
SELECT pg_temp.must_pass('department: reclassification by an admin is recorded with before/after',
  $q$SELECT set_config('app.actor_id', '00000000-0000-7000-8000-000000000012', true), set_config('app.change_reason', 'Mapped to state Rural Development department', true);
     UPDATE departments SET level = 'STATE', "stateId" = '00000000-0000-7000-8000-000000000001', "reviewStatus" = 'CONFIRMED' WHERE "legacyName" IS NOT NULL;
     DO $d$ BEGIN IF (SELECT count(*) FROM department_reclassifications WHERE action = 'RECLASSIFIED' AND before ->> 'level' = 'NATIONAL' AND after ->> 'level' = 'STATE' AND "actorId" = '00000000-0000-7000-8000-000000000012') <> 1 THEN RAISE EXCEPTION 'history missing'; END IF; END $d$$q$);
SELECT pg_temp.must_pass('department: merge a legacy duplicate into the canonical department (history kept)',
  $q$INSERT INTO departments (id, code, level, "stateId", name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000001c1','GJ-RDD','STATE','00000000-0000-7000-8000-000000000001','{"en":"Rural Development Department","gu":"ગ્રામ વિકાસ વિભાગ"}',now());
     UPDATE departments SET "reviewStatus" = 'MERGED', "mergedIntoId" = '00000000-0000-7000-8000-0000000001c1' WHERE "legacyName" IS NOT NULL;
     DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM department_reclassifications WHERE action = 'MERGED') THEN RAISE EXCEPTION 'merge not recorded'; END IF;
       IF (SELECT count(*) FROM schemes s JOIN departments d ON d.id = s."departmentId" WHERE d."legacyName" IS NOT NULL) <> 2 THEN RAISE EXCEPTION 'historical scheme links changed'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('department: original legacy name is immutable', $q$UPDATE departments SET "legacyName" = 'x' WHERE "legacyName" IS NOT NULL$q$, 'cannot be changed');
SELECT pg_temp.must_fail('department: legacy record cannot be deleted', $q$DELETE FROM schemes WHERE "departmentId" IS NOT NULL; DELETE FROM departments WHERE "legacyName" IS NOT NULL$q$, 'cannot be deleted|foreign key');
SELECT pg_temp.must_fail('department: MERGED without target', $q$UPDATE departments SET "mergedIntoId" = NULL WHERE "legacyName" IS NOT NULL$q$, 'merge_check');
SELECT pg_temp.must_fail('department: merge into a merged department', $q$INSERT INTO departments (id, code, level, name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000001c2','X1','NATIONAL','{"en":"x"}',now());
   UPDATE departments SET "reviewStatus" = 'MERGED', "mergedIntoId" = (SELECT id FROM departments WHERE "legacyName" IS NOT NULL) WHERE id = '00000000-0000-7000-8000-0000000001c2'$q$, 'itself merged');
SELECT pg_temp.must_fail('department: reclassification history is append-only', $q$DELETE FROM department_reclassifications$q$, 'append-only');

-- ===== Decision 5: file scanning =====
SELECT pg_temp.must_pass('scan: scanner marks a file CLEAN; history and scannedAt recorded',
  $q$SELECT set_config('app.scan_engine', 'clamav-1.4', true);
     UPDATE files SET "scanStatus" = 'CLEAN' WHERE id IN ('00000000-0000-7000-8000-000000000031','00000000-0000-7000-8000-000000000030');
     DO $d$ BEGIN IF (SELECT count(*) FROM file_scan_events WHERE "toStatus" = 'CLEAN' AND engine = 'clamav-1.4') <> 2
                    OR EXISTS (SELECT 1 FROM files WHERE "scanStatus" = 'CLEAN' AND "scannedAt" IS NULL) THEN RAISE EXCEPTION 'scan not recorded'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('scan: a quarantined file cannot stay public', $q$UPDATE files SET "scanStatus" = 'QUARANTINED' WHERE id = '00000000-0000-7000-8000-000000000033'$q$, 'quarantine_private_check');
SELECT pg_temp.must_pass('scan: quarantine = private + QUARANTINED, recorded',
  $q$SELECT set_config('app.scan_detail', 'Eicar-Test-Signature', true);
     UPDATE files SET "scanStatus" = 'QUARANTINED', visibility = 'PRIVATE' WHERE id = '00000000-0000-7000-8000-000000000033';
     DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM file_scan_events WHERE "toStatus" = 'QUARANTINED' AND detail = 'Eicar-Test-Signature') THEN RAISE EXCEPTION 'quarantine not recorded'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('scan: history is append-only', $q$UPDATE file_scan_events SET detail = 'x'$q$, 'append-only');
SELECT pg_temp.must_fail('scan: a project photo with an unscanned file cannot be published',
  $q$INSERT INTO files (id,"storageKey","originalName","mimeType","sizeBytes",sha256,visibility,"gramPanchayatId") VALUES ('00000000-0000-7000-8000-0000000001d1','k/new.jpg','new.jpg','image/jpeg',10,repeat('e',64),'PUBLIC','00000000-0000-7000-8000-000000000004');
     INSERT INTO project_photos (id,"projectId",stage,"fileId","contentStatus") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000070','AFTER','00000000-0000-7000-8000-0000000001d1','PUBLISHED')$q$, 'PENDING_SCAN and cannot be published');
SELECT pg_temp.must_pass('scan: new uploads start PENDING_SCAN with a history row',
  $q$INSERT INTO files (id,"storageKey","originalName","mimeType","sizeBytes",sha256,"gramPanchayatId") VALUES ('00000000-0000-7000-8000-0000000001d2','k/n2.jpg','n2.jpg','image/jpeg',10,repeat('f',64),'00000000-0000-7000-8000-000000000004');
     DO $d$ BEGIN IF (SELECT "scanStatus" FROM files WHERE id = '00000000-0000-7000-8000-0000000001d2') <> 'PENDING_SCAN'
                    OR NOT EXISTS (SELECT 1 FROM file_scan_events WHERE "fileId" = '00000000-0000-7000-8000-0000000001d2') THEN RAISE EXCEPTION 'initial scan state'; END IF; END $d$$q$);

-- ===== Media library =====
-- Fixtures: a Panchayat category, a state tag, a clean photo, a pending photo, an external video.
SELECT pg_temp.must_pass('media: category, tag, clean photo asset',
  $q$INSERT INTO media_categories (id,"scopeLevel","gramPanchayatId","scopeKey",code,name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000002a1','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','FESTIVALS','{"en":"Festivals","gu":"તહેવારો"}',now());
     INSERT INTO media_tags (id,"scopeLevel","stateId","scopeKey",slug,name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000002a2','STATE','00000000-0000-7000-8000-000000000001','STATE:00000000-0000-7000-8000-000000000001','navratri','{"en":"Navratri","gu":"નવરાત્રી"}',now());
     INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,"fileId",title,"categoryId","languageTag","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002b1','PANCHAYAT','00000000-0000-7000-8000-000000000004','IMAGE','00000000-0000-7000-8000-000000000031','{"en":"Garba night","gu":"ગરબા રાત"}','00000000-0000-7000-8000-0000000002a1','und',now());
     INSERT INTO media_asset_tags ("assetId","tagId") VALUES ('00000000-0000-7000-8000-0000000002b1','00000000-0000-7000-8000-0000000002a2')$q$);
SELECT pg_temp.must_fail('media: category code unique per scope', $q$INSERT INTO media_categories (id,"scopeLevel","gramPanchayatId","scopeKey",code,name,"updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','FESTIVALS','{"en":"x"}',now())$q$, 'unique');
SELECT pg_temp.must_pass('media: same category code in another Panchayat', $q$INSERT INTO media_categories (id,"scopeLevel","gramPanchayatId","scopeKey",code,name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000002a3','PANCHAYAT','00000000-0000-7000-8000-0000000000a4','PANCHAYAT:00000000-0000-7000-8000-0000000000a4','FESTIVALS','{"en":"Festivals"}',now())$q$);
SELECT pg_temp.must_fail('media: forged scopeKey', $q$INSERT INTO media_tags (id,"scopeLevel","gramPanchayatId","scopeKey",slug,name,"updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','NATIONAL:ALL','x','{"en":"x"}',now())$q$, 'scope_key_check');
SELECT pg_temp.must_fail('media: scope columns inconsistent', $q$INSERT INTO media_assets (id,"scopeLevel","stateId",kind,"fileId","updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000001','IMAGE','00000000-0000-7000-8000-000000000031',now())$q$, 'scope_check|another Panchayat');
SELECT pg_temp.must_fail('media: district scope not used for media', $q$INSERT INTO media_assets (id,"scopeLevel",kind,"fileId","updatedAt") VALUES (gen_random_uuid(),'DISTRICT','IMAGE','00000000-0000-7000-8000-000000000031',now())$q$, 'scope_check|another Panchayat');
SELECT pg_temp.must_fail('media: another Panchayat''s category', $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,"fileId","categoryId","updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','IMAGE','00000000-0000-7000-8000-000000000031','00000000-0000-7000-8000-0000000002a3',now())$q$, 'another scope');
SELECT pg_temp.must_fail('media: another Panchayat''s file', $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,"fileId","updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-0000000000a4','IMAGE','00000000-0000-7000-8000-000000000031',now())$q$, 'file of another Panchayat');
SELECT pg_temp.must_pass('media: external YouTube video (no file)',
  $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,source,"externalUrl","videoProvider","externalVideoId",title,"languageTag","durationSeconds","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002b2','PANCHAYAT','00000000-0000-7000-8000-000000000004','VIDEO','EXTERNAL','https://www.youtube.com/watch?v=abc123','YOUTUBE','abc123','{"gu":"ગ્રામ સભા વિડિઓ"}','gu',600,now())$q$);
SELECT pg_temp.must_fail('media: external URL must be https', $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,source,"externalUrl","videoProvider","updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','VIDEO','EXTERNAL','http://example.com/v','OTHER',now())$q$, 'source_check');
SELECT pg_temp.must_fail('media: external images not allowed', $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,source,"externalUrl","videoProvider","updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','IMAGE','EXTERNAL','https://x.example/a.jpg','OTHER',now())$q$, 'source_check');
SELECT pg_temp.must_fail('media: uploaded asset needs its file', $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,"updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','VIDEO',now())$q$, 'source_check');
SELECT pg_temp.must_fail('media: duration only for videos', $q$UPDATE media_assets SET "durationSeconds" = 5 WHERE id = '00000000-0000-7000-8000-0000000002b1'$q$, 'dimensions_check');
SELECT pg_temp.must_fail('media: unregistered language tag', $q$UPDATE media_assets SET "languageTag" = 'mr' WHERE id = '00000000-0000-7000-8000-0000000002b2'$q$, 'Unregistered language');
SELECT pg_temp.must_fail('media: expiry before publication', $q$UPDATE media_assets SET "publishAt" = now(), "expiresAt" = now() - interval '1 day' WHERE id = '00000000-0000-7000-8000-0000000002b1'$q$, 'schedule_check');
SELECT pg_temp.must_fail('media: cannot publish while the file is not scanned clean',
  $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,"fileId","contentStatus","updatedAt") VALUES (gen_random_uuid(),'PANCHAYAT','00000000-0000-7000-8000-000000000004','IMAGE','00000000-0000-7000-8000-0000000001d2','PUBLISHED',now())$q$, 'PENDING_SCAN and cannot be published');
SELECT pg_temp.must_pass('media: scheduled publication of a clean photo (publish next week, expire in a month)',
  $q$UPDATE media_assets SET "contentStatus" = 'PUBLISHED', "publishedAt" = now(), "publishAt" = now() + interval '7 days', "expiresAt" = now() + interval '30 days' WHERE id = '00000000-0000-7000-8000-0000000002b1'$q$);
SELECT pg_temp.must_fail('media: a published photo cannot be swapped for another file', $q$UPDATE media_assets SET "fileId" = '00000000-0000-7000-8000-000000000030' WHERE id = '00000000-0000-7000-8000-0000000002b1'$q$, 'cannot be replaced');
SELECT pg_temp.must_pass('media: caption of a published photo can be corrected (audited by the app)', $q$UPDATE media_assets SET caption = '{"en":"Garba night 2026","gu":"ગરબા રાત ૨૦૨૬"}' WHERE id = '00000000-0000-7000-8000-0000000002b1'$q$);
SELECT pg_temp.must_fail('media: published asset cannot be hard-deleted', $q$DELETE FROM media_assets WHERE id = '00000000-0000-7000-8000-0000000002b1'$q$, 'cannot be deleted');

-- Events and galleries
SELECT pg_temp.must_pass('event: Panchayat event in a falia with a gallery album',
  $q$INSERT INTO events (id,"scopeLevel","gramPanchayatId","villageId","localityId",title,venue,"startsAt","endsAt","coverAssetId","categoryId","updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000002c1','PANCHAYAT','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','00000000-0000-7000-8000-0000000000c6','{"en":"Navratri 2026","gu":"નવરાત્રી ૨૦૨૬"}','{"gu":"પંચાયત ચોક"}',now(),now() + interval '9 days','00000000-0000-7000-8000-0000000002b1','00000000-0000-7000-8000-0000000002a1',now());
     INSERT INTO albums (id,"scopeLevel","gramPanchayatId",title,"eventId","coverAssetId","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002d1','PANCHAYAT','00000000-0000-7000-8000-000000000004','{"en":"Navratri gallery","gu":"નવરાત્રી ગેલેરી"}','00000000-0000-7000-8000-0000000002c1','00000000-0000-7000-8000-0000000002b1',now());
     INSERT INTO album_items ("albumId","assetId","sortOrder") VALUES ('00000000-0000-7000-8000-0000000002d1','00000000-0000-7000-8000-0000000002b1',1),('00000000-0000-7000-8000-0000000002d1','00000000-0000-7000-8000-0000000002b2',2)$q$);
SELECT pg_temp.must_fail('event: ends before it starts', $q$UPDATE events SET "endsAt" = "startsAt" - interval '1 hour'$q$, 'period_check');
SELECT pg_temp.must_fail('event: state-level event cannot point at a village', $q$INSERT INTO events (id,"scopeLevel","stateId","villageId",title,"startsAt","updatedAt") VALUES (gen_random_uuid(),'STATE','00000000-0000-7000-8000-000000000001','00000000-0000-7000-8000-000000000005','{"en":"x"}',now(),now())$q$, 'place_scope_check');
SELECT pg_temp.must_fail('event: village of another Panchayat', $q$UPDATE events SET "villageId" = '00000000-0000-7000-8000-0000000000a5', "localityId" = NULL$q$, 'foreign key');
SELECT pg_temp.must_fail('event: falia of another village', $q$UPDATE events SET "villageId" = '00000000-0000-7000-8000-0000000000c5'$q$, 'village');
SELECT pg_temp.must_fail('event: cover must be an image', $q$UPDATE events SET "coverAssetId" = '00000000-0000-7000-8000-0000000002b2'$q$, 'must be an image');
SELECT pg_temp.must_fail('album: another Panchayat''s asset in the gallery',
  $q$INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,source,"externalUrl","videoProvider","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002b9','PANCHAYAT','00000000-0000-7000-8000-0000000000a4','VIDEO','EXTERNAL','https://youtu.be/x','YOUTUBE',now());
     INSERT INTO album_items ("albumId","assetId") VALUES ('00000000-0000-7000-8000-0000000002d1','00000000-0000-7000-8000-0000000002b9')$q$, 'another scope');
SELECT pg_temp.must_pass('album: state-level asset usable in a Panchayat album',
  $q$INSERT INTO media_assets (id,"scopeLevel","stateId",kind,source,"externalUrl","videoProvider","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002b8','STATE','00000000-0000-7000-8000-000000000001','VIDEO','EXTERNAL','https://youtu.be/state','YOUTUBE',now());
     INSERT INTO album_items ("albumId","assetId") VALUES ('00000000-0000-7000-8000-0000000002d1','00000000-0000-7000-8000-0000000002b8')$q$);
SELECT pg_temp.must_fail('album: Panchayat asset not usable in a state album',
  $q$INSERT INTO albums (id,"scopeLevel","stateId",title,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000002d2','STATE','00000000-0000-7000-8000-000000000001','{"en":"State album"}',now());
     INSERT INTO album_items ("albumId","assetId") VALUES ('00000000-0000-7000-8000-0000000002d2','00000000-0000-7000-8000-0000000002b1')$q$, 'another scope');
SELECT pg_temp.must_fail('album: asset used in an album cannot be removed from the library', $q$UPDATE media_assets SET "contentStatus" = 'DRAFT', "publishedAt" = NULL WHERE id = '00000000-0000-7000-8000-0000000002b2'; DELETE FROM media_assets WHERE id = '00000000-0000-7000-8000-0000000002b2'$q$, 'foreign key');
SELECT pg_temp.must_fail('album: required title', $q$UPDATE albums SET title = '{}' WHERE id = '00000000-0000-7000-8000-0000000002d1'$q$, 'nonempty_check');

-- Banners and posters (one image per language)
SELECT pg_temp.must_pass('banner: Gujarati + English images, linked to the event',
  $q$INSERT INTO files (id,"storageKey","originalName","mimeType","sizeBytes",sha256,"gramPanchayatId","scanStatus") VALUES ('00000000-0000-7000-8000-0000000001d3','k/poster-en.png','poster-en.png','image/png',10,repeat('9',64),'00000000-0000-7000-8000-000000000004','CLEAN');
     INSERT INTO media_assets (id,"scopeLevel","gramPanchayatId",kind,"fileId","languageTag","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002b3','PANCHAYAT','00000000-0000-7000-8000-000000000004','IMAGE','00000000-0000-7000-8000-0000000001d3','en',now());
     INSERT INTO banners (id,"scopeLevel","gramPanchayatId",kind,placement,title,"eventId","publishAt","expiresAt","updatedAt") VALUES ('00000000-0000-7000-8000-0000000002e1','PANCHAYAT','00000000-0000-7000-8000-000000000004','POSTER','NOTICE_BOARD','{"en":"Navratri","gu":"નવરાત્રી"}','00000000-0000-7000-8000-0000000002c1',now(),now() + interval '10 days',now());
     INSERT INTO banner_images (id,"bannerId","assetId","languageTag") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000002e1','00000000-0000-7000-8000-0000000002b1','gu'),(gen_random_uuid(),'00000000-0000-7000-8000-0000000002e1','00000000-0000-7000-8000-0000000002b3','en')$q$);
SELECT pg_temp.must_fail('banner: two images for the same language', $q$INSERT INTO banner_images (id,"bannerId","assetId","languageTag") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000002e1','00000000-0000-7000-8000-0000000002b3','gu')$q$, 'unique');
SELECT pg_temp.must_fail('banner: video as banner image', $q$INSERT INTO banner_images (id,"bannerId","assetId","languageTag") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000002e1','00000000-0000-7000-8000-0000000002b2','und')$q$, 'must be an image');
SELECT pg_temp.must_fail('banner: two link targets', $q$UPDATE banners SET "linkUrl" = 'https://gujarat.gov.in' WHERE id = '00000000-0000-7000-8000-0000000002e1'$q$, 'link_check');
SELECT pg_temp.must_fail('banner: non-https link', $q$UPDATE banners SET "eventId" = NULL, "linkUrl" = 'javascript:alert(1)' WHERE id = '00000000-0000-7000-8000-0000000002e1'$q$, 'link_check');
SELECT pg_temp.must_fail('banner: state banner cannot link a Panchayat event', $q$INSERT INTO banners (id,"scopeLevel","stateId",title,"eventId","updatedAt") VALUES (gen_random_uuid(),'STATE','00000000-0000-7000-8000-000000000001','{"en":"x"}','00000000-0000-7000-8000-0000000002c1',now())$q$, 'another scope');
SELECT pg_temp.must_fail('banner: expiry before publication', $q$UPDATE banners SET "expiresAt" = "publishAt" - interval '1 day'$q$, 'schedule_check');
SELECT pg_temp.must_fail('announcement: expiry before publication (v0.1 table now checked too)', $q$UPDATE announcements SET "publishAt" = now(), "expiresAt" = now() - interval '1 day'$q$, 'schedule_check');
SELECT pg_temp.must_pass('banner: deleting an event unlinks it from the banner',
  $q$DELETE FROM albums WHERE "eventId" = '00000000-0000-7000-8000-0000000002c1'; DELETE FROM events WHERE id = '00000000-0000-7000-8000-0000000002c1';
     DO $d$ BEGIN IF (SELECT "eventId" FROM banners WHERE id = '00000000-0000-7000-8000-0000000002e1') IS NOT NULL THEN RAISE EXCEPTION 'not unlinked'; END IF; END $d$$q$);

-- ===== Decision 4: Gujarati storage, retrieval, filtering, search =====
SELECT pg_temp.must_pass('gujarati: stored and returned byte-exact, filtered by JSON key, sorted with gu-x-icu',
  $q$DO $d$ BEGIN
       IF (SELECT name ->> 'gu' FROM media_categories WHERE id = '00000000-0000-7000-8000-0000000002a1') <> 'તહેવારો' THEN RAISE EXCEPTION 'round trip'; END IF;
       IF (SELECT count(*) FROM media_assets WHERE title ->> 'gu' LIKE 'ગરબા%') <> 1 THEN RAISE EXCEPTION 'filter'; END IF;
       IF (SELECT string_agg(n, ',' ORDER BY n COLLATE "gu-x-icu") FROM unnest(ARRAY['ગામ','અમદાવાદ','કચ્છ']) n) <> 'અમદાવાદ,કચ્છ,ગામ' THEN RAISE EXCEPTION 'collation'; END IF;
     END $d$$q$);
SELECT pg_temp.must_pass('gujarati: trigram similarity works (UTF-8 locale)',
  $q$DO $d$ BEGIN IF similarity('ગ્રામ પંચાયત', 'ગ્રામ પંચાયત') < 0.99 OR NOT EXISTS (SELECT 1 FROM search_entries WHERE title % 'સીસી રોડ') THEN RAISE EXCEPTION 'trigram'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('unicode: decomposed (non-NFC) text rejected', format('UPDATE media_tags SET name = %L', jsonb_build_object('gu', 'નવરાત્રી ' || normalize('é', NFD))), 'l10n_check');
