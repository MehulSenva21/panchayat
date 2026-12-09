-- Tests for v0.3 (approval round 3, items 1 and 2): configurable RBAC with the new roles, and
-- notification settings, preferences, targeting and FCM delivery records. Runs after
-- media-and-admin-checks.sql (reuses its pg_temp helpers and rows).
-- Ids: state ...001, Panchayat ...004, village ...005, ward ...006 (in village ...005),
-- citizen ...010, Talati ...011, super admin ...012, falia ...0c6 (village ...005, no ward).

-- ===== Permissions catalogue and default role permissions =====
SELECT pg_temp.eq('rbac: catalogue seeded', (SELECT count(*) FROM permissions), 39::bigint);
SELECT pg_temp.eq('rbac: every permission described in English and Gujarati',
  (SELECT count(*) FROM permissions WHERE description ? 'en' AND description ? 'gu'), 39::bigint);
SELECT pg_temp.eq('rbac: SUPER_ADMIN holds every permission by default',
  (SELECT count(*) FROM role_permissions WHERE role = 'SUPER_ADMIN' AND "stateId" IS NULL), 39::bigint);
SELECT pg_temp.eq('rbac: STATE_ADMIN cannot add platform languages by default',
  (SELECT count(*) FROM role_permissions WHERE role = 'STATE_ADMIN' AND "permissionKey" = 'localization.languages.manage'), 0::bigint);
SELECT pg_temp.eq('rbac: new roles have default permissions',
  (SELECT count(DISTINCT role) FROM role_permissions WHERE role IN ('FINANCE_MANAGER','CONTENT_MANAGER','DEPARTMENT_OFFICER','AUDITOR','VILLAGER')), 5::bigint);
SELECT pg_temp.eq('rbac: no designation or staff role holds an administrative permission',
  (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.key = rp."permissionKey"
    WHERE p."isAdministrative" AND rp.role NOT IN ('SUPER_ADMIN','STATE_ADMIN','DISTRICT_ADMIN','TALUKA_ADMIN','PANCHAYAT_ADMIN')), 0::bigint);
SELECT pg_temp.eq('rbac: AUDITOR holds only read-only permissions',
  (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.key = rp."permissionKey" WHERE rp.role = 'AUDITOR' AND NOT p."isReadOnly"), 0::bigint);
SELECT pg_temp.eq('rbac: SARPANCH approves but does not administer users',
  (SELECT string_agg("permissionKey", ',' ORDER BY "permissionKey") FROM role_permissions
    WHERE role = 'SARPANCH' AND "permissionKey" IN ('content.approve','finance.approve','users.manage','roles.assign')), 'content.approve,finance.approve');

SELECT pg_temp.must_fail('rbac: SARPANCH cannot be given an administrative permission',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "updatedAt") VALUES (gen_random_uuid(), 'SARPANCH', 'users.manage', now())$q$, 'Administrative permission');
SELECT pg_temp.must_fail('rbac: a state cannot give TALATI role assignment either',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "stateId", "updatedAt") VALUES (gen_random_uuid(), 'TALATI', 'roles.assign', '00000000-0000-7000-8000-000000000001', now())$q$, 'Administrative permission');
SELECT pg_temp.must_fail('rbac: VILLAGER cannot hold an administrative permission',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "updatedAt") VALUES (gen_random_uuid(), 'VILLAGER', 'geography.manage', now())$q$, 'Administrative permission');
SELECT pg_temp.must_fail('rbac: AUDITOR cannot hold a write permission',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "stateId", "updatedAt") VALUES (gen_random_uuid(), 'AUDITOR', 'finance.create', '00000000-0000-7000-8000-000000000001', now())$q$, 'read-only');
SELECT pg_temp.must_fail('rbac: platform defaults cannot be REVOKE rows',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", effect, "updatedAt") VALUES (gen_random_uuid(), 'OPERATOR', 'reports.read', 'REVOKE', now())$q$, 'effect_check');
SELECT pg_temp.must_pass('rbac: Gujarat withdraws a default from TALATI (state override, audited)',
  $q$SELECT set_config('app.actor_id', '00000000-0000-7000-8000-000000000012', true);
     INSERT INTO role_permissions (id, role, "permissionKey", "stateId", effect, "updatedById", "updatedAt") VALUES (gen_random_uuid(), 'TALATI', 'finance.publish', '00000000-0000-7000-8000-000000000001', 'REVOKE', '00000000-0000-7000-8000-000000000012', now());
     DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE "entityType" = 'role_permissions' AND action = 'role_permissions.insert'
          AND "actorId" = '00000000-0000-7000-8000-000000000012' AND changes -> 'after' ->> 'effect' = 'REVOKE') THEN RAISE EXCEPTION 'override not audited'; END IF; END $d$$q$);
