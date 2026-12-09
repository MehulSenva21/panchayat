import { EmptyState, PageHeader } from '@gp/ui';
import { Newspaper } from 'lucide-react';

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="Gram Panchayat Transparency Portal"
        description="Information about the Panchayat's funds, projects, schemes and notices will be published here."
      />
      <EmptyState
        icon={<Newspaper />}
        title="No information published yet"
        description="The Panchayat has not published any content on this website yet."
      />
    </>
  );
}
