/// <reference types="node" />
import { type PanchayatPlaces, type Profile } from '@gp/types';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildProfilePatch,
  homeAddress,
  describeProfileError,
  initialProfileValues,
  isProfileDirty,
  latestLoads,
  levelsBelow,
  localitiesFor,
  placeListHint,
  validateProfileForm,
  wardsFor,
} from './profile-logic';

const GP = '0190a6d0-0000-7000-8000-000000000001';
const VILLAGE = '0190a6d0-0000-7000-8000-000000000002';
const WARD = '0190a6d0-0000-7000-8000-000000000003';

const empty: Profile = {
  id: 'u1',
  phone: '+919876543210',
  fullName: null,
  email: null,
  gender: null,
  preferredLanguageCode: 'gu',
  home: { gramPanchayat: null, village: null, ward: null, locality: null },
  addressLine: null,
  pinCode: null,
  emailVerified: false,
  photo: null,
  roles: [],
  createdAt: '2026-12-08T10:00:00.000Z',
};

describe('profile patch', () => {
  it('sends the name and the chosen home place, leaving unset optional fields out', () => {
    const values = {
      ...initialProfileValues(empty),
      fullName: 'Asha Patel',
      gramPanchayatId: GP,
      villageId: VILLAGE,
    };
    // Chosen by village: the API makes the village's Gram Panchayat the home Panchayat.
    assert.deepEqual(buildProfilePatch(values, empty), {
      fullName: 'Asha Patel',
      home: { villageId: VILLAGE },
    });
    // A home Panchayat without a village (saved earlier) is still sent as the Panchayat.
    assert.deepEqual(
      buildProfilePatch({ ...initialProfileValues(empty), fullName: 'Asha', gramPanchayatId: GP }, empty)
        .home,
      { gramPanchayatId: GP },
    );
  });

  it('writes the saved home as an address, most specific first', () => {
    const home: Profile['home'] = {
      country: { id: 'c', name: 'India' },
      state: { id: 's', name: 'Gujarat' },
      district: { id: 'd', name: 'Mehsana' },
      taluka: { id: 't', name: 'Kadi' },
      gramPanchayat: { id: GP, name: 'Daran Gram Panchayat' },
      village: { id: VILLAGE, name: 'Daran' },
      ward: null,
      locality: null,
    };
    assert.equal(homeAddress(home), 'Daran, Kadi, Mehsana, Gujarat, India');
    assert.equal(
      homeAddress({ ...home, village: null }),
      'Daran Gram Panchayat, Kadi, Mehsana, Gujarat, India',
    );
  });

  it('clears stored optional values with null and leaves an unchanged home place alone', () => {
    const stored: Profile = {
      ...empty,
      fullName: 'Asha',
      email: 'asha@example.test',
      gender: 'FEMALE',
      home: { gramPanchayat: { id: GP, name: 'Sample' }, village: null, ward: null, locality: null },
    };
    const values = { ...initialProfileValues(stored), email: '', gender: '' as const };
    assert.deepEqual(buildProfilePatch(values, stored), { fullName: 'Asha', email: null, gender: null });
  });

  it('requires a name and checks the email like the API', () => {
    assert.deepEqual(
      validateProfileForm(initialProfileValues(empty), empty).fullName,
      'Enter your full name.',
    );
    const bad = { ...initialProfileValues(empty), fullName: 'Asha', email: 'not-an-email' };
    assert.match(validateProfileForm(bad, empty).email ?? '', /valid email/);
    assert.deepEqual(validateProfileForm({ ...initialProfileValues(empty), fullName: 'Asha' }, empty), {});
  });
});

describe('place lists', () => {
  const places: PanchayatPlaces = {
    villages: [{ id: VILLAGE, name: 'Sample' }],
    wards: [
      { id: WARD, number: 1, name: 'East', villageId: VILLAGE },
      { id: 'w2', number: 2, name: 'West', villageId: 'other' },
    ],
    localities: [
      {
        id: 'l1',
        name: 'Patel falia',
        villageId: VILLAGE,
        wardId: WARD,
        parentId: null,
        type: { code: 'FALIA', name: 'Falia' },
      },
      {
        id: 'l2',
        name: 'Far',
        villageId: 'other',
        wardId: null,
        parentId: null,
        type: { code: 'FALIA', name: 'Falia' },
      },
    ],
  };

  it('narrows wards and localities to the chosen village and ward', () => {
    assert.deepEqual(
      wardsFor(places, VILLAGE).map((w) => w.id),
      [WARD],
    );
    assert.equal(wardsFor(places, '').length, 2);
    assert.deepEqual(
      localitiesFor(places, VILLAGE, WARD).map((l) => l.id),
      ['l1'],
    );
    assert.equal(localitiesFor(places, '', '').length, 2);
  });
});

describe('save errors', () => {
  it('maps API validation details (both shapes) to fields', () => {
    assert.ok(
      describeProfileError({
        code: 'VALIDATION_FAILED',
        message: 'x',
        details: [{ field: 'email', errors: ['bad'] }],
      }).errors.email,
    );
    assert.ok(
      describeProfileError({
        code: 'VALIDATION_FAILED',
        message: 'x',
        details: [{ field: 'home.villageId', message: 'bad' }],
      }).errors.home,
    );
  });

  it('asks to choose the place again for an unavailable Panchayat, and to sign in when the session ended', () => {
    assert.ok(describeProfileError({ code: 'INVALID_REFERENCE', message: 'x' }).errors.home);
    assert.equal(describeProfileError({ code: 'SESSION_INVALID', message: 'x' }).signIn, true);
    assert.equal(describeProfileError({ code: 'REFRESH_TOKEN_REUSED', message: 'x' }).signIn, true);
  });
});

