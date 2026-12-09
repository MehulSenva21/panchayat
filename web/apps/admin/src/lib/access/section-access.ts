import { type AccessSummary } from '@gp/types';

/**
 * Which permissions make an admin section worth showing. Display only: hiding a section protects
 * nothing, and showing one grants nothing. The API checks the permission and its scope on every
 * request, and its 401/403 is what counts.
 *
 * A permission counts only when held above the citizen's own SELF scope.
 */
export const SECTION_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  '/panchayat': ['panchayat.profile.manage', 'geography.manage', 'departments.manage'],
  '/geography': ['geography.manage'],
  '/departments': ['departments.manage'],
  '/officers': ['departments.manage'],
  '/citizens': ['users.read'],
  '/users': ['users.manage', 'roles.assign', 'permissions.grant', 'permissions.configure'],
  '/finance': [
    'finance.read',
    'finance.create',
    'finance.post',
    'finance.approve',
    'finance.publish',
    'finance.transfer',
    'finance.accounts.manage',
    'finance.categories.manage',
    'finance.year.close',
  ],
  '/projects': ['projects.manage', 'projects.publish'],
  '/complaints': [
    'grievances.read',
    'grievances.acknowledge',
    'grievances.assign',
    'grievances.act',
    'grievances.resolve',
  ],
  '/schemes': ['content.create', 'content.submit', 'content.verify', 'content.approve', 'content.publish'],
  '/announcements': ['announcements.manage', 'announcements.publish', 'notifications.broadcast'],
  '/events': ['content.create', 'content.submit', 'content.verify', 'content.approve', 'content.publish'],
  '/media': ['media.manage', 'media.publish'],
  '/reports': ['reports.read'],
  '/audit-logs': ['audit.read'],
  '/settings': [
    'localization.languages.manage',
    'localization.rules.manage',
    'translations.edit',
    'permissions.configure',
  ],
};

/** Held at an administrative scope (state, district, taluka, Panchayat or national). */
export function holdsAdministratively(access: AccessSummary, permission: string): boolean {
  return (access.permissions[permission] ?? []).some((scope) => scope.level !== 'SELF');
}

/** The API's own staff test (EffectivePermissions.isStaff): any permission above SELF. */
export function isStaffAccess(access: AccessSummary): boolean {
  return Object.values(access.permissions).some((scopes) => scopes.some((scope) => scope.level !== 'SELF'));
}

/** Whether to offer a section in the navigation. The dashboard is open to every official. */
export function canOpenSection(access: AccessSummary, href: string): boolean {
  if (!isStaffAccess(access)) return false;
  if (href === '/') return true;
  const permissions = SECTION_PERMISSIONS[href];
  return permissions !== undefined && permissions.some((p) => holdsAdministratively(access, p));
}

/** The navigation entries (by href) to show, in their original order. */
export function visibleSections(access: AccessSummary, hrefs: readonly string[]): string[] {
  return hrefs.filter((href) => canOpenSection(access, href));
}
