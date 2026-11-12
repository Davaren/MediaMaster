/** Phase 0 mobile empty gallery frame (WebView shell host target). */
export function MobileStub() {
  return (
    <div className="panel">
      <h1 style={{ marginTop: 0 }}>MediaMaster</h1>
      <p style={{ color: "var(--muted)" }}>
        Mobile gallery frame. Device library indexing lands in Phase 10. Connect to a host gateway to
        browse a remote library.
      </p>
    </div>
  );
}
