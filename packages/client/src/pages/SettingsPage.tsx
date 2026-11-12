import { useEffect, useState } from "react";
import type { ProfileSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

export function SettingsPage() {
  const { session, messages, refreshSession } = useApp();
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [newName, setNewName] = useState("");
  const [providerForm, setProviderForm] = useState({
    id: "google",
    clientId: "",
    clientSecret: "",
    redirectUri: "http://127.0.0.1:8787/api/auth/callback",
    enabled: true,
  });
  const [msg, setMsg] = useState<string | null>(null);

  async function reload() {
    const p = await clientApi.profiles();
    setProfiles(p.profiles);
    try {
      setSettings(await clientApi.deploymentSettings());
    } catch {
      setSettings(null);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  return (
    <div>
      <h1 style={{ fontSize: "1.25rem" }}>{messages.accountAccess}</h1>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>{messages.profiles}</h2>
        <ul>
          {profiles.map((p) => (
            <li key={p.id} style={{ marginBottom: "0.5rem" }}>
              <strong>{p.name}</strong> · {p.role} · {p.restriction}
              {session?.profile.id === p.id ? " (active)" : ""}
              <div style={{ display: "flex", gap: "0.35rem", marginTop: "0.25rem" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void clientApi.switchProfile(p.id).then(refreshSession)}
                >
                  {messages.switchProfile}
                </button>
                <select
                  aria-label={`Restriction for ${p.name}`}
                  value={p.restriction}
                  onChange={(e) =>
                    void clientApi
                      .patchProfile(p.id, { restriction: e.target.value })
                      .then(reload)
                      .then(refreshSession)
                  }
                >
                  <option value="block_nsfw">{messages.restrictionBlock}</option>
                  <option value="hide_nsfw">{messages.restrictionHide}</option>
                  <option value="allow_nsfw">{messages.restrictionAllow}</option>
                </select>
              </div>
            </li>
          ))}
        </ul>
        {session?.authenticated ? (
          <div className="toolbar">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Profile name"
              aria-label="New profile name"
            />
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                void clientApi.createProfile(newName || "New profile").then(() => {
                  setNewName("");
                  return reload();
                })
              }
            >
              {messages.createProfile}
            </button>
          </div>
        ) : (
          <p style={{ color: "var(--muted)" }}>Sign in to create additional profiles.</p>
        )}
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Deployment</h2>
        {settings ? (
          <>
            <label>
              <input
                type="checkbox"
                checked={!!settings.authRequired}
                onChange={(e) =>
                  void clientApi
                    .saveDeployment({ authRequired: e.target.checked })
                    .then(reload)
                    .then(refreshSession)
                }
              />{" "}
              Auth required
            </label>
            <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
              Bind: {String(settings.bindAddress)} · Shared secret configured:{" "}
              {String(settings.sharedSecretConfigured)}
            </p>
            <h3 style={{ fontSize: "0.95rem" }}>OAuth providers</h3>
            <label>Provider</label>
            <select
              value={providerForm.id}
              onChange={(e) => setProviderForm((f) => ({ ...f, id: e.target.value }))}
            >
              <option value="google">Google</option>
              <option value="facebook">Facebook</option>
              <option value="azure">Microsoft / Azure</option>
            </select>
            <label>Client ID</label>
            <input
              value={providerForm.clientId}
              onChange={(e) => setProviderForm((f) => ({ ...f, clientId: e.target.value }))}
            />
            <label>Client secret (write-only)</label>
            <input
              type="password"
              value={providerForm.clientSecret}
              onChange={(e) => setProviderForm((f) => ({ ...f, clientSecret: e.target.value }))}
            />
            <label>Redirect URI</label>
            <input
              value={providerForm.redirectUri}
              onChange={(e) => setProviderForm((f) => ({ ...f, redirectUri: e.target.value }))}
            />
            <div className="toolbar" style={{ marginTop: "0.75rem" }}>
              <button
                type="button"
                className="btn primary"
                onClick={() =>
                  void clientApi
                    .saveProvider(providerForm)
                    .then(() => setMsg("Provider saved (secret not returned)"))
                    .then(reload)
                }
              >
                Save provider
              </button>
            </div>
            {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}
            <pre style={{ fontSize: "0.75rem", overflow: "auto" }}>
              {JSON.stringify(settings.providers, null, 2)}
            </pre>
          </>
        ) : (
          <p style={{ color: "var(--muted)" }}>Deployment settings require admin access.</p>
        )}
      </section>
    </div>
  );
}
