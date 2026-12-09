/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deleteAccountSchema, updateProfileSchema } from './account';
import { verifyOtpSchema } from './auth';
import { acceptConsents, consentsSchema } from './consent';

const UUID = '0190a6d0-0000-7000-8000-000000000001';

describe('consents', () => {
  it('accepts exactly the documents and versions the API listed', () => {
    const decisions = acceptConsents([
      { purpose: 'TERMS_OF_SERVICE', version: '2.0' },
      { purpose: 'PRIVACY_POLICY', version: '1.1' },
    ]);
    assert.deepEqual(decisions, [
      { purpose: 'TERMS_OF_SERVICE', version: '2.0', granted: true },
      { purpose: 'PRIVACY_POLICY', version: '1.1', granted: true },
    ]);
    assert.ok(consentsSchema.safeParse(decisions).success);
  });

  it('rejects unknown purposes, empty or long versions and too many decisions', () => {
    const one = { purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true };
    assert.equal(consentsSchema.safeParse([{ ...one, purpose: 'MARKETING' }]).success, false);
    assert.equal(consentsSchema.safeParse([{ ...one, version: '' }]).success, false);
    assert.equal(consentsSchema.safeParse([{ ...one, version: 'x'.repeat(33) }]).success, false);
    assert.equal(consentsSchema.safeParse(Array(11).fill(one)).success, false);
  });

  it('lets the sign-in retry carry consents', () => {
    const parsed = verifyOtpSchema.safeParse({
      phone: '+919876543210',
      code: '123456',
      consents: acceptConsents([{ purpose: 'PRIVACY_POLICY', version: '1.0' }]),
    });
    assert.ok(parsed.success);
  });
});

describe('account deletion', () => {
  it('needs the retyped number and a 6-digit code', () => {
    assert.ok(deleteAccountSchema.safeParse({ confirmPhone: '98765 43210', code: '004211' }).success);
    assert.equal(deleteAccountSchema.safeParse({ confirmPhone: '98765 43210' }).success, false);
    assert.equal(
      deleteAccountSchema.safeParse({ confirmPhone: '98765 43210', code: '12345' }).success,
      false,
    );
    assert.equal(deleteAccountSchema.safeParse({ code: '123456' }).success, false);
  });
});

describe('profile update', () => {
  it('normalises names to NFC and trims them, like the API', () => {
    const decomposed = 'ક'.normalize('NFD') + 'ા'; // same text, different code points
    const parsed = updateProfileSchema.parse({ fullName: `  ${decomposed}  ` });
    assert.equal(parsed.fullName, decomposed.normalize('NFC'));
  });

  it('allows clearing optional fields with null and checks their shape', () => {
    assert.ok(updateProfileSchema.safeParse({ email: null, gender: null }).success);
    assert.equal(updateProfileSchema.safeParse({ email: 'not-an-email' }).success, false);
    assert.equal(updateProfileSchema.safeParse({ gender: 'UNKNOWN' }).success, false);
    assert.equal(updateProfileSchema.safeParse({ fullName: '   ' }).success, false);
    assert.equal(updateProfileSchema.safeParse({ preferredLanguageCode: 'GU' }).success, false);
  });

  it('accepts a home place of ids only', () => {
    assert.ok(updateProfileSchema.safeParse({ home: { gramPanchayatId: UUID, villageId: UUID } }).success);
    assert.ok(updateProfileSchema.safeParse({ home: { gramPanchayatId: null } }).success);
    assert.equal(updateProfileSchema.safeParse({ home: { gramPanchayatId: 'abc' } }).success, false);
    // By village alone (the API takes the Panchayat from it); an empty home is refused.
    assert.ok(updateProfileSchema.safeParse({ home: { villageId: UUID } }).success);
    assert.equal(updateProfileSchema.safeParse({ home: {} }).success, false);
  });
});
