-- An expense paid on 1 July 2025 (FY 2025-26) but recorded under FY 2024-25 (cash basis, D9).
INSERT INTO expenses (id, "gramPanchayatId", "financialYear", category, description, amount, "paymentDate", "updatedAt") VALUES
 ('00000000-0000-7000-8000-0000000b0001', '00000000-0000-7000-8000-000000000004', '2024-25', 'OTHER', '{"en":"Misdated"}', 1000, '2025-07-01', now());
