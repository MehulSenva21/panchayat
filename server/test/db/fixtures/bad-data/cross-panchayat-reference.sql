-- Invalid v0.1 data: the v0.2 migration must refuse it and leave v0.1 untouched.
INSERT INTO gram_panchayats (id, "talukaId", "districtId", "stateId", "nameEn", slug, "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000a4', '00000000-0000-7000-8000-000000000003', '00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000001', 'Other', 'other', now());
INSERT INTO villages (id, "gramPanchayatId", "nameEn", "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000a5', '00000000-0000-7000-8000-0000000000a4', 'Other', now());
UPDATE projects SET "villageId" = '00000000-0000-7000-8000-0000000000a5', "wardId" = NULL WHERE "workCode" = 'WC-1';
