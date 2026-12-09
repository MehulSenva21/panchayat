/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '@gp/api-client';
import { adminReturnTo, classifyAdminError, consentPath, signInPath } from './admin-outcome';

const apiError = (status: number, code: string) => new ApiError(status, { code, message: 'x' });

describe('admin outcomes', () => {
  it('maps API answers to what the page does', () => {
    assert.equal(classifyAdminError(apiError(401, 'UNAUTHENTICATED')), 'sign-in');
    assert.equal(classifyAdminError(apiError(401, 'SESSION_INVALID')), 'sign-in');
    assert.equal(classifyAdminError(apiError(403, 'CONSENT_REQUIRED')), 'consent');
    assert.equal(classifyAdminError(apiError(403, 'NO_ADMIN_ACCESS')), 'no-access');
    assert.equal(classifyAdminError(apiError(403, 'ACCOUNT_SUSPENDED')), 'sign-in');
    // A session not from the official sign-in (citizen sign-in, or older than sign-in methods).
    assert.equal(classifyAdminError(apiError(403, 'STAFF_SESSION_REQUIRED')), 'sign-in');
    assert.equal(classifyAdminError(apiError(403, 'FORBIDDEN')), 'forbidden');
    assert.equal(classifyAdminError(apiError(403, 'SCOPE_VIOLATION')), 'forbidden');
    assert.equal(classifyAdminError(apiError(404, 'NOT_FOUND')), 'not-found');
    assert.equal(classifyAdminError(apiError(409, 'REFRESH_IN_PROGRESS')), 'unavailable');
    assert.equal(classifyAdminError(apiError(503, 'SERVICE_UNAVAILABLE')), 'unavailable');
    assert.equal(classifyAdminError(new TypeError('fetch failed')), 'unavailable');
  });

  it('builds sign-in and consent links that come back to a same-site path', () => {
    assert.equal(signInPath('/finance?year=2026'), '/sign-in?returnTo=%2Ffinance%3Fyear%3D2026');
    assert.equal(signInPath('/'), '/sign-in');
    assert.equal(signInPath('https://attacker.example/'), '/sign-in');
    assert.equal(consentPath('/users'), '/consent?returnTo=%2Fusers');
    assert.equal(consentPath('//attacker.example'), '/consent');
  });

  it('never returns to the sign-in or consent page itself', () => {
    assert.equal(adminReturnTo('/sign-in?returnTo=%2Ffinance'), '/');
    assert.equal(adminReturnTo('/consent'), '/');
    assert.equal(adminReturnTo('/consents-report'), '/consents-report');
    assert.equal(adminReturnTo(null), '/');
  });
});
