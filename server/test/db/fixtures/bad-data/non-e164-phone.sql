-- Invalid v0.1 data: the v0.2 migration must refuse it and leave v0.1 untouched.
UPDATE users SET phone = '98000 00001' WHERE "fullName" = 'Citizen One';
