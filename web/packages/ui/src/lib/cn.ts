export type ClassValue = string | false | null | undefined;

/** Joins class names, skipping empty values. Components keep their classes conflict-free, so no merging is needed. */
export function cn(...classes: ClassValue[]): string {
  return classes.filter(Boolean).join(' ');
}
