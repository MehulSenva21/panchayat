-- A home village with no home Panchayat: the composite foreign key is not checked when one column is NULL.
UPDATE users SET "homePanchayatId" = NULL WHERE id = '00000000-0000-7000-8000-000000000010';
