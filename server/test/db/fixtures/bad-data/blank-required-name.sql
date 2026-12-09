-- Invalid v0.1 data: the v0.2 migration must refuse it and leave v0.1 untouched.
UPDATE villages SET "nameEn" = '   ', "nameLocal" = NULL;
