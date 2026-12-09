/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeLookup } from './places';

const ID = '0190a6d0-0000-7000-8000-000000000001';

describe('place lookups', () => {
  it('maps each allowed level to its public geography endpoint', () => {
    assert.deepEqual(placeLookup('states', null), { path: '/public/geography/states', paginated: false });
    assert.equal(placeLookup('districts', ID)?.path, `/public/geography/states/${ID}/districts`);
    assert.equal(placeLookup('talukas', ID)?.path, `/public/geography/districts/${ID}/talukas`);
    assert.deepEqual(placeLookup('panchayats', ID), {
      path: `/public/geography/talukas/${ID}/panchayats`,
      paginated: true,
    });
    assert.equal(placeLookup('places', ID)?.path, `/public/geography/panchayats/${ID}/places`);
    assert.deepEqual(placeLookup('countries', null), {
      path: '/public/geography/countries',
      paginated: false,
    });
    assert.equal(placeLookup('states', ID)?.path, `/public/geography/countries/${ID}/states`);
    assert.equal(placeLookup('villages', ID)?.path, `/public/geography/talukas/${ID}/villages`);
  });

  it('refuses anything else: unknown levels, bad ids, path tricks', () => {
    for (const [level, parent] of [
      ['users', ID],
      ['districts', null],
      ['districts', 'abc'],
      ['districts', `${ID}/../../admin`],
      ['districts', '../citizen/me'],
      ['countries', ID],
      ['villages', null],
      ['states', 'abc'],
      [null, null],
    ] as const) {
      assert.equal(placeLookup(level, parent), null, `${level} ${parent}`);
    }
  });
});
