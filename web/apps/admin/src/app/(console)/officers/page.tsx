import { PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { SectionNotAllowed } from '@/components/session/access-states';
import { OfficerManager } from '@/features/officers/officer-manager';
import { OfficersTabs } from '@/features/officers/officers-tabs';
import { canOpenSection, holdsAdministratively } from '@/lib/access/section-access';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'Department Officers' };

/**
 * Department officers: profiles, postings, transfers and their history, photos and sign-in access.
 * Shown to holders of departments.manage; the API decides per officer (their posting must be in
 * the official's area) and reports it per row.
 */
export default async function OfficersPage() {
  const context = await getStaffContext();
  if (context.state !== 'ready') return null; // the console layout shows the right screen
  const header = (
    <PageHeader
      title="Department Officers"
      description="Officer profiles by department and posting. A profile is not a sign-in account: access is given separately."
    />
  );
  if (!canOpenSection(context.access, '/officers')) {
    return (
      <>
        {header}
        <SectionNotAllowed />
      </>
    );
  }
  return (
    <>
      {header}
      <OfficersTabs current="/officers" />
      <OfficerManager canAdd={holdsAdministratively(context.access, 'departments.manage')} />
    </>
  );
}
