import { PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SectionNotAllowed } from '@/components/session/access-states';
import { GeographyManager } from '@/features/geography/geography-manager';
import { GEO_LEVELS, LEVELS, filtersFromParams, isGeoLevel } from '@/features/geography/geography-logic';
import { canOpenSection, holdsAdministratively } from '@/lib/access/section-access';
import { getStaffContext } from '@/lib/session/staff';

export const dynamicParams = false;

export function generateStaticParams() {
  return GEO_LEVELS.map((level) => ({ level }));
}

export async function generateMetadata({ params }: PageProps<'/geography/[level]'>): Promise<Metadata> {
  const { level } = await params;
  return { title: isGeoLevel(level) ? `${LEVELS[level].title} · Geographic Management` : undefined };
}

/**
 * Geographic Management: Country → State → District → Taluka → Gram Panchayat → Village, one level
 * per tab (a village belongs to its taluka; its Gram Panchayat is optional).
 * Shown to holders of geography.manage; what each official may change is decided by the API
 * (their scope must cover the parent) and reported per row.
 */
export default async function GeographyLevelPage({ params, searchParams }: PageProps<'/geography/[level]'>) {
  const { level } = await params;
  if (!isGeoLevel(level)) notFound();
  const context = await getStaffContext();
  if (context.state !== 'ready') return null; // the console layout shows the right screen
  const header = (
    <PageHeader
      title="Geographic Management"
      description="Countries, states, districts, talukas, Gram Panchayats and villages used everywhere on the platform."
    />
  );
  if (!canOpenSection(context.access, '/geography')) {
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
      <nav aria-label="Levels" className="mb-6 flex flex-wrap gap-1 border-b border-border">
        {GEO_LEVELS.map((l) => (
          <Link
            key={l}
            href={`/geography/${l}`}
            aria-current={l === level ? 'page' : undefined}
            className={
              l === level
                ? '-mb-px border-b-2 border-primary-600 px-3 py-2 text-sm font-medium text-fg'
                : 'px-3 py-2 text-sm text-fg-muted hover:text-fg'
            }
          >
            {LEVELS[l].title}
          </Link>
        ))}
      </nav>
      <GeographyManager
        key={`${level}:${JSON.stringify(await searchParams)}`}
        level={level}
        initialFilters={filtersFromParams(await searchParams)}
        canAdd={holdsAdministratively(context.access, 'geography.manage')}
      />
    </>
  );
}
