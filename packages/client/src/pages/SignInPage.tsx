import { useEffect, useState } from "react";
import type { OauthProviderPublic } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

export function SignInPage() {
  const { messages, session } = useApp();
  const [providers, setProviders] = useState<OauthProviderPublic[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const err = params.get("error");
    if (err === "not_allowed") {
      setError("This account is not authorized for this deployment.");
    } else if (err) {
      setError("Sign-in was cancelled or failed.");
    }
    void clientApi.providers().then((r) => setProviders(r.providers));
  }, []);

  return (
    <div className="sign-in-wrap">
      <div className="panel">
        <h1 className="page-title" style={{ marginTop: 0 }}>
          {messages.signIn}
        </h1>
        {session?.authenticated ? (
          <p>
            Signed in as {session.account?.displayName || session.account?.email}.{" "}
            <button
              type="button"
              className="btn"
              onClick={() => void clientApi.signOut().then(() => location.reload())}
            >
              {messages.signOut}
            </button>
          </p>
        ) : (
          <>
            <p className="helper-text">
              {session?.authRequired
                ? "Authentication is required for this deployment."
                : "Auth is optional on this loopback deployment. You can continue with the local profile, or sign in when a provider is configured."}
            </p>
            {error ? <p style={{ color: "var(--danger)" }}>{error}</p> : null}
            {providers.length === 0 ? (
              <p className="helper-text">
                No OAuth providers enabled. Configure them under Settings → Account &amp; access.
              </p>
            ) : (
              providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="btn primary"
                  style={{ display: "block", width: "100%", marginBottom: "0.5rem" }}
                  onClick={() =>
                    void clientApi.startAuth(p.id, window.location.origin).then((r) => {
                      window.location.href = r.authorizeUrl;
                    })
                  }
                >
                  {p.label}
                </button>
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
}
