import { EmptyState, PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SectionNotAllowed } from '@/components/session/access-states';
import { canOpenSection } from '@/lib/access/section-access';
import { findSection, moduleSections } from '@/lib/navigation';
import { getStaffContext } from '@/lib/session/staff';

// Only the sections listed in the navigation exist; any other URL is a 404.
export const dynamicParams = false;

/** Sections with their own page (a static route wins over this placeholder). */
const BUILT = new Set(['/users', '/geography', '/departments', '/officers']);

export function generateStaticParams() {
  return moduleSections
    .filter((item) => !BUILT.has(item.href))
    .map((item) => ({ section: item.href.slice(1) }));
}

export async function generateMetadata({ params }: PageProps<'/[section]'>): Promise<Metadata> {
  const { section } = await params;
  return { title: findSection(section)?.label };
}

/** Placeholder for a module that has not been built. It shows no data. */
export default async function SectionPage({ params }: PageProps<'/[section]'>) {
  const { section } = await params;
  const item = findSection(section);
  if (!item) notFound();
  const context = await getStaffContext();
  // The layout handles every other state; this page renders only for a ready official.
  if (context.state !== 'ready') return null;
  const Icon = item.icon;

  return (
    <>
      <PageHeader title={item.label} />
      {canOpenSection(context.access, item.href) ? (
        <EmptyState
          icon={<Icon />}
          title="This module has not been built yet"
          description="It will be available here once it is developed and connected to the API."
        />
      ) : (
        <SectionNotAllowed />
      )}
    </>
  );
}
