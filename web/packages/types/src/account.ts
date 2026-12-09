import { type DevicePlatform, type ConsentPurpose, type RequiredConsent } from './auth';
import { type Role, type ScopeLevel } from './access';

export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'] as const;
export type Gender = (typeof GENDERS)[number];

/** A place with its name in the requested language. */
export interface NamedPlace {
  id: string;
  name: string;
}

export interface WardRef extends NamedPlace {
  number: number;
}

/** `data` of GET /citizen/me and PATCH /citizen/me. Timestamps are ISO 8601 strings. */
export interface Profile {
  id: string;
  phone: string;
  fullName: string | null;
  email: string | null;
  gender: Gender | null;
  preferredLanguageCode: string;
  home: {
    /** The address chain of the home place (from its Gram Panchayat); null without a home. */
    country?: NamedPlace | null;
    state?: NamedPlace | null;
    district?: NamedPlace | null;
    taluka?: NamedPlace | null;
    gramPanchayat: NamedPlace | null;
    village: NamedPlace | null;
    ward: WardRef | null;
    locality: NamedPlace | null;
  };
  /** House, street and area (the village and Panchayat are in `home`). */
  addressLine: string | null;
  /** Six-digit PIN code. */
  pinCode: string | null;
  /** Always false for now: the platform has no email verification yet. */
  emailVerified: boolean;
  /** Set when there is a profile photo (served privately to its owner); `updatedAt` changes with it. */
  photo: { updatedAt: string } | null;
  roles: {
    id: string;
    role: Role;
    scopeLevel: ScopeLevel;
    /** "<scopeLevel>:<id>" or "NATIONAL:ALL". */
    scopeKey: string;
    /** Name of the state / district / taluka / Panchayat in the request language; null for NATIONAL. */
    scopeName: string | null;
    departmentId: string | null;
  }[];
  createdAt: string;
}

/** An item of GET /citizen/me/consents: the latest decision per purpose. */
export interface ConsentRecord {
  purpose: ConsentPurpose;
  version: string;
  granted: boolean;
  createdAt: string;
}

/** `data` of GET /citizen/me/consents/outstanding. */
export interface OutstandingConsents {
  outstanding: RequiredConsent[];
}

/** An item of GET /citizen/me/sessions: one sign-in (revoke it with DELETE /citizen/me/sessions/:id). */
export interface AccountSession {
  /** Id of the sign-in (stable across token refreshes). */
  id: string;
  /** The sign-in making this request. */
  current: boolean;
  platform: DevicePlatform | null;
  userAgent: string | null;
  /** Masked address, e.g. "203.0.113.x" or "2001:db8:1::x". */
  network: string | null;
  signedInAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string;
}
