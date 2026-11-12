type Point = { id: string; lat: number; lon: number };

type Props = {
  points: Point[];
  onSelect: (id: string) => void;
};

/** Lightweight map stand-in: scatter plot in lat/lon space (no external map tiles). */
export function MapPanel({ points, onSelect }: Props) {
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
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const dLat = maxLat - minLat || 1;
  const dLon = maxLon - minLon || 1;

  return (
    <div
      className="panel"
      style={{ position: "relative", height: 280, marginBottom: "1rem" }}
      aria-label="Map"
    >
      <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <rect x="0" y="0" width="100" height="100" fill="#0e1015" />
        {points.map((p) => {
          const x = ((p.lon - minLon) / dLon) * 100;
          const y = (1 - (p.lat - minLat) / dLat) * 100;
          return (
            <circle
              key={p.id}
              cx={x}
              cy={y}
              r={1.2}
              fill="var(--accent)"
              style={{ cursor: "pointer" }}
              onClick={() => onSelect(p.id)}
            >
              <title>{p.id}</title>
            </circle>
          );
        })}
      </svg>
      <div style={{ position: "absolute", bottom: 8, left: 12, color: "var(--muted)", fontSize: 12 }}>
        {points.length} points
      </div>
    </div>
  );
}
