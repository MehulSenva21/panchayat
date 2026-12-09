/// <reference types="node" />
/** The admin site under test (run by web/scripts/e2e-local.mjs, never by `npm test`). */
import assert from 'node:assert/strict';
import { callApi, e2eEnv, e2eSite, otpFor, store, type Jar } from '@gp/session/testing';

export { errorOf, newPhone, otpFor, store, type Jar } from '@gp/session/testing';

export const API_URL = e2eEnv('E2E_API_URL');

const adminSite = e2eSite({
  url: e2eEnv('E2E_ADMIN_URL'),
  origin: e2eEnv('E2E_ADMIN_ORIGIN'),
  cookieSecret: e2eEnv('E2E_ADMIN_SECRET'),
  prefix: 'gpa',
});

export const { site, tokensOf, requestCode } = adminSite;
export const ACCESS_COOKIE = adminSite.accessCookie;
export const REFRESH_COOKIE = adminSite.refreshCookie;

interface Official {
  id: string;
  phone: string;
}
/** Officials inserted by the runner; none has accepted any terms at the start. */
export const STAFF = JSON.parse(e2eEnv('E2E_STAFF')) as {
  superAdmin: Official;
  financeManager: Official;
  suspended: Official;
};

/** Places inserted by the runner: one state, district, taluka and Gram Panchayat. */
export const GEOGRAPHY = JSON.parse(e2eEnv('E2E_GEOGRAPHY')) as {
  stateId: string;
  districtId: string;
  talukaId: string;
  gramPanchayatId: string;
};

/** Signs an official in through the admin site and accepts whatever terms they owe, as the consent page does. */
export async function signInReady(phone: string): Promise<Jar> {
  const code = await requestCode(phone);
  const res = await site('/session/otp/verify', { body: { phone, code } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const jar = store(new Map(), res.setCookies);
  const { consentsRequired } = (
    res.body as { data: { consentsRequired: { purpose: string; version: string }[] } }
  ).data;
  if (consentsRequired.length > 0) {
    const consents = consentsRequired.map((c) => ({ ...c, granted: true }));
    const accepted = await site('/session/consents', { body: { consents }, jar });
    assert.equal(accepted.status, 204, JSON.stringify(accepted.body));
    store(jar, accepted.setCookies);
  }
  return jar;
}

export const api = (path: string, options?: Parameters<typeof callApi>[2]) => callApi(API_URL, path, options);

/** Registers a citizen directly at the API (the public site's flow is tested in apps/public/e2e). */
export async function registerCitizen(phone: string): Promise<{ id: string; accessToken: string }> {
  const requested = await api('/auth/otp/request', { method: 'POST', body: { phone } });
  if (requested.status !== 202) throw new Error(`OTP request failed: ${requested.status}`);
  const code = await otpFor(phone);
  const res = await api('/auth/otp/verify', {
    method: 'POST',
    body: {
      phone,
      code,
      consents: [
        { purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true },
        { purpose: 'PRIVACY_POLICY', version: '1.0', granted: true },
      ],
    },
  });
  if (res.status !== 200) throw new Error(`Citizen registration failed: ${res.status}`);
  const data = res.body.data as { accessToken: string; user: { id: string } };
  return { id: data.user.id, accessToken: data.accessToken };
}
