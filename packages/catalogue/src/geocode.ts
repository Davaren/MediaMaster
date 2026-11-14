import type { CatalogDb } from "./db/catalog.js";

export type GeocodeResult = {
  country: string | null;
  city: string | null;
  name: string | null;
};

/**
 * Reverse geocode via Nominatim (spec §17 Places). Optional custom base URL.
 */
export async function reverseGeocode(
  lat: number,
  lon: number,
  baseUrl = "https://nominatim.openstreetmap.org",
): Promise<GeocodeResult> {
  const url = `${baseUrl.replace(/\/$/, "")}/reverse?format=jsonv2&lat=${lat}&lon=${lon}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "MediaMaster/0.1 (personal library; local use)" },
  });
  if (!res.ok) throw new Error(`geocode_http_${res.status}`);
  const data = (await res.json()) as {
    display_name?: string;
    address?: { country?: string; city?: string; town?: string; village?: string };
  };
  return {
    country: data.address?.country ?? null,
    city: data.address?.city || data.address?.town || data.address?.village || null,
    name: data.display_name ?? null,
  };
}

export function readPlaceCache(
  db: CatalogDb,
  lat: number,
  lon: number,
): GeocodeResult | null {
  const row = db
    .prepare(
      `SELECT country, city, name FROM place_cache
       WHERE abs(lat - ?) < 0.0001 AND abs(lon - ?) < 0.0001 LIMIT 1`,
    )
    .get(lat, lon) as { country: string | null; city: string | null; name: string | null } | undefined;
  return row ? { country: row.country, city: row.city, name: row.name } : null;
}

export function writePlaceCache(
  db: CatalogDb,
  lat: number,
  lon: number,
  result: GeocodeResult,
): void {
  db.prepare(
    `INSERT INTO place_cache(lat, lon, country, city, name, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(lat, lon) DO UPDATE SET
       country = excluded.country,
       city = excluded.city,
       name = excluded.name,
       updated_at = excluded.updated_at`,
  ).run(lat, lon, result.country, result.city, result.name, Date.now());
}

export async function geocodeFileRow(
  db: CatalogDb,
  fileId: string,
  lat: number,
  lon: number,
  baseUrl?: string,
): Promise<GeocodeResult> {
  const cached = readPlaceCache(db, lat, lon);
  if (cached) {
    db.prepare(
      `UPDATE file SET place_country = ?, place_city = ?, place_name = ? WHERE id = ?`,
    ).run(cached.country, cached.city, cached.name, fileId);
    return cached;
  }
  const result = await reverseGeocode(lat, lon, baseUrl);
  writePlaceCache(db, lat, lon, result);
  db.prepare(
    `UPDATE file SET place_country = ?, place_city = ?, place_name = ? WHERE id = ?`,
  ).run(result.country, result.city, result.name, fileId);
  return result;
}