SELECT pg_temp.must_pass('rbac: a state grants an extra non-administrative permission',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "stateId", "updatedAt") VALUES (gen_random_uuid(), 'CONTENT_MANAGER', 'media.publish', '00000000-0000-7000-8000-000000000001', now())$q$);
SELECT pg_temp.must_fail('rbac: one override per role, permission and state',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "stateId", "updatedAt") VALUES (gen_random_uuid(), 'CONTENT_MANAGER', 'media.publish', '00000000-0000-7000-8000-000000000001', now())$q$, 'unique');
SELECT pg_temp.must_fail('rbac: one platform default per role and permission',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "updatedAt") VALUES (gen_random_uuid(), 'TALATI', 'content.create', now())$q$, 'unique');
SELECT pg_temp.must_fail('rbac: role permission must be in the catalogue',
  $q$INSERT INTO role_permissions (id, role, "permissionKey", "updatedAt") VALUES (gen_random_uuid(), 'TALATI', 'finance.delete-everything', now())$q$, 'foreign key');
SELECT pg_temp.must_fail('rbac: individual grant must be in the catalogue',
  $q$INSERT INTO permission_grants (id,"userId",permission,"scopeLevel",reason,"grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','no.such','NATIONAL','r','00000000-0000-7000-8000-000000000012')$q$, 'foreign key');
SELECT pg_temp.must_pass('rbac: an administrator can still authorise one person explicitly (audited)',
  $q$INSERT INTO permission_grants (id,"userId",permission,"scopeLevel","gramPanchayatId",reason,"grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','users.manage','PANCHAYAT','00000000-0000-7000-8000-000000000004','TDO order 7/2026','00000000-0000-7000-8000-000000000012');
     DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'permission_grants.insert' AND "gramPanchayatId" = '00000000-0000-7000-8000-000000000004') THEN RAISE EXCEPTION 'grant not audited'; END IF; END $d$$q$);
SELECT pg_temp.must_fail('rbac: permission key format',
  $q$INSERT INTO permissions (key, description, "updatedAt") VALUES ('Finance Delete', '{"en":"x","gu":"ક"}', now())$q$, 'key_check');
SELECT pg_temp.must_fail('rbac: permission cannot be both administrative and read-only',
  $q$INSERT INTO permissions (key, description, "isAdministrative", "isReadOnly", "updatedAt") VALUES ('x.y', '{"en":"x"}', true, true, now())$q$, 'kind_check');
SELECT pg_temp.must_fail('rbac: permission needs a description',
  $q$INSERT INTO permissions (key, description, "updatedAt") VALUES ('x.z', '{}', now())$q$, 'nonempty');
SELECT pg_temp.must_fail('rbac: reclassifying a permission held by designations as administrative',
  $q$UPDATE permissions SET "isAdministrative" = true WHERE key = 'content.approve'$q$, 'non-administrator roles');
SELECT pg_temp.must_fail('rbac: a permission in use cannot be deleted',
  $q$DELETE FROM permissions WHERE key = 'content.approve'$q$, 'foreign key');

-- ===== Role assignments: new roles, scopes, departments =====
SELECT pg_temp.must_fail('role: VILLAGER is implicit and never stored',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','VILLAGER','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012')$q$, 'villager_check');
SELECT pg_temp.must_fail('role: DEPARTMENT_OFFICER needs a department',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','DEPARTMENT_OFFICER','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012')$q$, 'department_check');
SELECT pg_temp.must_fail('role: only DEPARTMENT_OFFICER names a department',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","departmentId","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','WARD_MEMBER','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000001c1','00000000-0000-7000-8000-000000000012')$q$, 'department_check');
SELECT pg_temp.must_fail('role: officer cannot join a merged legacy department',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","departmentId","grantedById") SELECT gen_random_uuid(),'00000000-0000-7000-8000-000000000010','DEPARTMENT_OFFICER','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004',id,'00000000-0000-7000-8000-000000000012' FROM departments WHERE "reviewStatus" = 'MERGED' LIMIT 1$q$, 'was merged');
SELECT pg_temp.must_pass('role: DEPARTMENT_OFFICER of the Rural Development department for one Panchayat (audited)',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","departmentId","grantedById") VALUES ('00000000-0000-7000-8000-0000000003a1','00000000-0000-7000-8000-000000000010','DEPARTMENT_OFFICER','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000001c1','00000000-0000-7000-8000-000000000012');
     DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'role_assignments.insert' AND "entityId" = '00000000-0000-7000-8000-0000000003a1' AND "gramPanchayatId" = '00000000-0000-7000-8000-000000000004') THEN RAISE EXCEPTION 'assignment not audited'; END IF; END $d$$q$);
SELECT pg_temp.must_pass('role: FINANCE_MANAGER (Panchayat), CONTENT_MANAGER (state), AUDITOR (district) - one person, several roles',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","stateId","districtId","gramPanchayatId","scopeKey","grantedById") VALUES
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','FINANCE_MANAGER','PANCHAYAT',NULL,NULL,'00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012'),
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','CONTENT_MANAGER','STATE','00000000-0000-7000-8000-000000000001',NULL,NULL,'STATE:00000000-0000-7000-8000-000000000001','00000000-0000-7000-8000-000000000012'),
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','AUDITOR','DISTRICT',NULL,'00000000-0000-7000-8000-000000000002',NULL,'DISTRICT:00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-000000000012')$q$);
SELECT pg_temp.must_fail('role: FINANCE_MANAGER cannot be national',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','FINANCE_MANAGER','NATIONAL','NATIONAL:ALL','00000000-0000-7000-8000-000000000012')$q$, 'role_scope_check');
SELECT pg_temp.must_fail('role: CONTENT_MANAGER only at state or Panchayat',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","districtId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','CONTENT_MANAGER','DISTRICT','00000000-0000-7000-8000-000000000002','DISTRICT:00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-000000000012')$q$, 'role_scope_check');
SELECT pg_temp.must_fail('role: AUDITOR cannot be national',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','AUDITOR','NATIONAL','NATIONAL:ALL','00000000-0000-7000-8000-000000000012')$q$, 'role_scope_check');
SELECT pg_temp.must_fail('role: STATE_ADMIN only at state scope',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey","grantedById") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','STATE_ADMIN','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000012')$q$, 'role_scope_check');
SELECT pg_temp.must_fail('role: new roles also need a granting administrator',
  $q$INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId","scopeKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','FINANCE_MANAGER','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004')$q$, 'granted by an administrator');
SELECT pg_temp.must_pass('role: revocation is audited with before and after',
  $q$SELECT set_config('app.actor_id', '00000000-0000-7000-8000-000000000012', true);
     UPDATE role_assignments SET "revokedAt" = now(), "revokedById" = '00000000-0000-7000-8000-000000000012', "revokeReason" = 'Transferred' WHERE id = '00000000-0000-7000-8000-0000000003a1';
     DO $d$ BEGIN IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'role_assignments.update' AND "entityId" = '00000000-0000-7000-8000-0000000003a1'
          AND changes -> 'before' ->> 'revokedAt' IS NULL AND changes -> 'after' ->> 'revokedAt' IS NOT NULL) THEN RAISE EXCEPTION 'revocation not audited'; END IF; END $d$$q$);
-- (constraint-checks.sql deliberately tampered with row 2, so check every link after it.)
SELECT pg_temp.eq('rbac: RBAC audit rows extend the hash chain',
  (SELECT count(*) FROM (SELECT a.*, lag(a.hash) OVER (ORDER BY a.id) AS expected_prev FROM audit_logs a) r
    WHERE r.id > 2 AND (r."prevHash" IS DISTINCT FROM r.expected_prev OR r.hash <> audit_log_row_hash(r."prevHash", r.id, r."actorId", r."actorRoles",
          r.action, r."entityType", r."entityId", r."gramPanchayatId", r.changes, r."ipAddress", r."userAgent", r."requestId", r."createdAt"))), 0::bigint);

-- ===== Users: home ward, and RESTRICT on composite keys =====
SELECT pg_temp.must_pass('user: home ward in the home village',
  $q$UPDATE users SET "homeWardId" = '00000000-0000-7000-8000-000000000006' WHERE id = '00000000-0000-7000-8000-000000000010'$q$);
SELECT pg_temp.must_fail('user: home ward from another village',
  $q$INSERT INTO villages (id,"gramPanchayatId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000003b1','00000000-0000-7000-8000-000000000004','{"en":"V5"}',now());
     UPDATE users SET "homeVillageId" = '00000000-0000-7000-8000-0000000003b1' WHERE id = '00000000-0000-7000-8000-000000000010'$q$, 'another village');
SELECT pg_temp.must_fail('user: home ward from another Panchayat',
  $q$INSERT INTO wards (id,"gramPanchayatId",number,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000003b2','00000000-0000-7000-8000-0000000000a4',1,now());
     UPDATE users SET "homeWardId" = '00000000-0000-7000-8000-0000000003b2' WHERE id = '00000000-0000-7000-8000-000000000010'$q$, 'foreign key');
SELECT pg_temp.must_fail('user: home village needs a home Panchayat',
  $q$UPDATE users SET "homeVillageId" = '00000000-0000-7000-8000-000000000005' WHERE id = '00000000-0000-7000-8000-000000000011'$q$, 'home_place_check');
SELECT pg_temp.must_pass('user: home in a new village and ward',
  $q$INSERT INTO villages (id,"gramPanchayatId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000003b4','00000000-0000-7000-8000-000000000004','{"en":"Navagam","gu":"નવાગામ"}',now());
     INSERT INTO wards (id,"gramPanchayatId","villageId",number,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000003b5','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000003b4',9,now());
     UPDATE users SET "homePanchayatId" = '00000000-0000-7000-8000-000000000004', "homeVillageId" = '00000000-0000-7000-8000-0000000003b4', "homeWardId" = '00000000-0000-7000-8000-0000000003b5' WHERE id = '00000000-0000-7000-8000-000000000011'$q$);
SELECT pg_temp.must_fail('user: a ward with residents cannot move to another village',
  $q$INSERT INTO villages (id,"gramPanchayatId",name,"updatedAt") VALUES ('00000000-0000-7000-8000-0000000003b3','00000000-0000-7000-8000-000000000004','{"en":"V6"}',now());
     UPDATE wards SET "villageId" = '00000000-0000-7000-8000-0000000003b3' WHERE id = '00000000-0000-7000-8000-0000000003b5'$q$, 'used with another village');
SELECT pg_temp.must_fail('fk restrict: deleting a ward someone lives in is refused (was SET NULL in v0.2)',
  $q$DELETE FROM wards WHERE id = '00000000-0000-7000-8000-0000000003b5'$q$, 'foreign key');
SELECT pg_temp.must_fail('fk restrict: deleting a home village is refused',
  $q$UPDATE users SET "homeWardId" = NULL WHERE id = '00000000-0000-7000-8000-000000000011';
     DELETE FROM wards WHERE id = '00000000-0000-7000-8000-0000000003b5';
     DELETE FROM villages WHERE id = '00000000-0000-7000-8000-0000000003b4'$q$, 'foreign key');
SELECT pg_temp.eq('fk restrict: home Panchayat untouched',
  (SELECT "homePanchayatId" FROM users WHERE id = '00000000-0000-7000-8000-000000000011'), '00000000-0000-7000-8000-000000000004'::uuid);

-- ===== Notification settings and preferences =====
SELECT pg_temp.must_pass('notify: quiet hours 22:00-06:00',
  $q$INSERT INTO notification_settings ("userId","quietHoursStart","quietHoursEnd","updatedAt") VALUES ('00000000-0000-7000-8000-000000000010',1320,360,now())$q$);
SELECT pg_temp.must_fail('notify: quiet hours need both ends',
  $q$UPDATE notification_settings SET "quietHoursEnd" = NULL WHERE "userId" = '00000000-0000-7000-8000-000000000010'$q$, 'quiet_hours_check');
SELECT pg_temp.must_fail('notify: quiet hours within a day',
  $q$UPDATE notification_settings SET "quietHoursStart" = 1440 WHERE "userId" = '00000000-0000-7000-8000-000000000010'$q$, 'quiet_hours_check');
SELECT pg_temp.must_pass('notify: global opt-out of push',
  $q$UPDATE notification_settings SET "pushEnabled" = false WHERE "userId" = '00000000-0000-7000-8000-000000000010';
     UPDATE notification_settings SET "pushEnabled" = true WHERE "userId" = '00000000-0000-7000-8000-000000000010'$q$);
SELECT pg_temp.must_pass('notify: per-type preferences (incl. new FINANCE_UPDATE type)',
  $q$INSERT INTO notification_preferences ("userId",type,"pushEnabled","inAppEnabled","updatedAt") VALUES
       ('00000000-0000-7000-8000-000000000010','ANNOUNCEMENT',false,true,now()),
       ('00000000-0000-7000-8000-000000000010','FINANCE_UPDATE',true,true,now())$q$);
SELECT pg_temp.must_fail('notify: security notices cannot be switched off',
  $q$INSERT INTO notification_preferences ("userId",type,"pushEnabled","updatedAt") VALUES ('00000000-0000-7000-8000-000000000010','SYSTEM',false,now())$q$, 'system_check');
SELECT pg_temp.must_fail('notify: one preference per type',
  $q$INSERT INTO notification_preferences ("userId",type,"updatedAt") VALUES ('00000000-0000-7000-8000-000000000010','ANNOUNCEMENT',now())$q$, 'unique|pkey');

-- ===== Subscriptions (village, ward, locality) =====
SELECT pg_temp.must_pass('notify: subscribe to Panchayat, village, ward and falia',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","villageId","wardId","localityId","targetKey") VALUES
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','PANCHAYAT','00000000-0000-7000-8000-000000000004',NULL,NULL,NULL,'PANCHAYAT:00000000-0000-7000-8000-000000000004'),
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','VILLAGE','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005',NULL,NULL,'VILLAGE:00000000-0000-7000-8000-000000000005'),
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','WARD','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','00000000-0000-7000-8000-000000000006',NULL,'WARD:00000000-0000-7000-8000-000000000006'),
       (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','LOCALITY','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005',NULL,'00000000-0000-7000-8000-0000000000c6','LOCALITY:00000000-0000-7000-8000-0000000000c6')$q$);
SELECT pg_temp.must_fail('notify: USER is a broadcast target, not a subscription',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","targetKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','USER','00000000-0000-7000-8000-000000000004','USER:00000000-0000-7000-8000-000000000004')$q$, 'target_check');
SELECT pg_temp.must_fail('notify: a VILLAGE subscription names no ward',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","villageId","wardId","targetKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','VILLAGE','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','00000000-0000-7000-8000-000000000006','VILLAGE:00000000-0000-7000-8000-000000000006')$q$, 'target_check|target_key_check');
SELECT pg_temp.must_fail('notify: forged target key',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","villageId","targetKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','VILLAGE','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005','VILLAGE:ALL')$q$, 'target_key_check');
SELECT pg_temp.must_fail('notify: duplicate subscription',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","targetKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','PANCHAYAT','00000000-0000-7000-8000-000000000004','PANCHAYAT:00000000-0000-7000-8000-000000000004')$q$, 'unique');
SELECT pg_temp.must_fail('notify: village of another Panchayat',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","villageId","targetKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','VILLAGE','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000000a5','VILLAGE:00000000-0000-7000-8000-0000000000a5')$q$, 'foreign key');
SELECT pg_temp.must_fail('notify: falia with the wrong village',
  $q$INSERT INTO notification_subscriptions (id,"userId",level,"gramPanchayatId","villageId","localityId","targetKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','LOCALITY','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-0000000003b4','00000000-0000-7000-8000-0000000000c6','LOCALITY:00000000-0000-7000-8000-0000000000c6')$q$, 'requires its own village');
SELECT pg_temp.must_fail('notify: a falia with subscribers cannot move village',
  $q$UPDATE localities SET "villageId" = '00000000-0000-7000-8000-0000000003b4' WHERE id = '00000000-0000-7000-8000-0000000000c6'$q$, 'in use|foreign key|another village');

-- ===== Broadcasts and deliveries =====
SELECT pg_temp.must_pass('notify: Panchayat, ward, falia and single-user broadcasts in Gujarati and English',
  $q$INSERT INTO notification_broadcasts (id,type,"targetLevel","gramPanchayatId","villageId","wardId","localityId","targetUserId",title,body,"sourceType","sourceId","dedupeKey","updatedAt") VALUES
       ('00000000-0000-7000-8000-0000000003c1','MEETING','PANCHAYAT','00000000-0000-7000-8000-000000000004',NULL,NULL,NULL,NULL,'{"en":"Gram Sabha","gu":"ગ્રામ સભા"}','{"en":"Meeting on Monday","gu":"સોમવારે બેઠક"}','gram-sabha-meeting',gen_random_uuid(),'meeting:1',now()),
       ('00000000-0000-7000-8000-0000000003c2','PROJECT_UPDATE','WARD','00000000-0000-7000-8000-000000000004',NULL,'00000000-0000-7000-8000-000000000006',NULL,NULL,'{"gu":"રસ્તાનું કામ"}','{"gu":"કામ શરૂ થયું"}',NULL,NULL,'project:1:ward',now()),
       ('00000000-0000-7000-8000-0000000003c3','EVENT','LOCALITY','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000005',NULL,'00000000-0000-7000-8000-0000000000c6',NULL,'{"en":"Health camp"}','{"en":"Saturday"}',NULL,NULL,'event:1',now()),
       ('00000000-0000-7000-8000-0000000003c4','QUERY_RESPONSE','USER',NULL,NULL,NULL,NULL,'00000000-0000-7000-8000-000000000010','{"en":"Reply"}','{"en":"Your query was answered"}',NULL,NULL,'query:1',now())$q$);
SELECT pg_temp.eq('notify: Gujarati broadcast text preserved',
  (SELECT title ->> 'gu' FROM notification_broadcasts WHERE id = '00000000-0000-7000-8000-0000000003c1'), 'ગ્રામ સભા');
SELECT pg_temp.must_fail('notify: USER broadcast needs its user',
  $q$INSERT INTO notification_broadcasts (id,type,"targetLevel",title,body,"dedupeKey","updatedAt") VALUES (gen_random_uuid(),'SYSTEM','USER','{"en":"x"}','{"en":"x"}','u:2',now())$q$, 'target_check');
SELECT pg_temp.must_fail('notify: Panchayat broadcast needs its Panchayat',
  $q$INSERT INTO notification_broadcasts (id,type,"targetLevel",title,body,"dedupeKey","updatedAt") VALUES (gen_random_uuid(),'ANNOUNCEMENT','PANCHAYAT','{"en":"x"}','{"en":"x"}','p:2',now())$q$, 'target_check');
SELECT pg_temp.must_fail('notify: Panchayat broadcast names no single user',
  $q$INSERT INTO notification_broadcasts (id,type,"targetLevel","gramPanchayatId","targetUserId",title,body,"dedupeKey","updatedAt") VALUES (gen_random_uuid(),'ANNOUNCEMENT','PANCHAYAT','00000000-0000-7000-8000-000000000004','00000000-0000-7000-8000-000000000010','{"en":"x"}','{"en":"x"}','p:3',now())$q$, 'target_check');
SELECT pg_temp.must_fail('notify: ward of another Panchayat',
  $q$INSERT INTO notification_broadcasts (id,type,"targetLevel","gramPanchayatId","wardId",title,body,"dedupeKey","updatedAt") VALUES (gen_random_uuid(),'ANNOUNCEMENT','WARD','00000000-0000-7000-8000-0000000000a4','00000000-0000-7000-8000-000000000006','{"en":"x"}','{"en":"x"}','w:2',now())$q$, 'foreign key');
SELECT pg_temp.must_fail('notify: counts cannot exceed recipients',
  $q$UPDATE notification_broadcasts SET "recipientCount" = 1, "sentCount" = 1, "failedCount" = 1 WHERE id = '00000000-0000-7000-8000-0000000003c1'$q$, 'counts_check');
SELECT pg_temp.must_fail('notify: scheduled broadcast needs a time',
  $q$UPDATE notification_broadcasts SET status = 'SCHEDULED' WHERE id = '00000000-0000-7000-8000-0000000003c1'$q$, 'schedule_check');
SELECT pg_temp.must_fail('notify: blank title',
  $q$UPDATE notification_broadcasts SET title = '{}' WHERE id = '00000000-0000-7000-8000-0000000003c1'$q$, 'nonempty_check|l10n_check');
SELECT pg_temp.must_fail('notify: unregistered language',
  $q$UPDATE notification_broadcasts SET body = '{"xx":"x"}' WHERE id = '00000000-0000-7000-8000-0000000003c1'$q$, 'Unregistered language');
SELECT pg_temp.must_fail('notify: same event is broadcast once',
  $q$INSERT INTO notification_broadcasts (id,type,"targetLevel","gramPanchayatId",title,body,"dedupeKey","updatedAt") VALUES (gen_random_uuid(),'MEETING','PANCHAYAT','00000000-0000-7000-8000-000000000004','{"en":"x"}','{"en":"x"}','meeting:1',now())$q$, 'unique');
SELECT pg_temp.must_pass('notify: fan-out creates one inbox row per user and one delivery per device',
  $q$UPDATE notification_broadcasts SET status = 'SENT', "startedAt" = now(), "completedAt" = now(), "recipientCount" = 1, "sentCount" = 1 WHERE id = '00000000-0000-7000-8000-0000000003c1';
     INSERT INTO notifications (id,"userId",type,title,body,"broadcastId","dedupeKey") VALUES ('00000000-0000-7000-8000-0000000003d1','00000000-0000-7000-8000-000000000010','MEETING','{"en":"Gram Sabha","gu":"ગ્રામ સભા"}','{"gu":"સોમવારે બેઠક"}','00000000-0000-7000-8000-0000000003c1','meeting:1');
     INSERT INTO notification_deliveries (id,"notificationId","deviceTokenId",status,attempts,"providerMessageId","sentAt","updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000003d1','00000000-0000-7000-8000-000000000025','SENT',1,'projects/x/messages/1',now(),now())$q$);
SELECT pg_temp.must_fail('notify: a user gets each event once',
  $q$INSERT INTO notifications (id,"userId",type,title,body,"dedupeKey") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000010','MEETING','{"en":"x"}','{"en":"x"}','meeting:1')$q$, 'unique');
SELECT pg_temp.must_fail('notify: one delivery per notification and device',
  $q$INSERT INTO notification_deliveries (id,"notificationId","deviceTokenId","updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000003d1','00000000-0000-7000-8000-000000000025',now())$q$, 'unique');
SELECT pg_temp.must_fail('notify: SENT delivery records when',
  $q$INSERT INTO notification_deliveries (id,"notificationId",status,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000003d1','SENT',now())$q$, 'sent_check');
SELECT pg_temp.must_fail('notify: attempts are never negative',
  $q$INSERT INTO notification_deliveries (id,"notificationId",attempts,"updatedAt") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000003d1',-1,now())$q$, 'attempts_check');
SELECT pg_temp.must_fail('notify: an invalidated FCM token stays switched off',
  $q$UPDATE device_tokens SET "invalidatedAt" = now(), "lastErrorCode" = 'UNREGISTERED' WHERE id = '00000000-0000-7000-8000-000000000025'$q$, 'invalidated_check');
SELECT pg_temp.must_pass('notify: invalidating a token; removing it keeps the delivery history',
  $q$UPDATE device_tokens SET "invalidatedAt" = now(), "pushEnabled" = false, "lastErrorCode" = 'UNREGISTERED' WHERE id = '00000000-0000-7000-8000-000000000025';
     DELETE FROM device_tokens WHERE id = '00000000-0000-7000-8000-000000000025';
     DO $d$ BEGIN IF (SELECT count(*) FROM notification_deliveries WHERE "notificationId" = '00000000-0000-7000-8000-0000000003d1' AND "deviceTokenId" IS NULL AND status = 'SENT') <> 1 THEN RAISE EXCEPTION 'delivery history lost'; END IF; END $d$$q$);
SELECT pg_temp.must_pass('notify: deleting a broadcast keeps the inbox rows',
  $q$DELETE FROM notification_broadcasts WHERE id = '00000000-0000-7000-8000-0000000003c1';
     DO $d$ BEGIN IF (SELECT "broadcastId" FROM notifications WHERE id = '00000000-0000-7000-8000-0000000003d1') IS NOT NULL THEN RAISE EXCEPTION 'link not cleared'; END IF; END $d$$q$);
