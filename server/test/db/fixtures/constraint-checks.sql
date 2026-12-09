-- Constraint tests after v0.2: each must_fail statement must be rejected with the expected error,
-- each must_pass statement must succeed. Every statement runs in its own savepoint.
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

-- Shorthand ids
CREATE TEMP TABLE ids AS SELECT
  '00000000-0000-7000-8000-000000000001'::uuid AS st, '00000000-0000-7000-8000-000000000002'::uuid AS dist,
  '00000000-0000-7000-8000-000000000003'::uuid AS tal, '00000000-0000-7000-8000-000000000004'::uuid AS gp,
  '00000000-0000-7000-8000-000000000005'::uuid AS vil, '00000000-0000-7000-8000-000000000006'::uuid AS ward,
  '00000000-0000-7000-8000-000000000010'::uuid AS citizen, '00000000-0000-7000-8000-000000000011'::uuid AS talati,
  '00000000-0000-7000-8000-000000000012'::uuid AS admin;

-- A second Panchayat in another taluka/district, for cross-tenant tests.
INSERT INTO districts (id, "stateId", name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000a2', '00000000-0000-7000-8000-000000000001', '{"en":"Kheda"}', now());
INSERT INTO talukas (id, "districtId", "stateId", name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000a3', '00000000-0000-7000-8000-0000000000a2', '00000000-0000-7000-8000-000000000001', '{"en":"Nadiad"}', now());
INSERT INTO gram_panchayats (id, "talukaId", "districtId", "stateId", name, slug, "updatedAt") VALUES
 ('00000000-0000-7000-8000-0000000000a4', '00000000-0000-7000-8000-0000000000a3', '00000000-0000-7000-8000-0000000000a2', '00000000-0000-7000-8000-000000000001', '{"en":"Other"}', 'other', now());
INSERT INTO villages (id, "gramPanchayatId", name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000a5', '00000000-0000-7000-8000-0000000000a4', '{"en":"Other village"}', now());

-- ===== Decisions 1-2: localized text =====
SELECT pg_temp.must_fail('localized text: array instead of object', $q$UPDATE villages SET name = '["x"]' WHERE id = '00000000-0000-7000-8000-000000000005'$q$, 'l10n_check');
SELECT pg_temp.must_fail('localized text: blank value', $q$UPDATE villages SET name = '{"en":"  "}' WHERE id = '00000000-0000-7000-8000-000000000005'$q$, 'l10n_check');
SELECT pg_temp.must_fail('localized text: non-string value', $q$UPDATE villages SET name = '{"en":5}' WHERE id = '00000000-0000-7000-8000-000000000005'$q$, 'l10n_check');
SELECT pg_temp.must_fail('localized text: bad key', $q$UPDATE villages SET name = '{"EN":"x"}' WHERE id = '00000000-0000-7000-8000-000000000005'$q$, 'l10n_check|Unregistered language');
SELECT pg_temp.must_fail('localized text: NFD (decomposed) text', format('UPDATE villages SET name = %L WHERE id = %L', jsonb_build_object('en', normalize('é', NFD)), '00000000-0000-7000-8000-000000000005'), 'l10n_check');
SELECT pg_temp.must_fail('localized text: required field empty', $q$UPDATE villages SET name = '{}' WHERE id = '00000000-0000-7000-8000-000000000005'$q$, 'nonempty_check');
SELECT pg_temp.must_fail('localized text: unregistered language hi', $q$UPDATE villages SET name = '{"en":"x","hi":"गाँव"}' WHERE id = '00000000-0000-7000-8000-000000000005'$q$, 'Unregistered language "hi"');
SELECT pg_temp.must_pass('Hindi accepted after registering it (configuration only)',
  $q$INSERT INTO languages (code, "nameEn", "nativeName", script, direction, "isEnabled", "sortOrder", "updatedAt") VALUES ('hi','Hindi','हिन्दी','Deva','LTR',false,3,now());
     UPDATE villages SET name = '{"en":"Sample","gu":"નમૂના","hi":"नमूना"}' WHERE id = '00000000-0000-7000-8000-000000000005'$q$);
SELECT pg_temp.must_fail('language code und reserved', $q$INSERT INTO languages (code, "nameEn", "nativeName", script, direction, "sortOrder", "updatedAt") VALUES ('und','x','x','Zyyy','LTR',9,now())$q$, 'languages_code_check');
SELECT pg_temp.must_fail('language in use cannot be deleted', $q$DELETE FROM languages WHERE code = 'gu'$q$, 'foreign key');
SELECT pg_temp.must_pass('state languages: gu default, en fallback',
  $q$INSERT INTO state_languages ("stateId","languageCode","fallbackOrder","isDefault") VALUES ('00000000-0000-7000-8000-000000000001','gu',1,true),('00000000-0000-7000-8000-000000000001','en',2,false)$q$);
SELECT pg_temp.must_fail('state languages: two defaults', $q$INSERT INTO state_languages ("stateId","languageCode","fallbackOrder","isDefault") VALUES ('00000000-0000-7000-8000-000000000001','hi',3,true)$q$, 'unique');
SELECT pg_temp.must_fail('state languages: duplicate fallback order', $q$INSERT INTO state_languages ("stateId","languageCode","fallbackOrder","isDefault") VALUES ('00000000-0000-7000-8000-000000000001','hi',2,false)$q$, 'unique');
SELECT pg_temp.must_pass('localization rule: platform default', $q$INSERT INTO localization_rules (id,"contentType","fieldKey","languageCode",requirement,"updatedAt") VALUES (gen_random_uuid(),'project','title','gu','REQUIRED',now())$q$);
SELECT pg_temp.must_fail('localization rule: duplicate platform default', $q$INSERT INTO localization_rules (id,"contentType","fieldKey","languageCode",requirement,"updatedAt") VALUES (gen_random_uuid(),'project','title','gu','OPTIONAL',now())$q$, 'unique');
SELECT pg_temp.must_pass('localization rule: state override of the same field', $q$INSERT INTO localization_rules (id,"contentType","fieldKey","languageCode","stateId",requirement,"updatedAt") VALUES (gen_random_uuid(),'project','title','gu','00000000-0000-7000-8000-000000000001','OPTIONAL',now())$q$);
SELECT pg_temp.must_fail('localization rule: duplicate state override', $q$INSERT INTO localization_rules (id,"contentType","fieldKey","languageCode","stateId",requirement,"updatedAt") VALUES (gen_random_uuid(),'project','title','gu','00000000-0000-7000-8000-000000000001','REQUIRED',now())$q$, 'unique');
SELECT pg_temp.must_fail('localization rule: bad field key', $q$INSERT INTO localization_rules (id,"contentType","fieldKey","languageCode",requirement,"updatedAt") VALUES (gen_random_uuid(),'Project','ti tle','gu','REQUIRED',now())$q$, 'key_check');
SELECT pg_temp.must_fail('translation status: complete with missing fields', $q$INSERT INTO translation_status ("entityType","entityId","languageCode","missingRequired","isComplete","updatedAt") VALUES ('project','00000000-0000-7000-8000-000000000071','gu',ARRAY['title'],true,now())$q$, 'complete_check');
SELECT pg_temp.must_pass('search: Gujarati vector built by trigger',
  $q$INSERT INTO search_entries (id,"entityType","entityId","languageCode",title,body,"isPublic","updatedAt") VALUES (gen_random_uuid(),'project','00000000-0000-7000-8000-000000000071','gu','સીસી રોડ','શાળા પાસે',true,now())$q$);
SELECT pg_temp.must_pass('search: Gujarati word matches',
  $q$DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM search_entries WHERE "searchVector" @@ to_tsquery('simple','રોડ')) THEN RAISE EXCEPTION 'no match'; END IF; END $d$$q$);

-- ===== Decision 5: document files =====
SELECT pg_temp.must_pass('document: bilingual file + English file + Gujarati v2',
  $q$INSERT INTO document_files (id,"documentId","fileId",kind,"languageTag","contentLanguages",version,"isCurrent") VALUES
     ('00000000-0000-7000-8000-0000000000d1','00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','mul',ARRAY['en','gu'],1,true),
     ('00000000-0000-7000-8000-0000000000d2','00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','en',ARRAY['en'],1,true)$q$);
SELECT pg_temp.must_fail('document: mul with one language', $q$INSERT INTO document_files (id,"documentId","fileId",kind,"languageTag","contentLanguages") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','mul',ARRAY['en'])$q$, 'language_check');
SELECT pg_temp.must_fail('document: tag/list mismatch', $q$INSERT INTO document_files (id,"documentId","fileId",kind,"languageTag","contentLanguages") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','gu',ARRAY['en'])$q$, 'language_check');
SELECT pg_temp.must_fail('document: und with languages', $q$INSERT INTO document_files (id,"documentId","fileId",kind,"languageTag","contentLanguages") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','und',ARRAY['en'])$q$, 'language_check');
SELECT pg_temp.must_fail('document: unregistered language', $q$INSERT INTO document_files (id,"documentId","fileId",kind,"languageTag","contentLanguages") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','mr',ARRAY['mr'])$q$, 'Unregistered language "mr"');
SELECT pg_temp.must_fail('document: a version superseded twice', $q$INSERT INTO document_files (id,"documentId","fileId",kind,"languageTag","contentLanguages",version,"supersedesId") VALUES
   (gen_random_uuid(),'00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','en',ARRAY['en'],2,'00000000-0000-7000-8000-0000000000d2'),
   (gen_random_uuid(),'00000000-0000-7000-8000-000000000045','00000000-0000-7000-8000-000000000033','MAIN','en',ARRAY['en'],3,'00000000-0000-7000-8000-0000000000d2')$q$, 'unique');

-- ===== G1: foreign keys =====
SELECT pg_temp.must_fail('FK: grievance citizen must exist', $q$UPDATE grievances SET "citizenId" = gen_random_uuid()$q$, 'foreign key');
SELECT pg_temp.must_fail('FK: file uploader must exist', $q$UPDATE files SET "uploadedById" = gen_random_uuid() WHERE id = '00000000-0000-7000-8000-000000000030'$q$, 'foreign key');
SELECT pg_temp.must_fail('FK: GP cover photo must exist', $q$UPDATE gram_panchayats SET "coverPhotoId" = gen_random_uuid() WHERE id = '00000000-0000-7000-8000-000000000004'$q$, 'foreign key');
SELECT pg_temp.must_fail('FK: project photo file must exist', $q$UPDATE project_photos SET "fileId" = gen_random_uuid()$q$, 'foreign key|cannot be published');
SELECT pg_temp.must_fail('FK: user with an audit-logged grievance event cannot be hard-deleted', $q$DELETE FROM users WHERE id = '00000000-0000-7000-8000-000000000010'$q$, 'foreign key|append-only');

-- ===== G1 tenant isolation, G2 locality, G7 hierarchy =====
SELECT pg_temp.must_fail('tenant: project village from another Panchayat', $q$UPDATE projects SET "villageId" = '00000000-0000-7000-8000-0000000000a5' WHERE "workCode" = 'WC-1'$q$, 'foreign key|another village');
SELECT pg_temp.must_fail('tenant: grievance village from another Panchayat', $q$UPDATE grievances SET "villageId" = '00000000-0000-7000-8000-0000000000a5'$q$, 'foreign key|another village');
SELECT pg_temp.must_fail('tenant: expense project from another Panchayat',
  $q$UPDATE expenses SET "gramPanchayatId" = '00000000-0000-7000-8000-0000000000a4'$q$, 'foreign key|published');
SELECT pg_temp.must_fail('tenant: resolution meeting from another Panchayat', $q$INSERT INTO resolutions (id,"gramPanchayatId","meetingId","resolutionNumber",title,text,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000000a4','00000000-0000-7000-8000-000000000050','R-9','{"en":"x"}','{"en":"x"}',now())$q$, 'foreign key');
SELECT pg_temp.must_fail('tenant: user home village outside home Panchayat', $q$UPDATE users SET "homeVillageId" = '00000000-0000-7000-8000-0000000000a5' WHERE id = '00000000-0000-7000-8000-000000000010'$q$, 'foreign key');
SELECT pg_temp.must_fail('hierarchy: GP taluka in a different district', $q$UPDATE gram_panchayats SET "talukaId" = '00000000-0000-7000-8000-0000000000a3' WHERE id = '00000000-0000-7000-8000-000000000004'$q$, 'foreign key');
SELECT pg_temp.must_fail('hierarchy: taluka district in a different state', $q$INSERT INTO states (id, code, name, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000b1','MH','{"en":"Maharashtra"}',now());
   UPDATE talukas SET "stateId" = '00000000-0000-7000-8000-0000000000b1' WHERE id = '00000000-0000-7000-8000-000000000003'$q$, 'foreign key');
SELECT pg_temp.must_fail('locality: ward from another village', $q$INSERT INTO villages (id,"gramPanchayatId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000c5','00000000-0000-7000-8000-000000000004','{"en":"V2"}',now());
   INSERT INTO localities (id,"gramPanchayatId","villageId","wardId","typeId",name,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000000c5','00000000-0000-7000-8000-000000000006',(SELECT id FROM locality_types WHERE code = 'FALIA'),'{"gu":"પટેલ ફળિયું"}',now())$q$, 'belongs to another village');
SELECT pg_temp.must_pass('locality: falia in the right village and Panchayat',
  $q$INSERT INTO localities (id,"gramPanchayatId","villageId","typeId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000c6','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005',(SELECT id FROM locality_types WHERE code = 'FALIA'),'{"gu":"પટેલ ફળિયું"}',now())$q$);
SELECT pg_temp.must_fail('locality: grievance locality from another Panchayat',
  $q$INSERT INTO localities (id,"gramPanchayatId","villageId","typeId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000c7','00000000-0000-7000-8000-0000000000a4','00000000-0000-7000-8000-0000000000a5',(SELECT id FROM locality_types WHERE code = 'FALIA'),'{"en":"F"}',now());
     UPDATE grievances SET "localityId" = '00000000-0000-7000-8000-0000000000c7'$q$, 'foreign key|village');
SELECT pg_temp.must_pass('locality: grievance pinned to a falia of its village', $q$UPDATE grievances SET "localityId" = '00000000-0000-7000-8000-0000000000c6'$q$);
SELECT pg_temp.must_fail('locality: falia without its village', $q$UPDATE projects SET "villageId" = NULL, "wardId" = NULL, "localityId" = '00000000-0000-7000-8000-0000000000c6' WHERE "workCode" = 'WC-1'$q$, 'requires its own village');
SELECT pg_temp.must_fail('locality: moving a falia in use to another village', $q$INSERT INTO villages (id,"gramPanchayatId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000c8','00000000-0000-7000-8000-000000000004','{"en":"V3"}',now());
   UPDATE localities SET "villageId" = '00000000-0000-7000-8000-0000000000c8' WHERE id = '00000000-0000-7000-8000-0000000000c6'$q$, 'in use');
SELECT pg_temp.must_fail('ward: moving a ward in use to another village', $q$INSERT INTO villages (id,"gramPanchayatId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000c9','00000000-0000-7000-8000-000000000004','{"en":"V4"}',now());
   UPDATE wards SET "villageId" = '00000000-0000-7000-8000-0000000000c9' WHERE id = '00000000-0000-7000-8000-000000000006'$q$, 'used with another village');

-- ===== Scopes / permissions (decision 4) =====
SELECT pg_temp.must_fail('role: duplicate active assignment', $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','TALATI','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012')$q$, 'unique');
SELECT pg_temp.must_pass('role: re-grant after revoke', $q$UPDATE role_assignments SET "revokedAt" = now(), "revokedById" = '00000000-0000-7000-8000-000000000012' WHERE role = 'TALATI';
   INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','TALATI','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012')$q$);
SELECT pg_temp.must_fail('role: forged scopeKey', $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","stateId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','STATE_ADMIN','STATE','00000000-0000-7000-8000-000000000001','STATE:ALL','00000000-0000-7000-8000-000000000012')$q$, 'scope_key_check');
SELECT pg_temp.must_fail('role: scope columns inconsistent', $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","stateId","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','STATE_ADMIN','STATE','00000000-0000-7000-8000-000000000001','00000000-0000-7000-8000-000000000004','STATE:00000000-0000-7000-8000-000000000001','00000000-0000-7000-8000-000000000012')$q$, 'scope');
SELECT pg_temp.must_fail('role: scope id must exist', $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","stateId","scopeKey","grantedById") SELECT gen_random_uuid(),'00000000-0000-7000-8000-000000000011','STATE_ADMIN','STATE',x,'STATE:'||x,'00000000-0000-7000-8000-000000000012' FROM gen_random_uuid() x$q$, 'foreign key');
SELECT pg_temp.must_pass('permission grant: explicit, audited authorization for a Panchayat admin to manage Gujarat rules',
  $q$INSERT INTO permission_grants (id,"userId",permission,"scopeLevel","stateId",reason,"grantedById","expiresAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','localization.rules.manage','STATE','00000000-0000-7000-8000-000000000001','Approved by DDO letter 12/2026','00000000-0000-7000-8000-000000000012',now() + interval '90 days')$q$);
SELECT pg_temp.must_fail('permission grant: needs the granting admin', $q$INSERT INTO permission_grants (id,"userId",permission,"scopeLevel",reason) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','x','NATIONAL','r')$q$, 'null value');
SELECT pg_temp.must_fail('permission grant: scope mismatch', $q$INSERT INTO permission_grants (id,"userId",permission,"scopeLevel",reason,"grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','x','STATE','r','00000000-0000-7000-8000-000000000012')$q$, 'scope_check');
SELECT pg_temp.must_fail('permission grant: expiry before creation', $q$INSERT INTO permission_grants (id,"userId",permission,"scopeLevel",reason,"grantedById","expiresAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','x','NATIONAL','r','00000000-0000-7000-8000-000000000012',now() - interval '1 day')$q$, 'expiry_check');
SELECT pg_temp.must_fail('department: level/scope mismatch', $q$INSERT INTO departments (id,code,level,name,"updatedAt") VALUES (gen_random_uuid(),'D1','STATE','{"en":"x"}',now())$q$, 'scope_check');

-- ===== G3: complaints =====
SELECT pg_temp.must_fail('assignment: two active assignments', $q$INSERT INTO grievance_assignments (id,"grievanceId","assignedToId",level) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000091','00000000-0000-7000-8000-000000000012','PANCHAYAT')$q$, 'unique');
SELECT pg_temp.must_pass('assignment: reassignment syncs grievances.assignedToId',
  $q$UPDATE grievance_assignments SET "endedAt" = now(), "endReason" = 'REASSIGNED' WHERE "endedAt" IS NULL;
     INSERT INTO grievance_assignments (id,"grievanceId","assignedToId",level) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000091','00000000-0000-7000-8000-000000000012','TALUKA');
     DO $d$ BEGIN IF (SELECT "assignedToId" FROM grievances) <> '00000000-0000-7000-8000-000000000012' THEN RAISE EXCEPTION 'not synced'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('assignment: ended without reason', $q$UPDATE grievance_assignments SET "endedAt" = now() WHERE "endedAt" IS NULL$q$, 'end_reason_check');
SELECT pg_temp.must_pass('action plan: two steps',
  $q$INSERT INTO grievance_actions (id,"grievanceId",sequence,description,"languageCode","responsibleUserId","responsibleName",status,"updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000091',1,'Inspect pipeline','en','00000000-0000-7000-8000-000000000011',NULL,'IN_PROGRESS',now()),
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000091',2,'Replace valve','en',NULL,'Contractor','PLANNED',now())$q$);
SELECT pg_temp.must_fail('action plan: no owner', $q$UPDATE grievance_actions SET "responsibleName" = NULL WHERE sequence = 2$q$, 'owner_check|null value');
SELECT pg_temp.must_fail('action plan: duplicate sequence', $q$INSERT INTO grievance_actions (id,"grievanceId",sequence,description,"languageCode","responsibleName",status,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000091',1,'x','en','Contractor','PLANNED',now())$q$, 'unique');
SELECT pg_temp.must_fail('action plan: completed without date', $q$UPDATE grievance_actions SET status = 'COMPLETED' WHERE sequence = 1$q$, 'completion_check');
SELECT pg_temp.must_fail('issue template from another category', $q$INSERT INTO grievance_categories (id,code,name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000e1','ROADS','{"en":"Roads"}',now());
   INSERT INTO grievance_issue_templates (id,"categoryId",code,title,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000000e2','00000000-0000-7000-8000-0000000000e1','POTHOLE','{"en":"Pothole"}',now());
   UPDATE grievances SET "issueTemplateId" = '00000000-0000-7000-8000-0000000000e2'$q$, 'foreign key');
SELECT pg_temp.must_fail('grievance events are append-only', $q$UPDATE grievance_events SET note = 'edited'$q$, 'append-only');
SELECT pg_temp.must_fail('grievance events cannot be deleted', $q$DELETE FROM grievance_events$q$, 'append-only');
SELECT pg_temp.must_fail('consents are append-only', $q$UPDATE consents SET granted = false$q$, 'append-only');

-- ===== G4: verification workflow =====
SELECT pg_temp.must_pass('workflow: submit by talati',
  $q$INSERT INTO verification_records ("entityType","entityId","gramPanchayatId",action,"fromStatus","toStatus","actorId","actorRole","actorScopeLevel","snapshotHash") VALUES
     ('project','00000000-0000-7000-8000-000000000071','00000000-0000-7000-8000-000000000004','SUBMITTED','DRAFT','SUBMITTED','00000000-0000-7000-8000-000000000011','TALATI','PANCHAYAT',repeat('a',64))$q$);
SELECT pg_temp.must_fail('workflow: submitter cannot approve own submission',
  $q$INSERT INTO verification_records ("entityType","entityId","gramPanchayatId",action,"fromStatus","toStatus","actorId","actorRole","actorScopeLevel","snapshotHash") VALUES
     ('project','00000000-0000-7000-8000-000000000071','00000000-0000-7000-8000-000000000004','APPROVED','SUBMITTED','APPROVED','00000000-0000-7000-8000-000000000011','TALATI','PANCHAYAT',repeat('a',64))$q$, 'Separation of duties');
SELECT pg_temp.must_pass('workflow: another officer approves',
  $q$INSERT INTO verification_records ("entityType","entityId","gramPanchayatId",action,"fromStatus","toStatus","actorId","actorRole","actorScopeLevel","snapshotHash") VALUES
     ('project','00000000-0000-7000-8000-000000000071','00000000-0000-7000-8000-000000000004','APPROVED','SUBMITTED','APPROVED','00000000-0000-7000-8000-000000000012','SUPER_ADMIN','NATIONAL',repeat('b',64))$q$);
SELECT pg_temp.must_fail('workflow: bad snapshot hash', $q$INSERT INTO verification_records ("entityType","entityId",action,"fromStatus","toStatus","actorId","actorRole","actorScopeLevel","snapshotHash") VALUES ('project','00000000-0000-7000-8000-000000000071','SUBMITTED','DRAFT','SUBMITTED','00000000-0000-7000-8000-000000000011','TALATI','PANCHAYAT','nothex')$q$, 'hash_check');
SELECT pg_temp.must_fail('workflow: records are append-only', $q$UPDATE verification_records SET comment = 'x'$q$, 'append-only');
SELECT pg_temp.must_fail('workflow: records cannot be truncated', $q$TRUNCATE verification_records$q$, 'append-only');
SELECT pg_temp.must_fail('workflow policy: duplicate platform policy', $q$INSERT INTO workflow_policies (id,"contentType","updatedAt") VALUES (gen_random_uuid(),'expense',now()),(gen_random_uuid(),'expense',now())$q$, 'unique');
SELECT pg_temp.must_fail('workflow policy: panchayat verification level', $q$INSERT INTO workflow_policies (id,"contentType","verificationLevel","updatedAt") VALUES (gen_random_uuid(),'budget','PANCHAYAT',now())$q$, 'level_check');
SELECT pg_temp.must_fail('translation revisions are append-only', $q$INSERT INTO translation_revisions ("entityType","entityId","fieldKey","languageCode",source,"newValue") VALUES ('project','00000000-0000-7000-8000-000000000071','title','gu','MANUAL','x');
   DELETE FROM translation_revisions$q$, 'append-only');

-- ===== G5 finance, G6 soft-delete-aware uniqueness =====
SELECT pg_temp.must_fail('finance: published expense cannot be edited', $q$UPDATE expenses SET amount = 1$q$, 'published');
SELECT pg_temp.must_fail('finance: published expense cannot be deleted', $q$DELETE FROM expenses$q$, 'published');
SELECT pg_temp.must_fail('finance: published allocation cannot be edited', $q$UPDATE fund_allocations SET "sanctionedAmount" = 1 WHERE id = '00000000-0000-7000-8000-000000000064'$q$, 'published');
SELECT pg_temp.must_fail('finance: published budget lines are frozen', $q$UPDATE budget_lines SET "estimatedAmount" = 1$q$, 'published budget');
SELECT pg_temp.must_fail('finance: no new lines in a published budget', $q$INSERT INTO budget_lines (id,"budgetId",direction,head,"estimatedAmount","updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000061','EXPENDITURE','{"en":"x"}',1,now())$q$, 'published budget');
SELECT pg_temp.must_pass('finance: draft allocation is editable', $q$UPDATE fund_allocations SET "sanctionedAmount" = 110000 WHERE id = '00000000-0000-7000-8000-000000000065'$q$);
SELECT pg_temp.must_pass('finance: reversal of a published expense',
  $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","entryType","reversalOfId","correctionReason","updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000000f1','00000000-0000-7000-8000-000000000004','2025-26','CIVIL_WORKS','{"en":"Reversal of V-001"}',120000,'2025-07-10','REVERSAL','00000000-0000-7000-8000-000000000075','Wrong voucher',now())$q$);
SELECT pg_temp.must_fail('finance: second reversal of the same entry', $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","entryType","reversalOfId","correctionReason","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','CIVIL_WORKS','{"en":"x"}',120000,'2025-07-10','REVERSAL','00000000-0000-7000-8000-000000000075','again',now())$q$, 'unique');
SELECT pg_temp.must_fail('finance: reversal amount differs', $q$INSERT INTO fund_allocations (id,"gramPanchayatId","financialYear","fundSourceId","sanctionedAmount","entryType","reversalOfId","correctionReason","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','00000000-0000-7000-8000-000000000060',1,'REVERSAL','00000000-0000-7000-8000-000000000064','x',now())$q$, 'same amount');
SELECT pg_temp.must_fail('finance: reversal of a draft', $q$INSERT INTO fund_allocations (id,"gramPanchayatId","financialYear","fundSourceId","sanctionedAmount","entryType","reversalOfId","correctionReason","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','00000000-0000-7000-8000-000000000060',110000,'REVERSAL','00000000-0000-7000-8000-000000000065','x',now())$q$, 'Only a PUBLISHED');
SELECT pg_temp.must_fail('finance: reversal without a reason', $q$INSERT INTO fund_allocations (id,"gramPanchayatId","financialYear","fundSourceId","sanctionedAmount","entryType","reversalOfId","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','00000000-0000-7000-8000-000000000060',300000,'REVERSAL','00000000-0000-7000-8000-000000000064',now())$q$, 'reason_check');
SELECT pg_temp.must_fail('finance: reversal across Panchayats', $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","entryType","reversalOfId","correctionReason","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-0000000000a4','2025-26','CIVIL_WORKS','{"en":"x"}',120000,'2025-07-10','REVERSAL','00000000-0000-7000-8000-000000000075','x',now())$q$, 'foreign key|unique');
SELECT pg_temp.must_fail('finance: ORIGINAL with reversalOfId', $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","reversalOfId","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','CIVIL_WORKS','{"en":"x"}',1,'2025-07-10','00000000-0000-7000-8000-000000000075',now())$q$, 'reversal_link_check');
SELECT pg_temp.must_fail('finance: duplicate voucher number', $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","voucherNumber","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','CIVIL_WORKS','{"en":"x"}',1,'2025-07-10','V-001',now())$q$, 'expenses_voucher_key');
SELECT pg_temp.must_pass('finance: same voucher number in another year', $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","voucherNumber","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2026-27','CIVIL_WORKS','{"en":"x"}',1,'2026-07-10','V-001',now())$q$);
SELECT pg_temp.must_fail('finance: expense amount must be positive', $q$INSERT INTO expenses (id,"gramPanchayatId","financialYear",category,description,amount,"paymentDate","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','CIVIL_WORKS','{"en":"x"}',0,'2025-07-10',now())$q$, 'check');
SELECT pg_temp.must_fail('finance: bad financial year', $q$INSERT INTO revenue_receipts (id,"gramPanchayatId","financialYear","revenueType",amount,"periodStart","periodEnd","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-27','PROPERTY_TAX',10,'2025-04-01','2025-06-30',now())$q$, 'fy_check');
SELECT pg_temp.must_fail('finance: receipt period reversed', $q$INSERT INTO revenue_receipts (id,"gramPanchayatId","financialYear","revenueType",amount,"periodStart","periodEnd","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26','PROPERTY_TAX',10,'2025-06-30','2025-04-01',now())$q$, 'period_check');
SELECT pg_temp.must_fail('finance: duplicate release installment', $q$INSERT INTO fund_releases (id,"gramPanchayatId","allocationId","installmentNumber",amount,"releasedOn","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000064',1,10,'2025-08-01',now())$q$, 'fund_releases_installment_key');
SELECT pg_temp.must_fail('finance: release of another Panchayat''s allocation', $q$INSERT INTO fund_releases (id,"gramPanchayatId","allocationId","installmentNumber",amount,"releasedOn","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-0000000000a4','00000000-0000-7000-8000-000000000064',2,10,'2025-08-01',now())$q$, 'foreign key');
SELECT pg_temp.must_pass('finance: revised budget v2 supersedes v1', $q$INSERT INTO budgets (id,"gramPanchayatId","financialYear",version,kind,"supersedesId","updatedAt") VALUES
     ('00000000-0000-7000-8000-0000000000f2','00000000-0000-7000-8000-000000000004','2025-26',2,'REVISED','00000000-0000-7000-8000-000000000061',now())$q$);
SELECT pg_temp.must_fail('finance: duplicate budget version', $q$INSERT INTO budgets (id,"gramPanchayatId","financialYear",version,kind,"supersedesId","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2025-26',2,'REVISED','00000000-0000-7000-8000-0000000000f2',now())$q$, 'unique');
SELECT pg_temp.must_fail('finance: REVISED budget without predecessor', $q$INSERT INTO budgets (id,"gramPanchayatId","financialYear",version,kind,"updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','2026-27',1,'REVISED',now())$q$, 'version_check');
SELECT pg_temp.must_fail('finance: duplicate project work code', $q$INSERT INTO projects (id,"gramPanchayatId","workCode",title,category,"financialYear","estimatedCost","updatedAt") VALUES
     (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','WC-1','{"en":"x"}','ROADS','2025-26',1,now())$q$, 'projects_work_code_key');

SELECT pg_temp.must_pass('G6: work code reusable after soft delete', $q$UPDATE projects SET "deletedAt" = now() WHERE id = '00000000-0000-7000-8000-000000000071' ;
   UPDATE projects SET "workCode" = 'WC-2' WHERE id = '00000000-0000-7000-8000-000000000071';
   INSERT INTO projects (id,"gramPanchayatId","workCode",title,category,"financialYear","estimatedCost","updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','WC-2','{"en":"x"}','ROADS','2025-26',1,now())$q$);
SELECT pg_temp.must_pass('G6: resolution number reusable after soft delete', $q$INSERT INTO resolutions (id,"gramPanchayatId","resolutionNumber",title,text,"deletedAt","updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','R-2/2025','{"en":"x"}','{"en":"x"}',now(),now());
   INSERT INTO resolutions (id,"gramPanchayatId","resolutionNumber",title,text,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','R-2/2025','{"en":"x"}','{"en":"x"}',now())$q$);
SELECT pg_temp.must_fail('G6: duplicate live resolution number', $q$INSERT INTO resolutions (id,"gramPanchayatId","resolutionNumber",title,text,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000004','R-2/2025','{"en":"x"}','{"en":"x"}',now())$q$, 'resolutions_number_key');
SELECT pg_temp.must_fail('G6: phone must be E.164', $q$UPDATE users SET phone = '9800000001' WHERE id = '00000000-0000-7000-8000-000000000010'$q$, 'users_phone_check');
SELECT pg_temp.must_fail('G6: tombstone only on a deleted user', $q$UPDATE users SET phone = 'erased:' || replace(id::text,'-','') WHERE id = '00000000-0000-7000-8000-000000000010'$q$, 'users_phone_check');
SELECT pg_temp.must_pass('G6: erased citizen''s number can be registered again', $q$UPDATE users SET "deletedAt" = now(), status = 'DELETED', phone = 'erased:' || replace(id::text,'-',''), "fullName" = NULL WHERE id = '00000000-0000-7000-8000-000000000010';
   INSERT INTO users (id, phone, "updatedAt") VALUES (gen_random_uuid(), '+919800000001', now())$q$);

-- ===== Audit log integrity =====
SELECT pg_temp.must_pass('audit: new rows extend the chain',
  $q$CREATE TEMP TABLE audit_before AS SELECT count(*) AS n FROM audit_logs;
     INSERT INTO audit_logs ("actorId", action, "entityType", "entityId") VALUES ('00000000-0000-7000-8000-000000000012','UPDATE','Budget','b1'), (NULL,'LOGIN','User','u1');
     DO $d$ BEGIN IF audit_logs_verify_chain() IS NOT NULL OR (SELECT count(*) FROM audit_logs) <> (SELECT n + 2 FROM audit_before) THEN RAISE EXCEPTION 'chain broken'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('audit: rows are append-only', $q$UPDATE audit_logs SET action = 'X'$q$, 'append-only|audit');
SELECT pg_temp.must_pass('audit: tampering (as superuser, trigger bypassed) is detected',
  $q$ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete;
     UPDATE audit_logs SET action = 'TAMPERED' WHERE id = 2;
     ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update_delete;
     DO $d$ BEGIN IF audit_logs_verify_chain() IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'tamper not detected: %', audit_logs_verify_chain(); END IF; END $d$$q$);
