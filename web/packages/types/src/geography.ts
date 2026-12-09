import { type NamedPlace, type WardRef } from './account';

/** Items of GET /public/geography/countries. */
export interface GeoCountry extends NamedPlace {
  /** ISO 3166-1 alpha-2, e.g. "IN". */
  code: string;
}

/** Items of GET /public/geography/talukas/:id/villages: villages a resident can choose as home. */
export interface HomeVillage extends NamedPlace {
  /** The village's Gram Panchayat, which becomes the home Panchayat. */
  gramPanchayatId: string;
}

/** Items of GET /public/geography/states (and /countries/:id/states). */
export interface GeoState extends NamedPlace {
  code: string;
}

/** Items of GET /public/geography/states/:id/districts and /districts/:id/talukas. */
export type GeoArea = NamedPlace;

/** Items of GET /public/geography/talukas/:id/panchayats (paginated). */
export interface PanchayatSummary extends NamedPlace {
  slug: string;
}

/** `data` of GET /public/geography/panchayats/:id/places (registration home-place picker). */
export interface PanchayatPlaces {
  villages: NamedPlace[];
  wards: (WardRef & { villageId: string | null })[];
  localities: (NamedPlace & {
    villageId: string;
    wardId: string | null;
    parentId: string | null;
    type: { code: string; name: string };
  })[];
}

/** Items of GET /admin/scope/panchayats (paginated): Panchayats inside the caller's scope. */
export interface ScopePanchayat extends PanchayatSummary {
  isActive: boolean;
  stateId: string;
  district: NamedPlace;
  taluka: NamedPlace;
}
