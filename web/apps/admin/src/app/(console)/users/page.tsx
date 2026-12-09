import { type ApiResponse, type AssignableRole } from '@gp/types';
import { ErrorState, PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { SectionNotAllowed } from '@/components/session/access-states';
import { UsersAndRoles } from '@/features/users/users-and-roles';
import { canOpenSection, holdsAdministratively } from '@/lib/access/section-access';
import { serverApi } from '@/lib/session/server';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'Users & Roles' };

/**
 * Users & Roles: find a person by mobile number, see and revoke their roles, appoint officials.
 * What is shown depends on the official's permissions (users.read to find, roles.assign to
 * appoint and revoke), but only for convenience: the API checks every request and its scope.
 */
export default async function UsersPage() {
  const context = await getStaffContext();
  if (context.state !== 'ready') return null; // the console layout shows the right screen
  const header = (
    <PageHeader
      title="Users & Roles"
      description="Find people, see their roles, and appoint or remove officials in your area."
    />
  );
  if (!canOpenSection(context.access, '/users')) {
    return (
      <>
        {header}
        <SectionNotAllowed />
      </>
    );
  }
  const canFind = holdsAdministratively(context.access, 'users.read');
  const canAppoint = holdsAdministratively(context.access, 'roles.assign');
  const api = await serverApi();
  let assignable: AssignableRole[] = [];
  try {
    if (canAppoint) {
      assignable = (await api.get<ApiResponse<AssignableRole[]>>('/admin/officials/assignable-roles')).data;
    }
  } catch {
    return (
      <>
        {header}
        <ErrorState
          title="This page could not be loaded"
          description="Please reload the page to try again."
        />
      </>
    );
  }

  return (
    <>
      {header}
      <UsersAndRoles assignable={assignable} canFind={canFind} canAppoint={canAppoint} />
    </>
  );
}
