-- Invalid v0.1 data: the v0.2 migration must refuse it and leave v0.1 untouched.
INSERT INTO villages (id, "gramPanchayatId", "nameEn", "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000c5', '00000000-0000-7000-8000-000000000004', 'Second', now());
UPDATE grievances SET "villageId" = '00000000-0000-7000-8000-0000000000c5';
