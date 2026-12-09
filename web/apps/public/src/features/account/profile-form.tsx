'use client';

import {
  type GeoArea,
  type GeoCountry,
  type GeoState,
  type HomeVillage,
  type PanchayatPlaces,
  type Profile,
} from '@gp/types';
import { Badge, Button, Input, Select, buttonClasses, useUnsavedChanges } from '@gp/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { callSession } from '@gp/api-client';
import {
  buildProfilePatch,
  describeProfileError,
  homeAddress,
  initialProfileValues,
  isProfileDirty,
  latestLoads,
  levelsBelow,
  localitiesFor,
  placeListHint,
  type PlaceLevel,
  type ProfileErrors,
  type ProfileFormValues,
  validateProfileForm,
  wardsFor,
} from './profile-logic';

async function loadPlaces<T>(level: string, parent: string): Promise<T | null> {
  try {
    const response = await fetch(`/places?level=${level}&parent=${encodeURIComponent(parent)}`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    return ((await response.json()) as { data: T }).data;
  } catch {
    return null;
  }
}

/**
 * The citizen's profile: name (required), optional email and gender, and the address: the home
 * place chosen from Country → State → District → Taluka → Village (the village's Gram Panchayat
 * becomes the home Panchayat; ward and locality when it has them), then house / street and PIN
 * code. Saved through the session endpoint PATCH /session/profile; the API validates everything
 * again.
 *
 * `complete` (after registration): saves and goes on to `returnTo`.
 * `edit` (/profile): also shows the mobile number (read-only) and the postal address, stays on the
 * page after saving, and warns before unsaved changes are lost.
 */
export function ProfileForm({
  profile,
  countries,
  states,
  returnTo,
  mode = 'complete',
}: {
  profile: Profile;
  /** Active countries; with only one it is chosen from the start. */
  countries: GeoCountry[];
  /** The states of that only country (empty otherwise). */
  states: GeoState[];
  returnTo: string;
  mode?: 'complete' | 'edit';
}) {
  const router = useRouter();
  const editing = mode === 'edit';
  /** The profile as last saved: the baseline for "unsaved changes" and for clearing fields. */
  const [saved, setSaved] = useState<Profile>(profile);
  const [values, setValues] = useState<ProfileFormValues>(() => initialProfileValues(profile));
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [choosingHome, setChoosingHome] = useState(!profile.home.gramPanchayat);
  const dirty = isProfileDirty(values, saved);
  useUnsavedChanges(editing && dirty && !busy);
  const [countryId, setCountryId] = useState((countries.length === 1 && countries[0]?.id) || '');
  const [stateId, setStateId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [talukaId, setTalukaId] = useState('');
  const [stateList, setStateList] = useState<GeoState[]>(countries.length === 1 ? states : []);
  const [districts, setDistricts] = useState<GeoArea[]>([]);
  const [talukas, setTalukas] = useState<GeoArea[]>([]);
  const [villages, setVillages] = useState<HomeVillage[]>([]);
  const [places, setPlaces] = useState<PanchayatPlaces | null>(null);
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [loads] = useState(() => latestLoads<PlaceLevel>());
  const [loading, setLoading] = useState<Partial<Record<PlaceLevel, boolean>>>({});
  const setLoadingOf = (level: PlaceLevel, value: boolean) =>
    setLoading((prev) => (prev[level] === value ? prev : { ...prev, [level]: value }));

  const set = (patch: Partial<ProfileFormValues>) => {
    setNotice(null);
    setValues((prev) => ({ ...prev, ...patch }));
  };

  function discard() {
    setValues(initialProfileValues(saved));
    setErrors({});
    setNotice(null);
    setChoosingHome(!saved.home.gramPanchayat);
  }
  const clearHome = { gramPanchayatId: '', villageId: '', wardId: '', localityId: '' };

  /** Loads one list for the chosen parent; only the newest load of each list is applied. */
  async function pick<T>(level: PlaceLevel, parent: string, apply: (data: T) => void) {
    setPlacesError(null);
    if (!parent) {
      stop(level);
      return;
    }
    const ticket = loads.start(level);
    setLoadingOf(level, true);
    const data = await loadPlaces<T>(level, parent);
    if (!loads.isNewest(level, ticket)) return;
    setLoadingOf(level, false);
    if (data === null) setPlacesError('The list of places could not be loaded. Please try again.');
    else apply(data);
  }

  /** Drops pending loads of these lists (their parent changed or was cleared). */
  function stop(...levels: PlaceLevel[]) {
    for (const level of levels) {
      loads.drop(level);
      setLoadingOf(level, false);
    }
  }

  function onCountry(id: string) {
    setCountryId(id);
    setStateId('');
    setStateList([]);
    onState('', false);
    void pick<GeoState[]>('states', id, setStateList);
  }

  function onState(id: string, load = true) {
    stop(...levelsBelow('states'));
    setStateId(id);
    setDistrictId('');
    setTalukaId('');
    setDistricts([]);
    setTalukas([]);
    setVillages([]);
    setPlaces(null);
    set(clearHome);
    if (load) void pick<GeoArea[]>('districts', id, setDistricts);
  }

  function onDistrict(id: string) {
    stop(...levelsBelow('districts'));
    setDistrictId(id);
    setTalukaId('');
    setTalukas([]);
    setVillages([]);
    setPlaces(null);
    set(clearHome);
    void pick<GeoArea[]>('talukas', id, setTalukas);
  }

  function onTaluka(id: string) {
    stop(...levelsBelow('talukas'));
    setTalukaId(id);
    setVillages([]);
    setPlaces(null);
    set(clearHome);
    void pick<HomeVillage[]>('villages', id, setVillages);
  }

  /** The village decides the home Gram Panchayat; its wards and localities are offered next. */
  function onVillage(id: string) {
    const village = villages.find((v) => v.id === id);
    stop('places');
    setPlaces(null);
    set({ ...clearHome, villageId: id, gramPanchayatId: village?.gramPanchayatId ?? '' });
    if (village) void pick<PanchayatPlaces>('places', village.gramPanchayatId, setPlaces);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    const found = validateProfileForm(values, saved);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    const result = await callSession<Profile>('/session/profile', {
      method: 'PATCH',
      body: buildProfilePatch(values, saved),
    });
    if (result.ok) {
      if (!editing) {
        router.replace(returnTo);
        router.refresh();
        return;
      }
      setSaved(result.data);
      setValues(initialProfileValues(result.data));
      setChoosingHome(!result.data.home.gramPanchayat);
      setBusy(false);
      setNotice('Your profile has been saved.');
      router.refresh();
      return;
    }
    setBusy(false);
    const problem = describeProfileError(result.error);
    setErrors(problem.errors);
    if (problem.signIn) {
      const back = editing
        ? '/profile'
        : `/account/complete-profile?returnTo=${encodeURIComponent(returnTo)}`;
      router.replace(`/sign-in?returnTo=${encodeURIComponent(back)}`);
    }
  }

  const wards = places ? wardsFor(places, values.villageId) : [];
  const localities = places ? localitiesFor(places, values.villageId, values.wardId) : [];

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex max-w-xl flex-col gap-5">
      <div role="alert" aria-live="assertive" className="empty:hidden">
        {errors.form ? (
          <p className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800">
            {errors.form}
          </p>
        ) : null}
      </div>
      <div role="status" aria-live="polite" className="empty:hidden">
        {notice ? (
          <p className="rounded-field border border-success-600 bg-success-50 px-3 py-2 text-sm text-success-800">
            {notice}
          </p>
        ) : null}
      </div>

      <Input
        label="Full name"
        name="fullName"
        autoComplete="name"
        required
        maxLength={150}
        value={values.fullName}
        onChange={(e) => set({ fullName: e.target.value })}
        hint="As you would like the Panchayat to address you. Gujarati or English."
        error={errors.fullName}
      />
      {editing ? (
        <Input
          label="Mobile number"
          name="phone"
          type="tel"
          value={saved.phone}
          readOnly
          aria-readonly="true"
          className="bg-surface-muted"
          hint="You sign in with this number, so it cannot be changed here."
        />
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Input
          label="Email (optional)"
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          value={values.email}
          onChange={(e) => set({ email: e.target.value })}
          error={errors.email}
          hint={
            editing
              ? 'Not verified: the Panchayat does not use it for anything that needs a confirmed address yet.'
              : undefined
          }
        />
        {editing && saved.email && values.email.trim().toLowerCase() === saved.email ? (
          <Badge tone="warning" className="self-start">
            Not verified
          </Badge>
        ) : null}
      </div>
      <Select
        label="Gender (optional)"
        name="gender"
        value={values.gender}
        onChange={(e) => set({ gender: e.target.value as ProfileFormValues['gender'] })}
        error={errors.gender}
      >
        <option value="">Not stated</option>
        <option value="FEMALE">Female</option>
        <option value="MALE">Male</option>
        <option value="OTHER">Other</option>
        <option value="UNDISCLOSED">Prefer not to say</option>
      </Select>

      <fieldset className="flex flex-col gap-4 rounded-card border border-border p-4">
        <legend className="px-1 text-sm font-medium text-fg">Address (optional)</legend>
        {!choosingHome && saved.home.gramPanchayat ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-fg">{homeAddress(saved.home)}</p>
            <Button variant="outline" size="sm" onClick={() => setChoosingHome(true)}>
              Change
            </Button>
          </div>
        ) : (
          <>
            <p className="text-sm text-fg-muted">
              Choose where you live, so you receive your Panchayat&apos;s notices and can raise complaints
              there.
            </p>
            <Select label="Country" value={countryId} onChange={(e) => onCountry(e.target.value)}>
              <option value="">Choose a country</option>
              {countries.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select
              label="State"
              value={stateId}
              disabled={stateList.length === 0}
              onChange={(e) => onState(e.target.value)}
              hint={placeListHint('states', {
                parentChosen: Boolean(countryId),
                loading: Boolean(loading.states),
                count: stateList.length,
              })}
            >
              <option value="">Choose a state</option>
              {stateList.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
            </Select>
            <Select
              label="District"
              value={districtId}
              disabled={districts.length === 0}
              onChange={(e) => onDistrict(e.target.value)}
              hint={placeListHint('districts', {
                parentChosen: Boolean(stateId),
                loading: Boolean(loading.districts),
                count: districts.length,
              })}
            >
              <option value="">Choose a district</option>
              {districts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
            <Select
              label="Taluka"
              value={talukaId}
              disabled={talukas.length === 0}
              onChange={(e) => onTaluka(e.target.value)}
              hint={placeListHint('talukas', {
                parentChosen: Boolean(districtId),
                loading: Boolean(loading.talukas),
                count: talukas.length,
              })}
            >
              <option value="">Choose a taluka</option>
              {talukas.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
            <Select
              label="Village"
              value={values.villageId}
              disabled={villages.length === 0}
              onChange={(e) => onVillage(e.target.value)}
              error={errors.home}
              hint={placeListHint('villages', {
                parentChosen: Boolean(talukaId),
                loading: Boolean(loading.villages),
                count: villages.length,
              })}
            >
              <option value="">Choose a village</option>
              {villages.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
            {places && wards.length > 0 ? (
              <Select
                label="Ward (optional)"
                value={values.wardId}
                onChange={(e) => set({ wardId: e.target.value, localityId: '' })}
              >
                <option value="">Not stated</option>
                {wards.map((w) => (
                  <option key={w.id} value={w.id}>
                    {`Ward ${w.number}${w.name ? `: ${w.name}` : ''}`}
                  </option>
                ))}
              </Select>
            ) : null}
            {places && localities.length > 0 ? (
              <Select
                label="Locality / falia (optional)"
                value={values.localityId}
                onChange={(e) => set({ localityId: e.target.value })}
              >
                <option value="">Not stated</option>
                {localities.map((l) => (
                  <option key={l.id} value={l.id}>
                    {`${l.name} (${l.type.name})`}
                  </option>
                ))}
              </Select>
            ) : null}
            {placesError ? (
              <p role="alert" className="text-sm font-medium text-danger-700">
                {placesError}
              </p>
            ) : null}
          </>
        )}
        {editing ? (
          <>
            <Input
              label="House, street and area"
              name="addressLine"
              autoComplete="street-address"
              maxLength={300}
              value={values.addressLine}
              onChange={(e) => set({ addressLine: e.target.value })}
              error={errors.addressLine}
              hint="Your village, taluka, district, state and country come from the choices above."
            />
            <Input
              label="PIN code"
              name="pinCode"
              autoComplete="postal-code"
              inputMode="numeric"
              pattern="[1-9][0-9]{5}"
              maxLength={6}
              className="max-w-40"
              value={values.pinCode}
              onChange={(e) => set({ pinCode: e.target.value.replace(/\D/g, '') })}
              error={errors.pinCode}
            />
          </>
        ) : null}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        {editing ? (
          <>
            <Button type="submit" loading={busy} size="lg" disabled={!dirty}>
              Save changes
            </Button>
            <Button type="button" variant="ghost" size="lg" disabled={!dirty || busy} onClick={discard}>
              Discard changes
            </Button>
            {dirty && !busy ? <span className="text-sm text-fg-muted">You have unsaved changes.</span> : null}
          </>
        ) : (
          <>
            <Button type="submit" loading={busy} size="lg">
              Save and continue
            </Button>
            <Link href={returnTo} className={buttonClasses({ variant: 'ghost', size: 'lg' })}>
              Skip for now
            </Link>
          </>
        )}
      </div>
    </form>
  );
}
