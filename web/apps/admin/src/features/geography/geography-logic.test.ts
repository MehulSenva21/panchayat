/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type GeoRow,
  childHref,
  describeGeoError,
  filtersFromParams,
  formValues,
  geoBody,
  listQuery,
  validateGeoForm,
} from './geography-logic';

const S = '0190a6d0-0000-7000-8000-000000000001';
const D = '0190a6d0-0000-7000-8000-000000000002';
const T = '0190a6d0-0000-7000-8000-000000000003';
const C = '0190a6d0-0000-7000-8000-0000000000c1';
const P = '0190a6d0-0000-7000-8000-000000000004';

const row = (over: Partial<GeoRow> = {}): GeoRow => ({
  id: D,
  name: { en: 'Mehsana', gu: 'મહેસાણા' },
  displayName: 'Mehsana',
  description: null,
  isActive: true,
  code: 'MSN',
  state: { id: S, name: 'Gujarat' },
  createdBy: null,
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-08T00:00:00Z',
  canManage: true,
  ...over,
});

describe('geography: lists', () => {
  it('asks for the most specific place filter only, with search and status', () => {
    const q = new URLSearchParams(
      listQuery({ search: ' Kadi ', status: 'active', places: { STATE: S, DISTRICT: D }, countryId: '' }, 2),
    );
    assert.equal(q.get('districtId'), D);
    assert.equal(q.get('stateId'), null);
    assert.equal(q.get('countryId'), null);
    assert.equal(q.get('search'), 'Kadi');
    assert.equal(q.get('status'), 'active');
    assert.equal(q.get('page'), '2');
  });

  it('lists a country’s states and links a country to them', () => {
    const q = new URLSearchParams(listQuery({ search: '', status: 'all', places: {}, countryId: C }, 1));
    assert.equal(q.get('countryId'), C);
    assert.equal(filtersFromParams({ countryId: C }).countryId, C);
    assert.equal(filtersFromParams({ countryId: 'x' }).countryId, '');
    assert.equal(childHref('countries', row({ id: C })), `/geography/states?countryId=${C}`);
  });

  it('builds country and state bodies: ISO code, and the country of a new state', () => {
    const country = { ...formValues(null), nameEn: 'India', code: 'in' };
    assert.deepEqual(validateGeoForm('countries', country, true), {});
    assert.deepEqual(geoBody('countries', country, true), { name: { en: 'India' }, code: 'IN' });
    assert.ok(validateGeoForm('countries', { ...country, code: 'IND' }, true).code);
    const state = { ...formValues(null, {}, C), nameEn: 'Gujarat', code: 'GJ' };
    assert.equal(geoBody('states', state, true).countryId, C);
    assert.equal(geoBody('states', state, false).countryId, undefined);
    assert.ok(validateGeoForm('states', { ...state, countryId: '' }, true).parent);
  });

  it('reads filters from a link, ignoring bad ids and gaps in the chain', () => {
    assert.deepEqual(filtersFromParams({ stateId: S, districtId: D }).places, { STATE: S, DISTRICT: D });
    assert.deepEqual(filtersFromParams({ districtId: D }).places, {});
    assert.deepEqual(filtersFromParams({ stateId: 'x' }).places, {});
    assert.equal(filtersFromParams({ status: 'deleted' }).status, 'all');
  });

  it('links a district to its talukas with the whole chain', () => {
    assert.equal(childHref('districts', row()), `/geography/talukas?stateId=${S}&districtId=${D}`);
    assert.equal(childHref('villages', row()), null);
  });
});

describe('geography: form', () => {
  it('requires a name in one language, valid codes, PIN codes, URL names and the parent', () => {
    const empty = formValues(null);
    assert.deepEqual(Object.keys(validateGeoForm('districts', empty, true)).sort(), ['name', 'parent']);
    assert.ok(validateGeoForm('states', { ...empty, nameEn: 'X' }, true).code);
    assert.ok(validateGeoForm('talukas', { ...empty, nameGu: 'કડી', code: 'bad code' }, false).code);
    assert.ok(validateGeoForm('villages', { ...empty, nameEn: 'X', pincode: '0123' }, false).pincode);
    assert.ok(validateGeoForm('panchayats', { ...empty, nameEn: 'X', slug: 'Daran GP' }, false).slug);
    assert.deepEqual(
      validateGeoForm(
        'talukas',
        { ...empty, nameEn: 'Kadi', code: 'kadi', parent: { STATE: S, DISTRICT: D } },
        true,
      ),
      {},
    );
  });

  it('builds create bodies with the parent, and edit bodies that clear emptied fields', () => {
    const values = { ...formValues(null), nameEn: ' Kadi ', code: 'kadi', parent: { STATE: S, DISTRICT: D } };
    assert.deepEqual(geoBody('talukas', values, true), { name: { en: 'Kadi' }, code: 'KADI', districtId: D });
    const edit = { ...formValues(row()), code: '', descriptionEn: '' };
    assert.deepEqual(geoBody('districts', edit, false), {
      name: { en: 'Mehsana', gu: 'મહેસાણા' },
      code: null,
      description: null,
    });
    const gp = { ...formValues(null), nameEn: 'Daran', slug: 'daran', lgdCode: '123', parent: { TALUKA: T } };
    assert.deepEqual(geoBody('panchayats', gp, true), {
      name: { en: 'Daran' },
      slug: 'daran',
      isGroupPanchayat: false,
      lgdCode: 123,
      talukaId: T,
    });
    // A village belongs to its taluka; the Gram Panchayat is optional.
    const village = { ...formValues(null), nameGu: 'દરણ', pincode: '382715', parent: { TALUKA: T } };
    assert.deepEqual(geoBody('villages', village, true), {
      name: { gu: 'દરણ' },
      pincode: '382715',
      talukaId: T,
    });
    assert.deepEqual(geoBody('villages', { ...village, gramPanchayatId: P }, true), {
      name: { gu: 'દરણ' },
      pincode: '382715',
      talukaId: T,
      gramPanchayatId: P,
    });
    // Adding from a Panchayat's village list starts with that Panchayat chosen.
    assert.equal(formValues(null, { TALUKA: T, PANCHAYAT: P }).gramPanchayatId, P);
    // Editing: linking a village that has none sends only the Panchayat, never the taluka.
    const linking = { ...formValues(row()), gramPanchayatId: P };
    assert.equal(geoBody('villages', linking, false).gramPanchayatId, P);
    assert.equal(geoBody('villages', linking, false).talukaId, undefined);
    assert.equal(geoBody('villages', formValues(row()), false).gramPanchayatId, undefined);
  });

  it('explains refusals', () => {
    assert.match(describeGeoError('CONFLICT', 'district').errors.form ?? '', /already exists/);
    assert.ok(describeGeoError('OUT_OF_SCOPE', 'district').errors.parent);
    assert.equal(describeGeoError('SESSION_INVALID', 'district').signIn, true);
  });
});
