import {
  capabilitiesFor,
  newId,
  parseClientKind,
  type ClientKind,
  type ProfileSummary,
  type RestrictionLevel,
  type SessionResponse,
  type ProfileRole,
} from "@mediamaster/shared";
import {
  getLocalDefaultProfileId,
  getSetting,
  type DeploymentDb,
} from "./db/deployment.js";

export type SessionRow = {
  id: string;
  account_id: string | null;
  active_profile_id: string;
  created_at: number;
  last_seen: number;
  absolute_expiry: number | null;
  client_kind: string;
};

export function createAnonymousSession(db: DeploymentDb, clientKind: ClientKind): SessionRow {
  const profileId = getLocalDefaultProfileId(db);
  const now = Date.now();
  const absolute = now + Number(getSetting(db, "absolute_timeout_ms") || 0);
  const id = newId();
  db.prepare(
    `INSERT INTO session(id, account_id, active_profile_id, created_at, last_seen, absolute_expiry, client_kind)
     VALUES (?, NULL, ?, ?, ?, ?, ?)`,
  ).run(id, profileId, now, now, absolute || null, clientKind);
  return getSession(db, id)!;
}

export function getSession(db: DeploymentDb, id: string): SessionRow | null {
  return (
    (db
      .prepare(
        `SELECT id, account_id, active_profile_id, created_at, last_seen, absolute_expiry, client_kind
         FROM session WHERE id = ?`,
      )
      .get(id) as SessionRow | undefined) ?? null
  );
}

export function touchSession(db: DeploymentDb, id: string): void {
  db.prepare(`UPDATE session SET last_seen = ? WHERE id = ?`).run(Date.now(), id);
}

export function destroySession(db: DeploymentDb, id: string): void {
  db.prepare(`DELETE FROM session WHERE id = ?`).run(id);
}

export function profileSummary(db: DeploymentDb, profileId: string): ProfileSummary | null {
  const row = db
    .prepare(
      `SELECT id, name, role, restriction, restriction_lock, account_id FROM profile WHERE id = ?`,
    )
    .get(profileId) as
    | {
        id: string;
        name: string;
        role: ProfileRole;
        restriction: RestrictionLevel;
        restriction_lock: number;
        account_id: string | null;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    restriction: row.restriction,
    restrictionLock: !!row.restriction_lock,
    isLocalDefault: row.account_id === null,
  };
}

export function toSessionResponse(
  db: DeploymentDb,
  session: SessionRow,
): SessionResponse {
  const profile = profileSummary(db, session.active_profile_id)!;
  const kind = parseClientKind(session.client_kind);
  let account = null;
  if (session.account_id) {
    const acc = db
      .prepare(`SELECT id, is_admin FROM account WHERE id = ?`)
      .get(session.account_id) as { id: string; is_admin: number };
    const ident = db
      .prepare(
        `SELECT email, display_name FROM linked_identity WHERE account_id = ? LIMIT 1`,
      )
      .get(session.account_id) as { email: string | null; display_name: string | null } | undefined;
    account = {
      id: acc.id,
      email: ident?.email ?? null,
      displayName: ident?.display_name ?? null,
      isAdmin: !!acc.is_admin,
    };
  }
  return {
    authenticated: !!session.account_id,
    account,
    profile,
    restriction: profile.restriction,
    role: profile.role,
    clientKind: kind,
    clientCapabilities: capabilitiesFor(kind),
    authRequired: getSetting(db, "auth_required") === "true",
  };
}

export function isSessionExpired(db: DeploymentDb, session: SessionRow): boolean {
  const now = Date.now();
  if (session.absolute_expiry && now > session.absolute_expiry) return true;
  const idle = Number(getSetting(db, "idle_timeout_ms") || 0);
  if (idle && now - session.last_seen > idle) return true;
  return false;
}
