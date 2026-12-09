import { type ApiResponse, type PermissionInfo, type Profile } from '@gp/types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  PageHeader,
} from '@gp/ui';
import type { Metadata } from 'next';
import { OfficialProfileForm } from '@/features/profile/official-profile-form';
import { PhotoSection } from '@/features/profile/photo-section';
import { ROLE_LABELS, describePermissions, scopeLabel } from '@/features/profile/profile-logic';
import { serverApi } from '@/lib/session/server';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'My profile' };

/**
 * The signed-in official's own profile: photo and personal details (editable), and their roles,
 * scope and permissions (read only: roles are assigned by another administrator, and the API
 * refuses any attempt to change them through the profile).
 */
export default async function ProfilePage() {
  const context = await getStaffContext();
  if (context.state !== 'ready') return null; // the console layout shows the right screen
  const api = await serverApi();
  let profile: Profile;
  let catalogue: PermissionInfo[];
  try {
    [profile, catalogue] = await Promise.all([
      api.get<ApiResponse<Profile>>('/citizen/me').then((r) => r.data),
      api.get<ApiResponse<PermissionInfo[]>>('/admin/permissions').then((r) => r.data),
    ]);
  } catch {
    return (
      <>
        <PageHeader title="My profile" />
        <ErrorState
          title="Your profile could not be loaded"
          description="Please reload the page to try again."
        />
      </>
    );
  }
  const roles = profile.roles;
  const permissions = describePermissions(context.access.permissions, catalogue, roles);

  return (
    <>
      <PageHeader title="My profile" description="Your own details and what you can do in this console." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Profile photo</CardTitle>
              <CardDescription>Optional. Shown only to you for now.</CardDescription>
            </CardHeader>
            <CardContent>
              <PhotoSection profile={profile} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Personal details</CardTitle>
            </CardHeader>
            <CardContent>
              <OfficialProfileForm profile={profile} />
            </CardContent>
          </Card>
        </div>

        <Card className="h-fit min-w-0">
          <CardHeader>
            <CardTitle>Roles and access</CardTitle>
            <CardDescription>
              Assigned by an administrator. They cannot be changed from your profile.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <section aria-labelledby="roles-heading">
              <h3 id="roles-heading" className="text-sm font-semibold text-fg">
                Roles
              </h3>
              {roles.length === 0 ? (
                <p className="mt-1 text-sm text-fg-muted">No roles are assigned to you.</p>
              ) : (
                <ul className="mt-2 flex flex-col gap-2">
                  {roles.map((role) => (
                    <li key={role.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge tone="primary">{ROLE_LABELS[role.role]}</Badge>
                      <span className="text-fg-muted">{scopeLabel(role.scopeLevel, role.scopeName)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section aria-labelledby="permissions-heading">
              <h3 id="permissions-heading" className="text-sm font-semibold text-fg">
                Permissions
              </h3>
              {permissions.length === 0 ? (
                <p className="mt-1 text-sm text-fg-muted">No permissions beyond your own records.</p>
              ) : (
                <ul className="mt-2 flex flex-col divide-y divide-border">
                  {permissions.map((p) => (
                    <li key={p.key} className="py-2 text-sm">
                      <p className="text-fg">{p.description}</p>
                      <p className="mt-0.5 break-words text-xs text-fg-muted">
                        <code className="font-mono">{p.key}</code> · {p.scopes.join(', ')}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
