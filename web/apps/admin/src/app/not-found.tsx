import { EmptyState, buttonClasses } from '@gp/ui';
import { SearchX } from 'lucide-react';
import Link from 'next/link';
import { AuthFrame } from '@/components/shell/auth-frame';

export default function NotFound() {
  return (
    <AuthFrame>
      <EmptyState
        icon={<SearchX />}
        title="Page not found"
        description="The page you are looking for does not exist."
        action={
          <Link href="/" className={buttonClasses({ variant: 'outline' })}>
            Go to the dashboard
          </Link>
        }
      />
    </AuthFrame>
  );
}
