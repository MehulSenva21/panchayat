import {
  Building2,
  CalendarDays,
  ChartColumn,
  FolderKanban,
  History,
  IdCard,
  Images,
  Landmark,
  LayoutDashboard,
  Map as MapIcon,
  type LucideIcon,
  Megaphone,
  MessageSquareWarning,
  ScrollText,
  Settings,
  UserCog,
  Users,
  Wallet,
} from 'lucide-react';

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
}

/**
 * Admin navigation. Entries other than Dashboard, Geographic Management, Department Management, Department Officers and Users & Roles are placeholders until their modules are built.
 * Showing an entry here grants nothing: the API checks permissions on every request.
 */
export const navigation: readonly NavItem[] = [
  { label: 'Dashboard', href: '/', icon: LayoutDashboard },
  { label: 'Panchayat Management', href: '/panchayat', icon: Building2 },
  { label: 'Geographic Management', href: '/geography', icon: MapIcon },
  { label: 'Department Management', href: '/departments', icon: Landmark },
  { label: 'Department Officers', href: '/officers', icon: IdCard },
  { label: 'Citizens', href: '/citizens', icon: Users },
  { label: 'Users & Roles', href: '/users', icon: UserCog },
  { label: 'Funds & Finance', href: '/finance', icon: Wallet },
  { label: 'Projects', href: '/projects', icon: FolderKanban },
  { label: 'Complaints', href: '/complaints', icon: MessageSquareWarning },
  { label: 'Government Schemes', href: '/schemes', icon: ScrollText },
  { label: 'Announcements', href: '/announcements', icon: Megaphone },
  { label: 'Events & Gram Sabha', href: '/events', icon: CalendarDays },
  { label: 'Media Library', href: '/media', icon: Images },
  { label: 'Reports', href: '/reports', icon: ChartColumn },
  { label: 'Audit Logs', href: '/audit-logs', icon: History },
  { label: 'Settings', href: '/settings', icon: Settings },
];

/** Module sections, addressed by their URL segment (e.g. "finance"). */
export const moduleSections = navigation.filter((item) => item.href !== '/');

export function findSection(segment: string): NavItem | undefined {
  return moduleSections.find((item) => item.href === `/${segment}`);
}

export function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
