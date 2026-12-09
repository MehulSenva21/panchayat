import { redirect } from 'next/navigation';

/** Geographic Management opens on its first level. */
export default function GeographyPage(): never {
  redirect('/geography/states');
}
