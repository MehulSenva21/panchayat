/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deepestPlace, selectPlace } from './places';

describe('place selection', () => {
  const full = { STATE: 's', DISTRICT: 'd', TALUKA: 't', PANCHAYAT: 'p', VILLAGE: 'v' };

  it('choosing a place clears every level below it', () => {
    assert.deepEqual(selectPlace(full, 'DISTRICT', 'd2'), { STATE: 's', DISTRICT: 'd2' });
    assert.deepEqual(selectPlace(full, 'STATE', ''), {});
    assert.deepEqual(selectPlace({}, 'STATE', 's'), { STATE: 's' });
  });

  it('finds the most specific place chosen', () => {
    assert.deepEqual(deepestPlace(full), { level: 'VILLAGE', id: 'v' });
    assert.deepEqual(deepestPlace({ STATE: 's', DISTRICT: 'd' }), { level: 'DISTRICT', id: 'd' });
    assert.equal(deepestPlace({}), null);
  });
});
