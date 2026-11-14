import { useMemo, useRef, useState } from "react";

type Point = { id: string; lat: number; lon: number };
type Bounds = { north: number; south: number; east: number; west: number };

type Props = {
  points: Point[];
  onSelect: (id: string) => void;
  onBounds?: (bounds: Bounds | null) => void;
};

type Cluster = { lat: number; lon: number; ids: string[] };

/** Lightweight map with clustering and viewport filter (Assumption Q38). */
export function MapPanel({ points, onSelect, onBounds }: Props) {
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const minLat = lats.length ? Math.min(...lats) : 0;
  const maxLat = lats.length ? Math.max(...lats) : 0;
  const minLon = lons.length ? Math.min(...lons) : 0;
  const maxLon = lons.length ? Math.max(...lons) : 0;
  const dLat = maxLat - minLat || 1;
  const dLon = maxLon - minLon || 1;

  const clusters = useMemo(() => {
    if (!points.length) return [] as Cluster[];
    const cell = 0.02 * Math.max(dLat, dLon);
    const buckets = new Map<string, Cluster>();
    for (const p of points) {
      const key = `${Math.round(p.lat / cell)}_${Math.round(p.lon / cell)}`;
      const b = buckets.get(key) || { lat: 0, lon: 0, ids: [] };
      b.lat += p.lat;
      b.lon += p.lon;
      b.ids.push(p.id);
      buckets.set(key, b);
    }
    return [...buckets.values()].map((b) => ({
      lat: b.lat / b.ids.length,
      lon: b.lon / b.ids.length,
      ids: b.ids,
    }));
  }, [points, dLat, dLon]);

  if (!points.length) {
    return <p className="empty">No geotagged items in this query. Zoom/filter or add GPS.</p>;
  }
  if (points.length >= 5000) {
    return (
      <p className="empty">
        More than 5,000 map points. Zoom or filter to narrow results (Assumption Q38).
      </p>
    );
  }

  function toLatLon(x: number, y: number): { lat: number; lon: number } {
    return {
      lon: minLon + (x / 100) * dLon,
      lat: maxLat - (y / 100) * dLat,
    };
  }

  return (
    <div
      className="panel"
      style={{ position: "relative", height: 280, marginBottom: "1rem" }}
      aria-label="Map"
    >
      <svg
        ref={svgRef}
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        onPointerDown={(e) => {
          const rect = svgRef.current?.getBoundingClientRect();
          if (!rect) return;
          const x = ((e.clientX - rect.left) / rect.width) * 100;
          const y = ((e.clientY - rect.top) / rect.height) * 100;
          setDrag({ x0: x, y0: y, x1: x, y1: y });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          const rect = svgRef.current?.getBoundingClientRect();
          if (!rect) return;
          const x = ((e.clientX - rect.left) / rect.width) * 100;
          const y = ((e.clientY - rect.top) / rect.height) * 100;
          setDrag({ ...drag, x1: x, y1: y });
        }}
        onPointerUp={() => {
          if (!drag || !onBounds) {
            setDrag(null);
            return;
          }
          const x0 = Math.min(drag.x0, drag.x1);
          const x1 = Math.max(drag.x0, drag.x1);
          const y0 = Math.min(drag.y0, drag.y1);
          const y1 = Math.max(drag.y0, drag.y1);
          if (x1 - x0 < 2 && y1 - y0 < 2) {
            onBounds(null);
            setDrag(null);
            return;
          }
          const a = toLatLon(x0, y0);
          const b = toLatLon(x1, y1);
          onBounds({
            north: Math.max(a.lat, b.lat),
            south: Math.min(a.lat, b.lat),
            west: Math.min(a.lon, b.lon),
            east: Math.max(a.lon, b.lon),
          });
          setDrag(null);
        }}
      >
        <rect x="0" y="0" width="100" height="100" fill="#0e1015" />
        {clusters.map((c) => {
          const x = ((c.lon - minLon) / dLon) * 100;
          const y = (1 - (c.lat - minLat) / dLat) * 100;
          const r = Math.min(4, 1.2 + Math.log2(c.ids.length + 1));
          return (
            <circle
              key={c.ids.join("-")}
              cx={x}
              cy={y}
              r={r}
              fill="var(--accent)"
              style={{ cursor: "pointer" }}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(c.ids[0]!);
              }}
            >
              <title>
                {c.ids.length} item{c.ids.length === 1 ? "" : "s"}
              </title>
            </circle>
          );
        })}
        {drag ? (
          <rect
            x={Math.min(drag.x0, drag.x1)}
            y={Math.min(drag.y0, drag.y1)}
            width={Math.abs(drag.x1 - drag.x0)}
            height={Math.abs(drag.y1 - drag.y0)}
            fill="rgba(61,139,253,0.2)"
            stroke="var(--accent)"
            strokeWidth={0.3}
          />
        ) : null}
      </svg>
      <div style={{ position: "absolute", bottom: 8, left: 12, color: "var(--muted)", fontSize: 12 }}>
        {points.length} points · {clusters.length} clusters · drag to filter viewport
      </div>
    </div>
  );
}
