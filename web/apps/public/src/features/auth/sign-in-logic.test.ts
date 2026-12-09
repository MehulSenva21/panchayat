/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  afterVerification,
  authPageHref,
  consentsFromError,
  describeError,
  destinationAfterSignIn,
  formatWait,
  maskPhone,
} from './sign-in-logic';

const error = (code: string, details?: unknown, retryAfterSeconds?: number) => ({
  code,
  message: code,
  details,
  retryAfterSeconds,
});

describe('sign-in messages', () => {
  it('counts down wrong codes and restarts when none are left', () => {
    assert.deepEqual(describeError(error('OTP_INVALID', { remainingAttempts: 3 }), 'code'), {
      field: 'code',
      message: 'That code is not correct. 3 attempts left.',
    });
    assert.match(
      describeError(error('OTP_INVALID', { remainingAttempts: 1 }), 'code').message,
      /1 attempt left/,
    );
    assert.equal(describeError(error('OTP_INVALID', { remainingAttempts: 0 }), 'code').restart, true);
    assert.equal(describeError(error('OTP_EXPIRED'), 'code').restart, true);
    assert.equal(describeError(error('OTP_TOO_MANY_ATTEMPTS'), 'code').restart, true);
  });

  it('puts validation errors on the field of the current step', () => {
    assert.equal(describeError(error('VALIDATION_FAILED'), 'phone').field, 'phone');
    assert.equal(describeError(error('VALIDATION_FAILED'), 'code').field, 'code');
    assert.equal(describeError(error('INVALID_PHONE'), 'code').field, 'phone');
  });

  it('says how long to wait when rate limited', () => {
    const message = describeError(error('RATE_LIMITED', undefined, 90), 'phone');
    assert.equal(message.message, 'Too many attempts. Please try again in 2 minutes.');
    assert.equal(message.retryAfterSeconds, 90);
  });

  it('covers suspension, delivery, network and unknown failures without internal detail', () => {
    assert.match(describeError(error('ACCOUNT_SUSPENDED'), 'code').message, /suspended/);
    assert.match(describeError(error('OTP_DELIVERY_FAILED'), 'phone').message, /could not send/);
    assert.match(describeError(error('NETWORK_ERROR'), 'phone').message, /cannot be reached/);
    assert.equal(
      describeError(error('SOMETHING_NEW'), 'phone').message,
      'Something went wrong. Please try again.',
    );
  });
});

describe('consent step', () => {
  it('takes the documents from CONSENT_REQUIRED and CONSENT_VERSION_OUTDATED', () => {
    const docs = [{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }];
    assert.deepEqual(consentsFromError(error('CONSENT_REQUIRED', { required: docs })), docs);
    assert.deepEqual(consentsFromError(error('CONSENT_VERSION_OUTDATED', { current: docs })), docs);
  });

  it('ignores malformed details and other errors', () => {
    assert.equal(consentsFromError(error('CONSENT_REQUIRED', { required: [] })), null);
    assert.equal(
      consentsFromError(error('CONSENT_REQUIRED', { required: [{ purpose: 'MARKETING', version: '1' }] })),
      null,
    );
    assert.equal(
      consentsFromError(
        error('CONSENT_REQUIRED', { required: [{ purpose: 'PRIVACY_POLICY', version: '' }] }),
      ),
      null,
    );
    assert.equal(
      consentsFromError(error('OTP_INVALID', { required: [{ purpose: 'PRIVACY_POLICY', version: '1' }] })),
      null,
    );
  });
});

describe('after sign-in', () => {
  it('sends new people and nameless accounts to complete their profile, keeping where they were going', () => {
    assert.equal(
      destinationAfterSignIn({ isNewUser: true, user: { fullName: null }, returnTo: '/funds?y=2026' }),
      '/account/complete-profile?returnTo=%2Ffunds%3Fy%3D2026',
    );
    assert.equal(
      destinationAfterSignIn({ isNewUser: false, user: { fullName: null }, returnTo: '/' }),
      '/account/complete-profile',
    );
    assert.equal(
      destinationAfterSignIn({ isNewUser: false, user: { fullName: 'Asha' }, returnTo: '/funds' }),
      '/funds',
    );
  });

  it('formats waits and masks numbers', () => {
    assert.equal(formatWait(1), '1 second');
    assert.equal(formatWait(45), '45 seconds');
    assert.equal(formatWait(61), '2 minutes');
    assert.equal(maskPhone('+91 98765 43210'), '******3210');
  });
});

describe('sign-up page', () => {
  const verified = (isNewUser: boolean, fullName: string | null, returnTo = '/notices') => ({
    isNewUser,
    user: { fullName },
    returnTo,
  });

  it('links between sign-in and sign-up, keeping returnTo', () => {
    assert.equal(authPageHref('sign-up', '/notices?page=2'), '/sign-up?returnTo=%2Fnotices%3Fpage%3D2');
    assert.equal(authPageHref('sign-in', '/'), '/sign-in?returnTo=%2F');
  });

  it('sends a newly registered citizen to complete the profile, then on to returnTo', () => {
    assert.deepEqual(afterVerification('sign-up', verified(true, null)), {
      step: 'done',
      next: '/account/complete-profile?returnTo=%2Fnotices',
    });
  });

  it('tells an already registered citizen on the sign-up page that no new account was made', () => {
    assert.deepEqual(afterVerification('sign-up', verified(false, 'Meena Desai')), {
      step: 'existing',
      next: '/notices',
    });
    assert.deepEqual(afterVerification('sign-up', verified(false, null)), {
      step: 'existing',
      next: '/account/complete-profile?returnTo=%2Fnotices',
    });
  });

  it('keeps sign-in unchanged', () => {
    assert.deepEqual(afterVerification('sign-in', verified(false, 'Meena Desai')), {
      step: 'done',
      next: '/notices',
    });
    assert.deepEqual(afterVerification('sign-in', verified(true, null, '/')), {
      step: 'done',
      next: '/account/complete-profile',
    });
  });
});
