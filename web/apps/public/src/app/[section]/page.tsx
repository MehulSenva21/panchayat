import { EmptyState, PageHeader } from '@gp/ui';
import { FileText } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { findSection, sections } from '@/lib/navigation';

// Only the sections listed in the navigation exist; any other URL is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return sections.map((item) => ({ section: item.href.slice(1) }));
}

export async function generateMetadata({ params }: PageProps<'/[section]'>): Promise<Metadata> {
  const { section } = await params;
  return { title: findSection(section)?.label };
}

/** Placeholder page: shows no content until the Panchayat publishes it. */
export default async function SectionPage({ params }: PageProps<'/[section]'>) {
  const { section } = await params;
  const item = findSection(section);
  if (!item) notFound();

  return (
    <>
      <PageHeader title={item.label} />
      <EmptyState
        icon={<FileText />}
        title="This page has not been published yet"
        description="Information for this section will appear here once the Panchayat publishes it."
      />
    </>
  );
}
