import { EmptyState, PageHeader } from '@gp/ui';
import { FileText } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

const DOCUMENTS: Record<string, string> = {
  'terms-of-service': 'Terms of Service',
  'privacy-policy': 'Privacy Policy',
};

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(DOCUMENTS).map((document) => ({ document }));
}

export async function generateMetadata({ params }: PageProps<'/legal/[document]'>): Promise<Metadata> {
  const { document } = await params;
  return { title: DOCUMENTS[document] };
}

/**
 * Placeholder until the approved legal texts are supplied: the platform does not write them.
 * The version a person accepts is the one the API states at sign-in.
 */
export default async function LegalDocumentPage({ params }: PageProps<'/legal/[document]'>) {
  const { document } = await params;
  const title = DOCUMENTS[document];
  if (!title) notFound();
  return (
    <>
      <PageHeader title={title} />
      <EmptyState
        icon={<FileText />}
        title="This document has not been published yet"
        description={`The approved text of the ${title} will be published here.`}
      />
    </>
  );
}
