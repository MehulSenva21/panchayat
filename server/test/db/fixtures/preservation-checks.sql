-- Data-preservation assertions after v0.2 has been applied to the v0.1 sample data.
CREATE FUNCTION pg_temp.eq(label text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'PRESERVE FAIL %: got % want %', label, got, want; END IF;
  RAISE NOTICE 'ok  %', label;
END $$;

SELECT pg_temp.eq('languages registered', (SELECT string_agg(code, ',' ORDER BY "sortOrder") FROM languages), 'gu,en');
SELECT pg_temp.eq('state name', (SELECT name FROM states), '{"en":"Gujarat","gu":"ગુજરાત"}'::jsonb);
SELECT pg_temp.eq('state default language', (SELECT "defaultLanguageCode" FROM states), 'gu'::varchar);
SELECT pg_temp.eq('taluka name without Gujarati', (SELECT name FROM talukas), '{"en":"Borsad"}'::jsonb);
SELECT pg_temp.eq('GP name trimmed', (SELECT name FROM gram_panchayats), '{"en":"Sample Gram","gu":"નમૂના ગ્રામ"}'::jsonb);
SELECT pg_temp.eq('GP about: blank gu dropped', (SELECT about FROM gram_panchayats), '{"en":"About us"}'::jsonb);
SELECT pg_temp.eq('GP officeHours: key lowercased, trimmed', (SELECT "officeHours" FROM gram_panchayats), '{"en":"10-6"}'::jsonb);
SELECT pg_temp.eq('village name', (SELECT name FROM villages), '{"en":"Sample","gu":"નમૂના"}'::jsonb);
SELECT pg_temp.eq('ward 1 guessed gu', (SELECT name FROM wards WHERE number = 1), '{"gu":"પૂર્વ"}'::jsonb);
SELECT pg_temp.eq('ward 2 guessed en', (SELECT name FROM wards WHERE number = 2), '{"en":"West"}'::jsonb);
SELECT pg_temp.eq('ward 3 stays null', (SELECT name FROM wards WHERE number = 3), NULL::jsonb);
SELECT pg_temp.eq('functionary name', (SELECT name FROM panchayat_functionaries WHERE id = '00000000-0000-7000-8000-000000000080'), '{"en":"R. Patel","gu":"આર. પટેલ"}'::jsonb);
SELECT pg_temp.eq('functionary ward kept', (SELECT "wardId"::text FROM panchayat_functionaries WHERE id = '00000000-0000-7000-8000-000000000081'), '00000000-0000-7000-8000-000000000006');

SELECT pg_temp.eq('user language', (SELECT string_agg("preferredLanguageCode", ',' ORDER BY phone) FROM users), 'gu,en,en');
SELECT pg_temp.eq('user home village kept', (SELECT "homeVillageId"::text FROM users WHERE phone = '+919800000001'), '00000000-0000-7000-8000-000000000005');
SELECT pg_temp.eq('device token language', (SELECT "languageCode" FROM device_tokens), 'gu'::varchar);
SELECT pg_temp.eq('scopeKey national', (SELECT "scopeKey" FROM role_assignments WHERE role = 'SUPER_ADMIN'), 'NATIONAL:ALL'::varchar);
SELECT pg_temp.eq('scopeKey panchayat', (SELECT "scopeKey" FROM role_assignments WHERE role = 'TALATI'), 'PANCHAYAT:00000000-0000-7000-8000-000000000004'::varchar);
SELECT pg_temp.eq('consents kept', (SELECT count(*) FROM consents), 1::bigint);

SELECT pg_temp.eq('scheme statuses', (SELECT string_agg("contentStatus"::text, ',' ORDER BY code) FROM schemes), 'ARCHIVED,PUBLISHED,DRAFT');
SELECT pg_temp.eq('one department created for the shared name', (SELECT count(*) FROM departments), 1::bigint);
SELECT pg_temp.eq('department name', (SELECT name FROM departments), '{"en":"Ministry of Rural Development"}'::jsonb);
SELECT pg_temp.eq('schemes linked to department', (SELECT count(*) FROM schemes WHERE "departmentId" IS NOT NULL), 2::bigint);
SELECT pg_temp.eq('scheme without department', (SELECT "departmentId" FROM schemes WHERE code = 'LOCAL-1'), NULL::uuid);

SELECT pg_temp.eq('document statuses', (SELECT string_agg("contentStatus"::text, ',' ORDER BY id) FROM documents), 'PUBLISHED,DRAFT');
SELECT pg_temp.eq('document_files: one per document', (SELECT count(*) FROM document_files), 2::bigint);
SELECT pg_temp.eq('document_files: GU tag kept', (SELECT "languageTag" || ':' || array_to_string("contentLanguages", ',') || ':' || "fileId" FROM document_files WHERE "documentId" = '00000000-0000-7000-8000-000000000045'), 'gu:gu:00000000-0000-7000-8000-000000000030');
SELECT pg_temp.eq('document_files: unknown language -> und', (SELECT "languageTag" || ':' || cardinality("contentLanguages") FROM document_files WHERE "documentId" = '00000000-0000-7000-8000-000000000046'), 'und:0');
SELECT pg_temp.eq('document_files current v1', (SELECT bool_and("isCurrent" AND version = 1) FROM document_files), true);

SELECT pg_temp.eq('meeting status', (SELECT "contentStatus"::text FROM gram_sabha_meetings), 'PUBLISHED');
SELECT pg_temp.eq('meeting lifecycle kept', (SELECT status::text FROM gram_sabha_meetings), 'HELD');
SELECT pg_temp.eq('resolution status', (SELECT "contentStatus"::text || '/' || status::text FROM resolutions), 'PUBLISHED/PASSED');
SELECT pg_temp.eq('announcement', (SELECT "contentStatus"::text || '/' || "meetingId" FROM announcements), 'PUBLISHED/00000000-0000-7000-8000-000000000050');

SELECT pg_temp.eq('budget v1 ORIGINAL', (SELECT version || '/' || kind || '/' || "contentStatus" FROM budgets), '1/ORIGINAL/PUBLISHED');
SELECT pg_temp.eq('budget lines direction', (SELECT string_agg(direction::text || '=' || "estimatedAmount", ',' ORDER BY "headCode") FROM budget_lines), 'RECEIPT=500000.00,EXPENDITURE=400000.00');
SELECT pg_temp.eq('allocations ORIGINAL', (SELECT string_agg("entryType"::text || '/' || "sanctionedAmount", ',' ORDER BY id) FROM fund_allocations), 'ORIGINAL/300000.00,ORIGINAL/100000.00');
SELECT pg_temp.eq('release from releasedAmount', (SELECT "allocationId" || '/' || "installmentNumber" || '/' || amount || '/' || "releasedOn" || '/' || "contentStatus" FROM fund_releases),
  '00000000-0000-7000-8000-000000000064/1/150000.00/2025-06-01/PUBLISHED');
SELECT pg_temp.eq('zero release not created', (SELECT count(*) FROM fund_releases WHERE "allocationId" = '00000000-0000-7000-8000-000000000065'), 0::bigint);
SELECT pg_temp.eq('expense kept', (SELECT amount || '/' || "voucherNumber" || '/' || "entryType" || '/' || "projectId" || '/' || "budgetLineId" FROM expenses),
  '120000.00/V-001/ORIGINAL/00000000-0000-7000-8000-000000000070/00000000-0000-7000-8000-000000000063');

SELECT pg_temp.eq('project statuses', (SELECT string_agg("contentStatus"::text || '/' || status::text, ',' ORDER BY id) FROM projects), 'PUBLISHED/IN_PROGRESS,DRAFT/PROPOSED');
SELECT pg_temp.eq('project links kept', (SELECT "villageId" || '/' || "wardId" || '/' || "resolutionId" || '/' || "schemeId" FROM projects WHERE "workCode" = 'WC-1'),
  '00000000-0000-7000-8000-000000000005/00000000-0000-7000-8000-000000000006/00000000-0000-7000-8000-000000000051/00000000-0000-7000-8000-000000000040');
SELECT pg_temp.eq('progress update status follows project', (SELECT string_agg("contentStatus"::text, ',' ORDER BY id) FROM project_progress_updates), 'PUBLISHED,DRAFT');
SELECT pg_temp.eq('progress update lifecycle kept', (SELECT status::text FROM project_progress_updates WHERE id = '00000000-0000-7000-8000-000000000072'), 'IN_PROGRESS');
SELECT pg_temp.eq('photo status follows project', (SELECT "contentStatus"::text || '/' || stage FROM project_photos), 'PUBLISHED/BEFORE');

SELECT pg_temp.eq('grievance language', (SELECT "languageCode" FROM grievances), 'gu'::varchar);
SELECT pg_temp.eq('grievance assignee kept', (SELECT "assignedToId"::text FROM grievances), '00000000-0000-7000-8000-000000000011');
SELECT pg_temp.eq('assignment history row', (SELECT "assignedToId" || '/' || level || '/' || ("endedAt" IS NULL) FROM grievance_assignments),
  '00000000-0000-7000-8000-000000000011/PANCHAYAT/true');
SELECT pg_temp.eq('attachment not internal', (SELECT "isInternal" FROM grievance_attachments), false);
SELECT pg_temp.eq('events kept', (SELECT count(*) FROM grievance_events), 2::bigint);
SELECT pg_temp.eq('notification', (SELECT title FROM notifications), '{"gu":"અપડેટ"}'::jsonb);

SELECT pg_temp.eq('files pending scan', (SELECT string_agg(DISTINCT "scanStatus"::text, ',') FROM files), 'PENDING_SCAN');
SELECT pg_temp.eq('files keep visibility', (SELECT string_agg(visibility::text, ',' ORDER BY id) FROM files), 'PUBLIC,PUBLIC,PRIVATE,PUBLIC');
SELECT pg_temp.eq('scan history started for every file', (SELECT count(*) FROM file_scan_events WHERE "toStatus" = 'PENDING_SCAN' AND "fromStatus" IS NULL), 4::bigint);
SELECT pg_temp.eq('legacy department keeps original text', (SELECT "legacyName" || '/' || "reviewStatus" FROM departments), 'Ministry of Rural Development/PENDING_REVIEW');
SELECT pg_temp.eq('locality types seeded', (SELECT string_agg(code, ',' ORDER BY "sortOrder") FROM locality_types), 'FALIA,HAMLET,AREA,SOCIETY,STREET,OTHER');
SELECT pg_temp.eq('falia label in Gujarati', (SELECT name ->> 'gu' FROM locality_types WHERE code = 'FALIA'), 'ફળિયું');
SELECT pg_temp.eq('existing role assignments untouched', (SELECT count(*) FROM role_assignments WHERE "grantedById" IS NULL), 2::bigint);
SELECT pg_temp.eq('audit rows kept', (SELECT count(*) FROM audit_logs), 2::bigint);
SELECT pg_temp.eq('audit chain backfilled', (SELECT bool_and(hash ~ '^[0-9a-f]{64}$') FROM audit_logs), true);
SELECT pg_temp.eq('audit chain links', (SELECT count(*) FROM audit_logs a JOIN audit_logs b ON b.id = a.id + 1 WHERE b."prevHash" = a.hash), 1::bigint);
SELECT pg_temp.eq('audit chain verifies', audit_logs_verify_chain(), NULL::bigint);

SELECT pg_temp.eq('old enum types dropped', (SELECT count(*) FROM pg_type WHERE typname IN ('Language', 'PublicationStatus', 'BudgetLineType', 'LocalityType')), 0::bigint);
SELECT pg_temp.eq('database is UTF8', pg_encoding_to_char((SELECT encoding FROM pg_database WHERE datname = current_database())), 'UTF8'::name);
SELECT pg_temp.eq('temporary helpers dropped', (SELECT count(*) FROM pg_proc WHERE proname LIKE '\_v02%'), 0::bigint);
SELECT pg_temp.eq('no invalid constraints', (SELECT count(*) FROM pg_constraint WHERE NOT convalidated), 0::bigint);
