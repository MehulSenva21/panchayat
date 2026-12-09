-- Invalid v0.1 data: the v0.2 migration must refuse it and leave v0.1 untouched.
INSERT INTO role_assignments (id,"userId",role,"scopeLevel","gramPanchayatId") VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000011','TALATI','PANCHAYAT','00000000-0000-7000-8000-000000000004');
