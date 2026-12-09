import { EmptyState, PageHeader } from '@gp/ui';
import { LayoutDashboard } from 'lucide-react';

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="Overview of the Panchayat's administration." />
      <EmptyState
        icon={<LayoutDashboard />}
        title="Nothing to show yet"
        description="Summaries will appear here once the administration modules are built and connected to the API."
      />
    </>
  );
}
