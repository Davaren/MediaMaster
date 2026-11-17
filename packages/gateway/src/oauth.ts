import crypto from "node:crypto";
import {
  newId,
  type AuthProviderId,
  type OauthProviderPublic,
} from "@mediamaster/shared";
import type { DeploymentDb } from "./db/deployment.js";
import { readSecret, storeSecret, deleteSecret } from "./secrets.js";

const LABELS: Record<AuthProviderId, string> = {
  google: "Continue with Google",
  facebook: "Continue with Facebook",
  azure: "Continue with Microsoft / Azure",
};

export function listProviders(db: DeploymentDb): OauthProviderPublic[] {
  const rows = db
    .prepare(`SELECT id, enabled, client_id, secret_ptr FROM oauth_provider`)
    .all() as Array<{
    id: AuthProviderId;
    enabled: number;
    client_id: string | null;
    secret_ptr: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    label: LABELS[r.id],
    enabled: !!r.enabled && !!r.client_id && !!r.secret_ptr,
    configured: !!r.client_id && !!r.secret_ptr,
  }));
}

export function updateProvider(
  db: DeploymentDb,
  dataDir: string,
  id: AuthProviderId,
  patch: {
    enabled?: boolean;
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
    azureTenant?: string;
    allowedAudience?: string;
  },
): void {
  const row = db
    .prepare(`SELECT secret_ptr FROM oauth_provider WHERE id = ?`)
    .get(id) as { secret_ptr: string | null } | undefined;
  if (!row) throw Object.assign(new Error("Unknown provider"), { code: "not_found" });

  let secretPtr = row.secret_ptr;
  if (patch.clientSecret) {
    if (secretPtr) deleteSecret(db, secretPtr);
    secretPtr = storeSecret(db, dataDir, patch.clientSecret);
  }

  db.prepare(
    `UPDATE oauth_provider SET
      enabled = COALESCE(?, enabled),
      client_id = COALESCE(?, client_id),
      secret_ptr = COALESCE(?, secret_ptr),
      redirect_uri = COALESCE(?, redirect_uri),
      azure_tenant = COALESCE(?, azure_tenant),
      allowed_audience = COALESCE(?, allowed_audience)
     WHERE id = ?`,
  ).run(
    patch.enabled === undefined ? null : patch.enabled ? 1 : 0,
    patch.clientId ?? null,
    secretPtr,
    patch.redirectUri ?? null,
    patch.azureTenant ?? null,
    patch.allowedAudience ?? null,
    id,
  );
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Origin the browser should land on after Google returns to the gateway callback. */
export function safeReturnOrigin(raw: string | undefined, publicBase: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  let base: URL;
  try {
    base = new URL(publicBase);
  } catch {
    return loopback ? url.origin : null;
  }
  if (!loopback && url.origin !== base.origin) return null;
  return url.origin;
}

export function peekReturnOrigin(db: DeploymentDb, state: string): string | null {
  const row = db
    .prepare(`SELECT return_origin FROM oauth_transaction WHERE state = ?`)
    .get(state) as { return_origin: string | null } | undefined;
  return row?.return_origin || null;
}

export function issueAuthBridge(db: DeploymentDb, sessionId: string): string {
  const ticket = newId();
  db.prepare(`INSERT INTO auth_bridge(ticket, session_id, expiry) VALUES (?, ?, ?)`).run(
    ticket,
    sessionId,
    Date.now() + 2 * 60 * 1000,
  );
  return ticket;
}

export function consumeAuthBridge(db: DeploymentDb, ticket: string): string | null {
  const row = db
    .prepare(`SELECT session_id, expiry FROM auth_bridge WHERE ticket = ?`)
    .get(ticket) as { session_id: string; expiry: number } | undefined;
  if (!row) return null;
  db.prepare(`DELETE FROM auth_bridge WHERE ticket = ?`).run(ticket);
  if (row.expiry < Date.now()) return null;
  return row.session_id;
}

export function startAuth(
  db: DeploymentDb,
  dataDir: string,
  provider: AuthProviderId,
  clientKind: string,
  publicBase: string,
  returnOrigin?: string | null,
): { authorizeUrl: string } {
  const row = db
    .prepare(
      `SELECT id, enabled, client_id, secret_ptr, redirect_uri, azure_tenant FROM oauth_provider WHERE id = ?`,
    )
    .get(provider) as
    | {
        id: string;
        enabled: number;
        client_id: string | null;
        secret_ptr: string | null;
        redirect_uri: string | null;
        azure_tenant: string | null;
      }
    | undefined;
  if (!row?.enabled || !row.client_id || !row.secret_ptr) {
    throw Object.assign(new Error("Provider not enabled"), { code: "invalid" });
  }
  // ensure secret exists
  if (!readSecret(db, dataDir, row.secret_ptr)) {
    throw Object.assign(new Error("Provider secret missing"), { code: "invalid" });
  }

  const { verifier, challenge } = pkce();
  const state = newId();
  db.prepare(
    `INSERT INTO oauth_transaction(state, verifier, provider, expiry, client_kind, return_origin) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(state, verifier, provider, Date.now() + 10 * 60 * 1000, clientKind, returnOrigin || null);

  const redirectUri = row.redirect_uri || `${publicBase}/api/auth/callback`;
  const url = new URL(authorizeEndpoint(provider, row.azure_tenant));
  url.searchParams.set("client_id", row.client_id);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (provider === "google" || provider === "azure") {
    url.searchParams.set("scope", "openid email profile");
  } else {
    url.searchParams.set("scope", "email public_profile");
  }
  return { authorizeUrl: url.toString() };
}

function authorizeEndpoint(provider: AuthProviderId, tenant: string | null): string {
  if (provider === "google") return "https://accounts.google.com/o/oauth2/v2/auth";
  if (provider === "facebook") return "https://www.facebook.com/v19.0/dialog/oauth";
  const t = tenant || "common";
  return `https://login.microsoftonline.com/${t}/oauth2/v2.0/authorize`;
}

export type CompletedIdentity = {
  provider: AuthProviderId;
  subject: string;
  email: string | null;
  displayName: string | null;
};

export async function completeAuth(
  db: DeploymentDb,
  dataDir: string,
  code: string,
  state: string,
  publicBase: string,
): Promise<CompletedIdentity> {
  const tx = db
    .prepare(`SELECT verifier, provider, expiry FROM oauth_transaction WHERE state = ?`)
    .get(state) as { verifier: string; provider: AuthProviderId; expiry: number } | undefined;
  db.prepare(`DELETE FROM oauth_transaction WHERE state = ?`).run(state);
  if (!tx || tx.expiry < Date.now()) {
    throw Object.assign(new Error("Invalid or expired OAuth state"), { code: "invalid" });
  }

  const row = db
    .prepare(
      `SELECT client_id, secret_ptr, redirect_uri, azure_tenant FROM oauth_provider WHERE id = ?`,
    )
    .get(tx.provider) as {
    client_id: string;
    secret_ptr: string;
    redirect_uri: string | null;
    azure_tenant: string | null;
  };

  const secret = readSecret(db, dataDir, row.secret_ptr);
  if (!secret) throw Object.assign(new Error("Secret missing"), { code: "invalid" });

  const redirectUri = row.redirect_uri || `${publicBase}/api/auth/callback`;
  const tokenUrl = tokenEndpoint(tx.provider, row.azure_tenant);
  const body = new URLSearchParams({
    client_id: row.client_id,
    client_secret: secret,
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
    code_verifier: tx.verifier,
  });
  const tokenRes = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!tokenRes.ok) {
    throw Object.assign(new Error("Token exchange failed"), { code: "invalid" });
  }
  const tokens = (await tokenRes.json()) as {
    access_token: string;
    id_token?: string;
  };

  if (tx.provider === "facebook") {
    const me = await fetch(
      `https://graph.facebook.com/me?fields=id,name,email&access_token=${encodeURIComponent(tokens.access_token)}`,
    );
    if (!me.ok) throw Object.assign(new Error("Facebook profile failed"), { code: "invalid" });
    const profile = (await me.json()) as { id: string; name?: string; email?: string };
    return {
      provider: "facebook",
      subject: profile.id,
      email: profile.email ?? null,
      displayName: profile.name ?? null,
    };
  }

  // Google / Azure: prefer id_token claims
  if (tokens.id_token) {
    const payload = JSON.parse(
      Buffer.from(tokens.id_token.split(".")[1], "base64url").toString("utf8"),
    ) as { sub: string; email?: string; name?: string };
    return {
      provider: tx.provider,
      subject: payload.sub,
      email: payload.email ?? null,
      displayName: payload.name ?? null,
    };
  }

  throw Object.assign(new Error("No identity claims"), { code: "invalid" });
}

function tokenEndpoint(provider: AuthProviderId, tenant: string | null): string {
  if (provider === "google") return "https://oauth2.googleapis.com/token";
  if (provider === "facebook") return "https://graph.facebook.com/v19.0/oauth/access_token";
  const t = tenant || "common";
  return `https://login.microsoftonline.com/${t}/oauth2/v2.0/token`;
}

function forbidAllowList(): never {
  throw Object.assign(new Error("Email not on allow-list"), { code: "forbidden" });
}

/** Exact email or domain (`@example.com`). Empty list matches nothing. */
export function isAllowed(db: DeploymentDb, email: string): boolean {
  const entries = db.prepare(`SELECT value FROM allow_entry`).all() as { value: string }[];
  if (!entries.length) return false;
  const lower = email.toLowerCase();
  const domain = lower.split("@")[1];
  return entries.some((e) => {
    const v = e.value.toLowerCase();
    if (v.startsWith("@")) return domain === v.slice(1);
    return lower === v;
  });
}

function allowListEntryCount(db: DeploymentDb): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM allow_entry`).get() as { c: number }).c;
}

/**
 * Access rules:
 * - Non-empty allow-list: every sign-in (new or returning) must match.
 * - Empty allow-list + no accounts yet: first sign-in is ungated bootstrap admin.
 * - Empty allow-list + accounts exist: returning users OK; new accounts blocked.
 */
function assertAuthorizedForSignIn(
  db: DeploymentDb,
  identity: CompletedIdentity,
  opts: { isNewAccount: boolean; accountCount: number },
): void {
  const hasAllowList = allowListEntryCount(db) > 0;
  if (!hasAllowList) {
    if (opts.isNewAccount && opts.accountCount > 0) forbidAllowList();
    return;
  }
  if (!identity.email || !isAllowed(db, identity.email)) forbidAllowList();
}

export function upsertAccountFromIdentity(
  db: DeploymentDb,
  identity: CompletedIdentity,
): { accountId: string; profileId: string } {
  const existing = db
    .prepare(
      `SELECT account_id FROM linked_identity WHERE provider = ? AND subject = ?`,
    )
    .get(identity.provider, identity.subject) as { account_id: string } | undefined;

  const accountCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM account`).get() as { c: number }
  ).c;

  if (existing) {
    assertAuthorizedForSignIn(db, identity, { isNewAccount: false, accountCount });
    db.prepare(
      `UPDATE linked_identity SET email = ?, display_name = ? WHERE provider = ? AND subject = ?`,
    ).run(identity.email, identity.displayName, identity.provider, identity.subject);
    const profile = db
      .prepare(`SELECT id FROM profile WHERE account_id = ? ORDER BY created_at LIMIT 1`)
      .get(existing.account_id) as { id: string };
    return { accountId: existing.account_id, profileId: profile.id };
  }

  assertAuthorizedForSignIn(db, identity, { isNewAccount: true, accountCount });

  const accountId = newId();
  const now = Date.now();
  db.prepare(`INSERT INTO account(id, is_admin, created_at) VALUES (?, ?, ?)`).run(
    accountId,
    accountCount === 0 ? 1 : 0,
    now,
  );
  db.prepare(
    `INSERT INTO linked_identity(id, account_id, provider, subject, email, display_name)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(newId(), accountId, identity.provider, identity.subject, identity.email, identity.displayName);

  const profileId = newId();
  db.prepare(
    `INSERT INTO profile(id, account_id, name, role, restriction, restriction_lock, created_at)
     VALUES (?, ?, ?, 'editor', 'block_nsfw', 0, ?)`,
  ).run(profileId, accountId, identity.displayName || identity.email || "Profile", now);
  db.prepare(`INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)`).run(
    profileId,
    JSON.stringify({
      theme: "system",
      hideLiveCompanions: true,
      scanOnLoad: false,
      watchEnabled: true,
      viewMode: "grid",
    }),
  );
  return { accountId, profileId };
}
