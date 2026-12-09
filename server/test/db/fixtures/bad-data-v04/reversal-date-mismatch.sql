-- A reversal dated one day after the expense it reverses (v0.4 requires the same date so daily totals net).
INSERT INTO expenses (id, "gramPanchayatId", "financialYear", category, description, amount, "paymentDate", "entryType",
                      "reversalOfId", "correctionReason", "updatedAt") VALUES
 ('00000000-0000-7000-8000-0000000b0003', '00000000-0000-7000-8000-000000000004', '2025-26', 'CIVIL_WORKS', '{"en":"Reversal"}', 120000, '2025-07-02', 'REVERSAL',
  '00000000-0000-7000-8000-000000000075', 'Duplicate entry', now());
