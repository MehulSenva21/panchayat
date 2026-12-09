-- Own-source revenue whose collection period ends in FY 2026-27 but recorded under 2025-26 (receivedOn is taken
-- from periodEnd, D2).
INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", amount, "periodStart", "periodEnd", "updatedAt") VALUES
 ('00000000-0000-7000-8000-0000000b0002', '00000000-0000-7000-8000-000000000004', '2025-26', 'PROPERTY_TAX', 5000, '2026-03-01', '2026-04-10', now());
