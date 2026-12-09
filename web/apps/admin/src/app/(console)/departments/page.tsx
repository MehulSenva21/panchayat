import { PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { SectionNotAllowed } from '@/components/session/access-states';
import { DepartmentManager } from '@/features/departments/department-manager';
import { canOpenSection, holdsAdministratively } from '@/lib/access/section-access';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'Department Management' };

/**
 * Department Management: the departments officers belong to, by level (national, state, district,
 * taluka). Shown to holders of departments.manage; what each official may change is decided by
 * the API (their scope must cover the department's area) and reported per row.
 */
export default async function DepartmentsPage() {
  const context = await getStaffContext();
  if (context.state !== 'ready') return null; // the console layout shows the right screen
  const header = (
    <PageHeader
      title="Department Management"
      description="Government departments by level and area, with their contacts, logo, officers and history."
    />
  );
  if (!canOpenSection(context.access, '/departments')) {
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
      <DepartmentManager canAdd={holdsAdministratively(context.access, 'departments.manage')} />
    </>
  );
}
