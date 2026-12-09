export interface NavItem {
  label: string;
  href: string;
}

/** Public website navigation. Pages other than Home are placeholders until their content exists. */
export const navigation: readonly NavItem[] = [
  { label: 'Home', href: '/' },
  { label: 'About Panchayat', href: '/about' },
  { label: 'Village Profile', href: '/village-profile' },
  { label: 'Representatives', href: '/representatives' },
  { label: 'Government Schemes', href: '/schemes' },
  { label: 'Funds & Transparency', href: '/funds' },
  { label: 'Development Projects', href: '/projects' },
  { label: 'Complaints', href: '/complaints' },
  { label: 'Notices', href: '/notices' },
  { label: 'Events', href: '/events' },
  { label: 'Gallery', href: '/gallery' },
  { label: 'Contact', href: '/contact' },
];

export const sections = navigation.filter((item) => item.href !== '/');

export function findSection(segment: string): NavItem | undefined {
  return sections.find((item) => item.href === `/${segment}`);
}

export function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
