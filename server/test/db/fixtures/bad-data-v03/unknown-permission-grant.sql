-- A v0.2 grant naming a permission that is not in the v0.3 catalogue.
INSERT INTO permission_grants (id, "userId", permission, "scopeLevel", reason, "grantedById") VALUES
 (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', 'reports.view-everything', 'NATIONAL', 'legacy', '00000000-0000-7000-8000-000000000012');
