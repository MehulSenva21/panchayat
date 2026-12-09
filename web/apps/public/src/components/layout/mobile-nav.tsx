'use client';

import { Button, Dialog } from '@gp/ui';
import { Menu } from 'lucide-react';
import { useCallback, useState } from 'react';
import { LanguageSelector } from './language-selector';
import { NavLinks } from './nav-links';

export function MobileNav() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Button variant="ghost" size="icon" aria-label="Open menu" onClick={() => setOpen(true)}>
        <Menu aria-hidden="true" className="size-6" />
      </Button>
      <Dialog open={open} onClose={close} title="Menu" placement="right" closeLabel="Close menu">
        <nav aria-label="Main">
          <NavLinks orientation="vertical" onNavigate={close} />
        </nav>
        <div className="mt-6 border-t border-border pt-6">
          <LanguageSelector />
        </div>
      </Dialog>
    </>
  );
}
