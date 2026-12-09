import { type ApiResponse, type GeoCountry, type GeoState } from '@gp/types';
import { type serverApi } from '@/lib/session/server';

export interface AddressOptions {
  countries: GeoCountry[];
  /** The states of the only country, so the form can start at State (empty with several). */
  states: GeoState[];
}

/** Public geography for the profile's address (read server-side; no personal data). */
export async function loadAddressOptions(
  api: Awaited<ReturnType<typeof serverApi>>,
): Promise<AddressOptions> {
  const countries = (
    await api.get<ApiResponse<GeoCountry[]>>('/public/geography/countries', { anonymous: true })
  ).data;
  const only = countries.length === 1 ? countries[0] : undefined;
  const states = only
    ? (
        await api.get<ApiResponse<GeoState[]>>(`/public/geography/countries/${only.id}/states`, {
          anonymous: true,
        })
      ).data
    : [];
  return { countries, states };
}
