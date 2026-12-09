-- Test fixture (throw-away database only): before v0.5 runs, give the v0.1 sample notice a legacy single
-- attachment, so the part 1 backfill into announcement_attachments is exercised.
UPDATE announcements SET "attachmentFileId" = '00000000-0000-7000-8000-000000000030'
 WHERE id = '00000000-0000-7000-8000-000000000052';
