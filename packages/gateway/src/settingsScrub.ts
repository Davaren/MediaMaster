/** Write-only API key fields → secret_store pointers; never persist plaintext keys. */
export const WRITE_ONLY_API_KEYS: Record<string, string> = {
  assistantChatApiKey: "assistantChatApiKeyPtr",
  captionApiKey: "captionApiKeyPtr",
  imageGenApiKey: "imageGenApiKeyPtr",
  videoGenApiKey: "videoGenApiKeyPtr",
  awsAccessKeyId: "awsAccessKeyIdPtr",
  awsSecretAccessKey: "awsSecretAccessKeyPtr",
  azureFaceKey: "azureFaceKeyPtr",
};

export function scrubProfileSettingsForClient(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...settings };
  for (const [plain, ptr] of Object.entries(WRITE_ONLY_API_KEYS)) {
    delete out[plain];
    if (out[ptr]) {
      out[`${plain}Set`] = true;
      delete out[ptr];
    } else {
      out[`${plain}Set`] = false;
    }
  }
  for (const key of Object.keys(out)) {
    if (key.endsWith("Ptr")) delete out[key];
  }
  return out;
}

export function scrubProfileSettingsJson(json: string): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return json;
  }
  return JSON.stringify(scrubProfileSettingsForClient(parsed));
}