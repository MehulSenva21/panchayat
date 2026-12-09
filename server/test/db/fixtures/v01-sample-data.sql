-- Representative v0.1 data, written in the v0.1 shape, used to prove v0.2 preserves it.
INSERT INTO states (id, "lgdCode", code, "nameEn", "nameLocal", "defaultLanguage", "isActive", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000001', 24, 'GJ', 'Gujarat', 'ગુજરાત', 'GU', true, now());
INSERT INTO districts (id, "lgdCode", "stateId", "nameEn", "nameLocal", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000002', 438, '00000000-0000-7000-8000-000000000001', 'Anand', 'આણંદ', now());
INSERT INTO talukas (id, "lgdCode", "districtId", "stateId", "nameEn", "nameLocal", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000003', 3757, '00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000001', 'Borsad', NULL, now());
INSERT INTO gram_panchayats (id, "lgdCode", "talukaId", "districtId", "stateId", "nameEn", "nameLocal", slug, "isActive", about, "officeHours", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000004', 123456, '00000000-0000-7000-8000-000000000003', '00000000-0000-7000-8000-000000000002',
  '00000000-0000-7000-8000-000000000001', '  Sample Gram  ', 'નમૂના ગ્રામ', 'sample-gram', true,
  '{"en":"About us","gu":""}', '{"EN":" 10-6 "}', now());
INSERT INTO villages (id, "gramPanchayatId", "nameEn", "nameLocal", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000005', '00000000-0000-7000-8000-000000000004', 'Sample', 'નમૂના', now());
INSERT INTO wards (id, "gramPanchayatId", "villageId", number, name, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000006', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000005', 1, 'પૂર્વ', now()),
 ('00000000-0000-7000-8000-000000000007', '00000000-0000-7000-8000-000000000004', NULL, 2, 'West', now()),
 ('00000000-0000-7000-8000-000000000008', '00000000-0000-7000-8000-000000000004', NULL, 3, NULL, now());

INSERT INTO users (id, phone, "fullName", "preferredLanguage", "homePanchayatId", "homeVillageId", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000010', '+919800000001', 'Citizen One', 'GU', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000005', now()),
 ('00000000-0000-7000-8000-000000000011', '+919800000002', 'Talati', 'EN', NULL, NULL, now()),
 ('00000000-0000-7000-8000-000000000012', '+919800000003', 'Admin', 'EN', NULL, NULL, now());
INSERT INTO role_assignments (id, "userId", role, "scopeLevel", "stateId", "districtId", "talukaId", "gramPanchayatId") VALUES
 ('00000000-0000-7000-8000-000000000020', '00000000-0000-7000-8000-000000000012', 'SUPER_ADMIN', 'NATIONAL', NULL, NULL, NULL, NULL),
 ('00000000-0000-7000-8000-000000000021', '00000000-0000-7000-8000-000000000011', 'TALATI', 'PANCHAYAT', NULL, NULL, NULL, '00000000-0000-7000-8000-000000000004');
INSERT INTO device_tokens (id, "userId", token, platform, language, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000025', '00000000-0000-7000-8000-000000000010', 'tok-1', 'ANDROID', 'GU', now());
INSERT INTO consents (id, "userId", purpose, version, granted) VALUES
 ('00000000-0000-7000-8000-000000000026', '00000000-0000-7000-8000-000000000010', 'PRIVACY_POLICY', '1.0', true);

INSERT INTO files (id, "storageKey", "originalName", "mimeType", "sizeBytes", sha256, visibility, "gramPanchayatId", "uploadedById") VALUES
 ('00000000-0000-7000-8000-000000000030', 'k/doc.pdf', 'doc.pdf', 'application/pdf', 100, repeat('a', 64), 'PUBLIC', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000011'),
 ('00000000-0000-7000-8000-000000000031', 'k/before.jpg', 'before.jpg', 'image/jpeg', 100, repeat('b', 64), 'PUBLIC', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000011'),
 ('00000000-0000-7000-8000-000000000032', 'k/complaint.jpg', 'c.jpg', 'image/jpeg', 100, repeat('c', 64), 'PRIVATE', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000010'),
 ('00000000-0000-7000-8000-000000000033', 'k/doc2.pdf', 'doc2.pdf', 'application/pdf', 100, repeat('d', 64), 'PUBLIC', NULL, '00000000-0000-7000-8000-000000000012');

INSERT INTO schemes (id, code, level, sector, "stateId", name, department, status, "publishedAt", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000040', 'PMAY-G', 'CENTRAL', 'HOUSING', NULL, '{"en":"PMAY-G","gu":"પીએમએવાય-જી"}', 'Ministry of Rural Development', 'PUBLISHED', now(), now()),
 ('00000000-0000-7000-8000-000000000041', 'SBM-G', 'CENTRAL', 'SANITATION', NULL, '{"en":"SBM-G"}', 'Ministry of Rural Development', 'DRAFT', NULL, now()),
 ('00000000-0000-7000-8000-000000000042', 'LOCAL-1', 'PANCHAYAT', 'OTHER', NULL, '{"en":"Local"}', NULL, 'ARCHIVED', NULL, now());
INSERT INTO documents (id, category, "gramPanchayatId", title, "fileId", language, status, "publishedAt", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000045', 'CIRCULAR', '00000000-0000-7000-8000-000000000004', '{"en":"Circular","gu":"પરિપત્ર"}', '00000000-0000-7000-8000-000000000030', 'GU', 'PUBLISHED', now(), now()),
 ('00000000-0000-7000-8000-000000000046', 'FORM', NULL, '{"en":"Form"}', '00000000-0000-7000-8000-000000000033', NULL, 'DRAFT', NULL, now());

INSERT INTO gram_sabha_meetings (id, "gramPanchayatId", title, "scheduledAt", status, "publicationStatus", "publishedAt", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000050', '00000000-0000-7000-8000-000000000004', '{"en":"Gram Sabha","gu":"ગ્રામ સભા"}', now(), 'HELD', 'PUBLISHED', now(), now());
INSERT INTO resolutions (id, "gramPanchayatId", "meetingId", "resolutionNumber", title, text, status, "publicationStatus", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000051', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000050', 'R-1/2025', '{"en":"Road"}', '{"en":"Resolved to build road"}', 'PASSED', 'PUBLISHED', now());
INSERT INTO announcements (id, "scopeLevel", "gramPanchayatId", category, title, body, "meetingId", status, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000052', 'PANCHAYAT', '00000000-0000-7000-8000-000000000004', 'MEETING', '{"gu":"સભા"}', '{"gu":"સભા યોજાશે"}', '00000000-0000-7000-8000-000000000050', 'PUBLISHED', now());

INSERT INTO fund_sources (id, code, type, name, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000060', '15FC-TIED', 'CENTRAL_FINANCE_COMMISSION', '{"en":"15th FC Tied"}', now());
INSERT INTO budgets (id, "gramPanchayatId", "financialYear", "totalEstimatedReceipts", "totalEstimatedExpenditure", "resolutionId", status, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000061', '00000000-0000-7000-8000-000000000004', '2025-26', 500000, 400000, '00000000-0000-7000-8000-000000000051', 'PUBLISHED', now());
INSERT INTO budget_lines (id, "budgetId", type, "headCode", head, "fundSourceId", "estimatedAmount", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000062', '00000000-0000-7000-8000-000000000061', 'RECEIPT', '1', '{"en":"Grant"}', '00000000-0000-7000-8000-000000000060', 500000, now()),
 ('00000000-0000-7000-8000-000000000063', '00000000-0000-7000-8000-000000000061', 'EXPENDITURE', '2', '{"en":"Roads"}', NULL, 400000, now());
INSERT INTO fund_allocations (id, "gramPanchayatId", "financialYear", "fundSourceId", "sanctionedAmount", "releasedAmount", "orderDate", "releasedOn", status, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000064', '00000000-0000-7000-8000-000000000004', '2025-26', '00000000-0000-7000-8000-000000000060', 300000, 150000, '2025-05-01', '2025-06-01', 'PUBLISHED', now()),
 ('00000000-0000-7000-8000-000000000065', '00000000-0000-7000-8000-000000000004', '2025-26', '00000000-0000-7000-8000-000000000060', 100000, 0, NULL, NULL, 'DRAFT', now());

INSERT INTO projects (id, "gramPanchayatId", "villageId", "wardId", "workCode", title, category, status, "financialYear", "fundSourceId", "schemeId", "resolutionId", "estimatedCost", "locationText", "publicationStatus", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000070', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000005', '00000000-0000-7000-8000-000000000006',
  'WC-1', '{"en":"CC Road","gu":"સીસી રોડ"}', 'ROADS', 'IN_PROGRESS', '2025-26', '00000000-0000-7000-8000-000000000060', '00000000-0000-7000-8000-000000000040', '00000000-0000-7000-8000-000000000051', 400000, '{"en":"Near school"}', 'PUBLISHED', now()),
 ('00000000-0000-7000-8000-000000000071', '00000000-0000-7000-8000-000000000004', NULL, NULL, NULL, '{"en":"Draft project"}', 'OTHER', 'PROPOSED', '2025-26', NULL, NULL, NULL, 1000, NULL, 'DRAFT', now());
INSERT INTO project_progress_updates (id, "projectId", "physicalProgress", status, note, "reportedById") VALUES
 ('00000000-0000-7000-8000-000000000072', '00000000-0000-7000-8000-000000000070', 40, 'IN_PROGRESS', '{"en":"Base laid"}', '00000000-0000-7000-8000-000000000011'),
 ('00000000-0000-7000-8000-000000000073', '00000000-0000-7000-8000-000000000071', 0, NULL, NULL, NULL);
INSERT INTO project_photos (id, "projectId", stage, "fileId", caption, "uploadedById") VALUES
 ('00000000-0000-7000-8000-000000000074', '00000000-0000-7000-8000-000000000070', 'BEFORE', '00000000-0000-7000-8000-000000000031', '{"en":"Before"}', '00000000-0000-7000-8000-000000000011');
INSERT INTO expenses (id, "gramPanchayatId", "financialYear", category, "fundSourceId", "projectId", "budgetLineId", description, amount, "paymentDate", "voucherNumber", status, "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000075', '00000000-0000-7000-8000-000000000004', '2025-26', 'CIVIL_WORKS', '00000000-0000-7000-8000-000000000060', '00000000-0000-7000-8000-000000000070',
  '00000000-0000-7000-8000-000000000063', '{"en":"Cement"}', 120000, '2025-07-01', 'V-001', 'PUBLISHED', now());

INSERT INTO panchayat_functionaries (id, "gramPanchayatId", kind, designation, "nameEn", "nameLocal", "wardId", "userId", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000080', '00000000-0000-7000-8000-000000000004', 'STAFF', 'TALATI_CUM_MANTRI', 'R. Patel', 'આર. પટેલ', NULL, '00000000-0000-7000-8000-000000000011', now()),
 ('00000000-0000-7000-8000-000000000081', '00000000-0000-7000-8000-000000000004', 'ELECTED', 'WARD_MEMBER', 'S. Shah', NULL, '00000000-0000-7000-8000-000000000006', NULL, now());

INSERT INTO grievance_categories (id, code, name, "stateId", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000090', 'WATER', '{"en":"Water","gu":"પાણી"}', '00000000-0000-7000-8000-000000000001', now());
INSERT INTO grievances (id, "ticketNumber", "gramPanchayatId", "villageId", "wardId", "citizenId", "categoryId", subject, description, language, status, "assignedToId", "slaDueAt", "updatedAt") VALUES
 ('00000000-0000-7000-8000-000000000091', 'GJ-2025-000001', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000005', '00000000-0000-7000-8000-000000000006',
  '00000000-0000-7000-8000-000000000010', '00000000-0000-7000-8000-000000000090', 'No water', 'Tap dry for 3 days', 'GU', 'IN_PROGRESS', '00000000-0000-7000-8000-000000000011', now() + interval '7 days', now() - interval '1 day');
INSERT INTO grievance_attachments (id, "grievanceId", "fileId", "uploadedById") VALUES
 ('00000000-0000-7000-8000-000000000092', '00000000-0000-7000-8000-000000000091', '00000000-0000-7000-8000-000000000032', '00000000-0000-7000-8000-000000000010');
INSERT INTO grievance_events (id, "grievanceId", "actorId", type, "toStatus") VALUES
 ('00000000-0000-7000-8000-000000000093', '00000000-0000-7000-8000-000000000091', '00000000-0000-7000-8000-000000000010', 'CREATED', 'SUBMITTED'),
 ('00000000-0000-7000-8000-000000000094', '00000000-0000-7000-8000-000000000091', '00000000-0000-7000-8000-000000000011', 'ASSIGNED', NULL);

INSERT INTO notifications (id, "userId", type, title, body) VALUES
 ('00000000-0000-7000-8000-000000000095', '00000000-0000-7000-8000-000000000010', 'GRIEVANCE_UPDATE', '{"gu":"અપડેટ"}', '{"gu":"તમારી ફરિયાદ"}');
INSERT INTO audit_logs ("actorId", "actorRoles", action, "entityType", "entityId", changes) VALUES
 ('00000000-0000-7000-8000-000000000012', ARRAY['SUPER_ADMIN'], 'CREATE', 'State', '00000000-0000-7000-8000-000000000001', '{"a":1}'),
 ('00000000-0000-7000-8000-000000000011', ARRAY['TALATI'], 'PUBLISH', 'Project', '00000000-0000-7000-8000-000000000070', NULL);
