-- Invalid v0.1 data: the v0.2 migration must refuse it and leave v0.1 untouched.
INSERT INTO states (id, code, "nameEn", "updatedAt") VALUES ('00000000-0000-7000-8000-0000000000b1','MH','Maharashtra',now()); UPDATE talukas SET "stateId" = '00000000-0000-7000-8000-0000000000b1';
