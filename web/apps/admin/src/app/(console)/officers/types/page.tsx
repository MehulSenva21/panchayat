import { PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { SectionNotAllowed } from '@/components/session/access-states';
import { OfficerTypesManager } from '@/features/officers/officer-types-manager';
import { OfficersTabs } from '@/features/officers/officers-tabs';
import { canOpenSection } from '@/lib/access/section-access';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'Officer types · Department Officers' };

/** Officer types: a national list; changes need a national scope (checked by the API). */
export default async function OfficerTypesPage() {
  const context = await getStaffContext();
  if (context.state !== 'ready') return null;
  const header = (
    <PageHeader
      title="Department Officers"
      description="The kinds of officers departments have, used in officer profiles."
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
      <OfficersTabs current="/officers/types" />
      <OfficerTypesManager />
    </>
  );
}
