/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type SessionError } from '@gp/api-client';
import {
  describeConsentError,
  describeStaffSignInError,
  destinationAfterStaffSignIn,
  maskPhone,
} from './sign-in-logic';

const error = (code: string, details?: unknown, retryAfterSeconds?: number): SessionError => ({
  code,
  message: 'server text that is never shown',
  details,
  retryAfterSeconds,
});
const user = { id: 'u1', phone: '+919812345678', fullName: 'Asha', preferredLanguageCode: 'gu' };

describe('admin sign-in logic', () => {
  it('goes to the consent page while terms are owed, keeping where to return', () => {
    const owed = [{ purpose: 'TERMS_OF_SERVICE' as const, version: '2.0' }];
    assert.equal(
      destinationAfterStaffSignIn({ user, consentsRequired: [], returnTo: '/finance' }),
      '/finance',
    );
    assert.equal(destinationAfterStaffSignIn({ user, consentsRequired: owed, returnTo: '/' }), '/consent');
    assert.equal(
      destinationAfterStaffSignIn({ user, consentsRequired: owed, returnTo: '/finance' }),
      '/consent?returnTo=%2Ffinance',
    );
  });

  it('refuses non-officials with one message that does not say whether the number exists', () => {
    const message = describeStaffSignInError(error('NO_ADMIN_ACCESS'), 'code');
    assert.equal(message.restart, true);
    assert.equal(message.field, 'form');
    assert.doesNotMatch(message.message, /registered|unknown|citizen|suspended|exist/i);
  });

  it('describes code errors with attempts left, and restarts when the code is spent', () => {
    assert.match(
      describeStaffSignInError(error('OTP_INVALID', { remainingAttempts: 2 }), 'code').message,
      /2 attempts left/,
    );
    assert.equal(
      describeStaffSignInError(error('OTP_INVALID', { remainingAttempts: 0 }), 'code').restart,
      true,
    );
    assert.equal(describeStaffSignInError(error('OTP_EXPIRED'), 'code').restart, true);
    assert.equal(describeStaffSignInError(error('VALIDATION_FAILED'), 'phone').field, 'phone');
    assert.equal(describeStaffSignInError(error('VALIDATION_FAILED'), 'code').field, 'code');
  });

  it('gives waits and never shows server text', () => {
    assert.match(
      describeStaffSignInError(error('RATE_LIMITED', undefined, 90), 'phone').message,
      /2 minutes/,
    );
    for (const code of ['INTERNAL_ERROR', 'SOMETHING_NEW', 'NETWORK_ERROR']) {
      assert.doesNotMatch(describeStaffSignInError(error(code), 'phone').message, /server text/);
    }
  });

  it('sends a consent page whose session ended back to sign in, and reloads for new versions', () => {
    assert.deepEqual(describeConsentError(error('SESSION_INVALID')), { kind: 'sign-in' });
    assert.equal(describeConsentError(error('CONSENT_VERSION_OUTDATED')).kind, 'reload');
    assert.equal(describeConsentError(error('INTERNAL_ERROR')).kind, 'message');
  });

  it('masks the number', () => {
    assert.equal(maskPhone('+919812345678'), '******5678');
  });
});
