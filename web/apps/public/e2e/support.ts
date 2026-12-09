/// <reference types="node" />
/** The public site under test (run by web/scripts/e2e-local.mjs, never by `npm test`). */
import { callApi, e2eEnv, e2eSite } from '@gp/session/testing';

export { errorOf, newPhone, store, type Jar } from '@gp/session/testing';

export const API_URL = e2eEnv('E2E_API_URL');

const publicSite = e2eSite({
  url: e2eEnv('E2E_PUBLIC_URL'),
  origin: e2eEnv('E2E_PUBLIC_ORIGIN'),
  cookieSecret: e2eEnv('E2E_PUBLIC_SECRET'),
  prefix: 'gpp',
});

export const { site, tokensOf, requestCode } = publicSite;
export const ACCESS_COOKIE = publicSite.accessCookie;
export const REFRESH_COOKIE = publicSite.refreshCookie;

export interface Geography {
  stateId: string;
  districtId: string;
  talukaId: string;
  gramPanchayatId: string;
  villageId: string;
  wardId: string;
  localityId: string;
  /** Inactive state (its district is active): never offered publicly. */
  hiddenStateId: string;
  hiddenDistrictId: string;
  /** Inactive Gram Panchayat in the active taluka, with an active village: neither is offered. */
  hiddenGramPanchayatId: string;
  hiddenVillageId: string;
}
export const GEOGRAPHY = JSON.parse(e2eEnv('E2E_GEOGRAPHY')) as Geography;

export const api = (path: string, options?: Parameters<typeof callApi>[2]) => callApi(API_URL, path, options);
