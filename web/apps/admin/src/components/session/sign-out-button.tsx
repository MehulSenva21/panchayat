'use client';

import { Button, type ButtonProps } from '@gp/ui';
import { useSignOut } from '@/features/auth/use-sign-out';

export function SignOutButton({
  variant = 'outline',
  children = 'Sign out',
}: Pick<ButtonProps, 'variant' | 'children'>) {
  const { signOut, busy } = useSignOut();
  return (
    <Button variant={variant} loading={busy} onClick={() => void signOut()}>
      {children}
    </Button>
  );
}
