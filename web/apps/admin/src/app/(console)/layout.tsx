import type { ReactNode } from 'react';
import { NoAdminAccess, ServiceUnavailable } from '@/components/session/access-states';
import { AdminShell } from '@/components/shell/admin-shell';
import { AuthFrame } from '@/components/shell/auth-frame';
import { maskPhone } from '@/features/auth/sign-in-logic';
import { visibleSections } from '@/lib/access/section-access';
import { navigation } from '@/lib/navigation';
import { requestPath, routeStaff } from '@/lib/session/staff';

/**
 * Every console page: signed-out officials go to sign in, officials who owe consent to the
 * consent page (both come back afterwards). The navigation shows the sections their permissions
 * cover. None of this is authorisation: the API checks every request.
 */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const context = await routeStaff();
  if (context.state === 'unavailable') {
    return (
      <AuthFrame>
        <ServiceUnavailable retryHref={await requestPath()} />
      </AuthFrame>
    );
  }
  if (context.state !== 'ready') {
    return (
      <AuthFrame>
        <NoAdminAccess />
      </AuthFrame>
    );
  }
  const visible = visibleSections(
    context.access,
    navigation.map((item) => item.href),
  );
  return (
    <AdminShell
      visible={visible}
      user={{ name: context.user.fullName, phone: maskPhone(context.user.phone) }}
    >
      {children}
    </AdminShell>
  );
}
