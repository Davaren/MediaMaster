export type ApiErrorCode =
  | "auth_required"
  | "forbidden"
  | "viewer_readonly"
  | "capability_denied"
  | "not_found"
  | "backup_locked"
  | "backup_readonly"
  | "catalog_in_use"
  | "conflict"
  | "invalid"
  | "video_preset_unavailable"
  | "upload_failed"
  | "vault_locked"
  | "vault_wrong_passphrase";

export type ApiErrorBody = {
  error: {
    code: ApiErrorCode;
    message: string;
  };
};

export function apiError(code: ApiErrorCode, message: string): ApiErrorBody {
  return { error: { code, message } };
}
