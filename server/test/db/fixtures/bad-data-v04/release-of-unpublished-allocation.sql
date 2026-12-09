-- A published release against an allocation that is still a draft.
INSERT INTO fund_releases (id, "gramPanchayatId", "allocationId", "installmentNumber", amount, "releasedOn", "contentStatus", "publishedAt", "updatedAt") VALUES
 ('00000000-0000-7000-8000-0000000b0005', '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000065', 1, 50000, '2025-09-01', 'PUBLISHED', now(), now());
