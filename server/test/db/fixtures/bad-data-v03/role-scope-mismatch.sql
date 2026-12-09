-- A STATE_ADMIN held at district scope: v0.3 ties each administrator role to its own scope.
INSERT INTO role_assignments (id, "userId", role, "scopeLevel", "districtId", "scopeKey", "grantedById") VALUES
 (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', 'STATE_ADMIN', 'DISTRICT', '00000000-0000-7000-8000-000000000002',
  'DISTRICT:00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000012');