describe('profile page (address, PIN code, unsaved changes)', () => {
  const saved: Profile = {
    ...empty,
    fullName: 'Asha Patel',
    addressLine: '12, Main Road',
    pinCode: '382010',
  };

  it('sends a changed address and PIN code, trimmed, and clears them with null', () => {
    const changed = { ...initialProfileValues(saved), addressLine: ' 14, Main Road ', pinCode: '' };
    assert.deepEqual(buildProfilePatch(changed, saved), {
      fullName: 'Asha Patel',
      addressLine: '14, Main Road',
      pinCode: null,
    });
    // Empty and never set: not sent at all.
    assert.deepEqual(buildProfilePatch({ ...initialProfileValues(empty), fullName: 'A' }, empty), {
      fullName: 'A',
    });
  });

  it('checks the PIN code and the address length like the API', () => {
    const values = initialProfileValues(saved);
    assert.deepEqual(validateProfileForm({ ...values, pinCode: '012345' }, saved), {
      pinCode: 'Enter a six-digit PIN code, or leave it empty.',
    });
    assert.deepEqual(validateProfileForm({ ...values, pinCode: '38201' }, saved), {
      pinCode: 'Enter a six-digit PIN code, or leave it empty.',
    });
    assert.deepEqual(validateProfileForm({ ...values, addressLine: 'x'.repeat(301) }, saved), {
      addressLine: 'Enter your address in up to 300 characters.',
    });
    assert.deepEqual(validateProfileForm(values, saved), {});
  });

  it('knows when there are unsaved changes (ignoring surrounding spaces)', () => {
    const values = initialProfileValues(saved);
    assert.equal(isProfileDirty(values, saved), false);
    assert.equal(isProfileDirty({ ...values, fullName: ' Asha Patel ' }, saved), false);
    assert.equal(isProfileDirty({ ...values, pinCode: '382011' }, saved), true);
    assert.equal(isProfileDirty({ ...values, gender: 'FEMALE' }, saved), true);
    assert.equal(isProfileDirty({ ...values, gramPanchayatId: GP }, saved), true);
  });

  it('puts an email used by another account on the email field', () => {
    assert.deepEqual(describeProfileError({ code: 'EMAIL_IN_USE', message: 'x' }), {
      errors: { email: 'This email address is already used by another account.' },
    });
    assert.deepEqual(
      describeProfileError({
        code: 'VALIDATION_FAILED',
        message: 'x',
        details: [{ field: 'pinCode', message: 'bad' }],
      }),
      { errors: { pinCode: 'Please check this field.' } },
    );
  });
});

describe('place pickers', () => {
  it('explains an empty list instead of looking broken', () => {
    assert.equal(
      placeListHint('states', { parentChosen: true, loading: false, count: 0 }),
      'No state of this country is open on the platform yet.',
    );
    assert.equal(
      placeListHint('districts', { parentChosen: true, loading: false, count: 0 }),
      'No district of this state is open on the platform yet.',
    );
    assert.equal(
      placeListHint('talukas', { parentChosen: true, loading: false, count: 0 }),
      'No taluka of this district is open on the platform yet.',
    );
    assert.equal(
      placeListHint('villages', { parentChosen: true, loading: false, count: 0 }),
      'No village of this taluka is open on the platform yet.',
    );
  });

  it('asks for the level above first, and shows loading', () => {
    assert.equal(
      placeListHint('districts', { parentChosen: false, loading: false, count: 0 }),
      'Choose a state first.',
    );
    assert.equal(
      placeListHint('villages', { parentChosen: false, loading: false, count: 0 }),
      'Choose a taluka first.',
    );
    assert.equal(
      placeListHint('talukas', { parentChosen: true, loading: true, count: 0 }),
      'Loading talukas…',
    );
  });

  it('says nothing extra when there is a choice (the village picker explains the home Panchayat)', () => {
    assert.equal(placeListHint('states', { parentChosen: true, loading: false, count: 2 }), undefined);
    assert.equal(placeListHint('districts', { parentChosen: true, loading: false, count: 1 }), undefined);
    assert.equal(
      placeListHint('villages', { parentChosen: true, loading: false, count: 3 }),
      'Your Gram Panchayat is the one your village belongs to.',
    );
  });

  it('clears every list below the one that changed', () => {
    assert.deepEqual(levelsBelow('country'), ['states', 'districts', 'talukas', 'villages', 'places']);
    assert.deepEqual(levelsBelow('states'), ['districts', 'talukas', 'villages', 'places']);
    assert.deepEqual(levelsBelow('talukas'), ['villages', 'places']);
    assert.deepEqual(levelsBelow('places'), []);
  });

  it('applies only the newest load when the parent changes before an answer arrives', () => {
    const loads = latestLoads<'districts' | 'talukas'>();
    const forStateA = loads.start('districts');
    const forStateB = loads.start('districts'); // the citizen picked another state
    assert.equal(loads.isNewest('districts', forStateB), true);
    assert.equal(loads.isNewest('districts', forStateA), false); // A's slower answer is ignored
    const talukasOfB = loads.start('talukas');
    loads.drop('talukas'); // the state changed again: pending taluka loads are forgotten
    assert.equal(loads.isNewest('talukas', talukasOfB), false);
    assert.equal(loads.isNewest('districts', forStateB), true); // other lists are unaffected
  });
});
