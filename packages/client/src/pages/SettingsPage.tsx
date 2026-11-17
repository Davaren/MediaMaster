import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import {
  COMFY_WORKFLOW_PRESETS,
  type ProfileSummary,
} from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

function pollDownloadTask(
  taskId: string,
  onDone: (state: string, message?: string) => void,
) {
  const poll = window.setInterval(() => {
    void clientApi.tasks().then((t) => {
      const job = t.tasks.find((x) => x.id === taskId);
      if (!job || job.state === "done" || job.state === "error" || job.state === "cancelled") {
        window.clearInterval(poll);
        onDone(job?.state || "error", job?.message);
      }
    });
  }, 1500);
}

function ModelInstallPanel(props: {
  faceTier: string;
  nsfwEnabled: boolean;
  onMessage: (msg: string) => void;
}) {
  const [status, setStatus] = useState<{
    essentialReady: boolean;
    enhancedReady: boolean;
    nsfwModelReady: boolean;
  } | null>(null);
  const [downloadingEssential, setDownloadingEssential] = useState(false);
  const [downloadingEnhanced, setDownloadingEnhanced] = useState(false);
  const [downloadingNsfw, setDownloadingNsfw] = useState(false);

  async function reloadStatus() {
    try {
      setStatus(await clientApi.modelInstallStatus());
    } catch {
      setStatus(null);
    }
  }

  useEffect(() => {
    void reloadStatus();
  }, [props.faceTier, props.nsfwEnabled]);

  return (
    <div style={{ margin: "0.75rem 0" }}>
      <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
        Essential: {status ? (status.essentialReady ? "ready" : "missing") : "…"} · Enhanced:{" "}
        {status ? (status.enhancedReady ? "ready" : "not downloaded") : "…"} · NSFW:{" "}
        {status ? (status.nsfwModelReady ? "ready" : "not downloaded") : "…"}
      </p>
      <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
        Download ONNX libraries for Essential (BlazeFace + EdgeFace) and Enhanced (SCRFD +
        ArcFace). Cloud faces use a local Ollama vision model. Vision captioning is preferred for
        NSFW; the downloaded model is a fallback.
      </p>
      {status && !status.essentialReady ? (
        <button
          type="button"
          className="btn"
          disabled={downloadingEssential}
          onClick={() => {
            setDownloadingEssential(true);
            void clientApi
              .downloadEssentialModels()
              .then((r) => {
                props.onMessage(`Essential download: ${r.task.id}`);
                pollDownloadTask(r.task.id, (state, message) => {
                  setDownloadingEssential(false);
                  void reloadStatus();
                  if (state === "done") props.onMessage("Essential models ready");
                  if (state === "error") props.onMessage(message || "Download failed");
                });
              })
              .catch((e) => {
                setDownloadingEssential(false);
                props.onMessage(e instanceof Error ? e.message : "Download failed");
              });
          }}
        >
          {downloadingEssential
            ? "Downloading Essential models…"
            : "Download Essential models (~5 MB)"}
        </button>
      ) : null}
      {status && !status.enhancedReady ? (
        <button
          type="button"
          className="btn"
          style={{ marginLeft: status && !status.essentialReady ? 8 : 0 }}
          disabled={downloadingEnhanced}
          onClick={() => {
            setDownloadingEnhanced(true);
            void clientApi
              .downloadEnhancedModels()
              .then((r) => {
                props.onMessage(`Enhanced download: ${r.task.id}`);
                pollDownloadTask(r.task.id, (state, message) => {
                  setDownloadingEnhanced(false);
                  void reloadStatus();
                  if (state === "done") props.onMessage("Enhanced models ready");
                  if (state === "error") props.onMessage(message || "Download failed");
                });
              })
              .catch((e) => {
                setDownloadingEnhanced(false);
                props.onMessage(e instanceof Error ? e.message : "Download failed");
              });
          }}
        >
          {downloadingEnhanced ? "Downloading Enhanced models…" : "Download Enhanced models (~280 MB)"}
        </button>
      ) : null}
      {props.nsfwEnabled && status && !status.nsfwModelReady ? (
        <button
          type="button"
          className="btn"
          style={{ marginLeft: 8 }}
          disabled={downloadingNsfw}
          onClick={() => {
            setDownloadingNsfw(true);
            void clientApi
              .downloadNsfwModel()
              .then((r) => {
                props.onMessage(`NSFW download: ${r.task.id}`);
                pollDownloadTask(r.task.id, (state, message) => {
                  setDownloadingNsfw(false);
                  void reloadStatus();
                  if (state === "done") props.onMessage("NSFW model ready");
                  if (state === "error") props.onMessage(message || "Download failed");
                });
              })
              .catch((e) => {
                setDownloadingNsfw(false);
                props.onMessage(e instanceof Error ? e.message : "Download failed");
              });
          }}
        >
          {downloadingNsfw ? "Downloading NSFW model…" : "Download NSFW model (~90 MB)"}
        </button>
      ) : null}
    </div>
  );
}

export function SettingsPage() {
  const { session, messages, refreshSession, locations } = useApp();
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [settings, setSettings] = useState<{
    authRequired: boolean;
    bindAddress: string;
    anonymousLocalOnly: boolean;
    sharedSecretConfigured: boolean;
    automationProfileId: string | null;
    providers: unknown;
    allowList: { id: string; value: string }[];
  } | null>(null);
  const [newName, setNewName] = useState("");
  const [providerForm, setProviderForm] = useState({
    id: "google",
    clientId: "",
    clientSecret: "",
    redirectUri: "http://127.0.0.1:8787/api/auth/callback",
    enabled: true,
  });
  const [draftAllow, setDraftAllow] = useState("");
  const [allowMsg, setAllowMsg] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [passwords, setPasswords] = useState<{ id: string; masked: string }[]>([]);
  const [draftPassword, setDraftPassword] = useState("");
  const [passwordMsg, setPasswordMsg] = useState<string | null>(null);
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  const [libraryFlags, setLibraryFlags] = useState({
    hideLiveCompanions: true,
    scanOnLoad: false,
    embedOnSave: false,
    writeGps: false,
    watchEnabled: true,
  });
  const [aiFlags, setAiFlags] = useState({
    faceTier: "essential" as "essential" | "enhanced" | "cloud",
    cloudFaceProvider: "ollama" as "ollama" | "aws-rekognition" | "azure-face",
    cloudFaceEndpoint: "",
    cloudFaceModel: "qwen3.8:27b",
    awsRegion: "",
    awsAccessKeyId: "",
    awsAccessKeyIdSet: false,
    awsSecretAccessKey: "",
    awsSecretAccessKeySet: false,
    azureFaceEndpoint: "",
    azureFaceKey: "",
    azureFaceKeySet: false,
    nsfwEnabled: true,
    nsfwThreshold: 0.7,
    videoFaceMode: "poster",
    autoAssignFaces: false,
    hammingThreshold: 8,
    minSceneTagConfidence: 0.25,
  });
  const [modelFlags, setModelFlags] = useState({
    assistantChatUrl: "",
    assistantChatModel: "",
    assistantChatApiKey: "",
    assistantChatApiKeySet: false,
    captionProvider: "openai" as "openai" | "ollama" | "none",
    captionEndpoint: "",
    captionModel: "qwen3.8:27b",
    captionVisionModel: "qwen3.8:27b",
    captionPrompt: "",
    captionApiKey: "",
    captionApiKeySet: false,
    imageGenProvider: "comfyui" as "comfyui" | "openai" | "xai",
    comfyImageUrl: "",
    comfyImageModel: "",
    comfyImageCheckpoint: "",
    comfyImageWorkflowPath: "",
    comfyImageNodeMapping: "",
    imageGenApiKey: "",
    imageGenApiKeySet: false,
    videoGenProvider: "comfyui" as "comfyui" | "openai" | "xai",
    comfyVideoUrl: "",
    comfyVideoModel: "",
    comfyVideoCheckpoint: "",
    comfyVideoReferenceCheckpoint: "",
    comfyVideoClip: "",
    comfyVideoVae: "",
    comfyVideoClipVision: "",
    comfyVideoWorkflowPath: "",
    comfyVideoNodeMapping: "",
    videoGenApiKey: "",
    videoGenApiKeySet: false,
  });
  const [assistantFlags, setAssistantFlags] = useState({
    assistantEnabled: true,
    assistantSearch: true,
    assistantChat: true,
    assistantImage: true,
    assistantVideo: true,
    assistantAutoSpeak: false,
    assistantConfirmDestructive: true,
    assistantToolQuery: true,
    assistantToolDescribe: true,
    assistantToolList: true,
    assistantToolGenerate: true,
    assistantToolAction: true,
    placesNominatimUrl: "https://nominatim.openstreetmap.org",
  });
  const [cacheLocationId, setCacheLocationId] = useState("");
  const [profileSettingsReady, setProfileSettingsReady] = useState(false);
  const [profileSettingsError, setProfileSettingsError] = useState<string | null>(null);
  const cacheCategories = [
    "thumbnails",
    "heic",
    "video",
    "motion",
    "face-crops",
    "backup-cache",
    "models",
    "memory",
    "edited",
  ] as const;

  function applyProfileSettings(s: Record<string, unknown>) {
    if (s.theme === "light" || s.theme === "dark" || s.theme === "system") setTheme(s.theme);
    setLibraryFlags({
      hideLiveCompanions: s.hideLiveCompanions !== false,
      scanOnLoad: !!s.scanOnLoad,
      embedOnSave: !!s.embedOnSave,
      writeGps: !!s.writeGps,
      watchEnabled: s.watchEnabled !== false,
    });
    setAiFlags({
      faceTier: s.faceTier === "enhanced" || s.faceTier === "cloud" ? s.faceTier : "essential",
      cloudFaceProvider:
        s.cloudFaceProvider === "aws-rekognition" || s.cloudFaceProvider === "azure-face"
          ? s.cloudFaceProvider
          : "ollama",
      cloudFaceEndpoint: String(s.cloudFaceEndpoint || ""),
      cloudFaceModel: String(s.cloudFaceModel || "qwen3.8:27b"),
      awsRegion: String(s.awsRegion || ""),
      awsAccessKeyId: "",
      awsAccessKeyIdSet: !!s.awsAccessKeyIdSet,
      awsSecretAccessKey: "",
      awsSecretAccessKeySet: !!s.awsSecretAccessKeySet,
      azureFaceEndpoint: String(s.azureFaceEndpoint || ""),
      azureFaceKey: "",
      azureFaceKeySet: !!s.azureFaceKeySet,
      nsfwEnabled: s.nsfwEnabled !== false,
      nsfwThreshold: typeof s.nsfwThreshold === "number" ? s.nsfwThreshold : 0.7,
      videoFaceMode: String(s.videoFaceMode || "poster"),
      autoAssignFaces: !!s.autoAssignFaces,
      hammingThreshold: typeof s.hammingThreshold === "number" ? s.hammingThreshold : 8,
      minSceneTagConfidence:
        typeof s.minSceneTagConfidence === "number" ? s.minSceneTagConfidence : 0.25,
    });
    const asProv = (v: unknown): "comfyui" | "openai" | "xai" =>
      v === "openai" || v === "xai" || v === "comfyui" ? v : "comfyui";
    const asCaptionProv = (v: unknown): "openai" | "ollama" | "none" => {
      if (v === "none" || v === "ollama" || v === "openai") return v;
      // Legacy MediaManager "remote" + local Ollama URL → show as ollama.
      if (v === "remote") return "openai";
      return "openai";
    };
    setModelFlags({
      assistantChatUrl: String(s.assistantChatUrl || ""),
      assistantChatModel: String(s.assistantChatModel || ""),
      assistantChatApiKey: "",
      assistantChatApiKeySet: !!s.assistantChatApiKeySet,
      captionProvider: asCaptionProv(s.captionProvider),
      captionEndpoint: String(s.captionEndpoint || ""),
      captionModel: String(s.captionModel || "qwen3.8:27b"),
      captionVisionModel: String(s.captionVisionModel || "qwen3.8:27b"),
      captionPrompt: String(s.captionPrompt || ""),
      captionApiKey: "",
      captionApiKeySet: !!s.captionApiKeySet,
      imageGenProvider: asProv(s.imageGenProvider),
      comfyImageUrl: String(s.comfyImageUrl || ""),
      comfyImageModel: String(s.comfyImageModel || ""),
      comfyImageCheckpoint: String(s.comfyImageCheckpoint || ""),
      comfyImageWorkflowPath: String(s.comfyImageWorkflowPath || ""),
      comfyImageNodeMapping: String(s.comfyImageNodeMapping || ""),
      imageGenApiKey: "",
      imageGenApiKeySet: !!s.imageGenApiKeySet,
      videoGenProvider: asProv(s.videoGenProvider),
      comfyVideoUrl: String(s.comfyVideoUrl || ""),
      comfyVideoModel: String(s.comfyVideoModel || ""),
      comfyVideoCheckpoint: String(s.comfyVideoCheckpoint || ""),
      comfyVideoReferenceCheckpoint: String(s.comfyVideoReferenceCheckpoint || ""),
      comfyVideoClip: String(s.comfyVideoClip || ""),
      comfyVideoVae: String(s.comfyVideoVae || ""),
      comfyVideoClipVision: String(s.comfyVideoClipVision || ""),
      comfyVideoWorkflowPath: String(s.comfyVideoWorkflowPath || ""),
      comfyVideoNodeMapping: String(s.comfyVideoNodeMapping || ""),
      videoGenApiKey: "",
      videoGenApiKeySet: !!s.videoGenApiKeySet,
    });
    setAssistantFlags({
      assistantEnabled: s.assistantEnabled !== false,
      assistantSearch: s.assistantSearch !== false,
      assistantChat: s.assistantChat !== false,
      assistantImage: s.assistantImage !== false,
      assistantVideo: s.assistantVideo !== false,
      assistantAutoSpeak: s.assistantAutoSpeak === true,
      assistantConfirmDestructive: s.assistantConfirmDestructive !== false,
      assistantToolQuery: s.assistantToolQuery !== false,
      assistantToolDescribe: s.assistantToolDescribe !== false,
      assistantToolList: s.assistantToolList !== false,
      assistantToolGenerate: s.assistantToolGenerate !== false,
      assistantToolAction: s.assistantToolAction !== false,
      placesNominatimUrl: String(s.placesNominatimUrl || "https://nominatim.openstreetmap.org"),
    });
  }

  async function reloadProfileSettings() {
    setProfileSettingsError(null);
    try {
      const s = await clientApi.profileSettings();
      applyProfileSettings(s);
      setProfileSettingsReady(true);
    } catch (err) {
      setProfileSettingsError(err instanceof Error ? err.message : "Failed to load profile settings");
    }
  }

  async function reload() {
    const p = await clientApi.profiles();
    setProfiles(p.profiles);
    try {
      setSettings(await clientApi.deploymentSettings());
    } catch {
      setSettings(null);
    }
    try {
      setPasswords((await clientApi.knownPasswords()).passwords);
    } catch {
      setPasswords([]);
    }
  }

  function saveProfilePatch(patch: Record<string, unknown>) {
    if (!profileSettingsReady) return Promise.resolve(false);
    return clientApi.saveProfileSettings(patch).then(() => true);
  }

  useEffect(() => {
    void reload();
    void reloadProfileSettings();
    const onVisible = () => {
      if (document.visibilityState === "visible") void reloadProfileSettings();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      root.setAttribute("data-theme", dark ? "dark" : "light");
    } else {
      root.setAttribute("data-theme", theme);
    }
  }, [theme]);

  const params = useParams();
  const navigate = useNavigate();
  const sectionRaw = params.section || "account";
  const section = sectionRaw === "library" || sectionRaw === "ai" ? sectionRaw : "account";
  useEffect(() => {
    if (sectionRaw !== section) navigate(`/settings/${section}`, { replace: true });
  }, [sectionRaw, section, navigate]);

  return (
    <div>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">{messages.settings}</h1>
          <p className="page-sub">{messages.accountAccess}</p>
        </div>
      </div>

      <div className="sectioned-layout">
        <nav className="sectioned-nav" aria-label="Settings sections">
          <NavLink to="/settings/account" className={({ isActive }) => (isActive ? "active" : undefined)}>
            Account
          </NavLink>
          <NavLink to="/settings/library" className={({ isActive }) => (isActive ? "active" : undefined)}>
            Library
          </NavLink>
          <NavLink to="/settings/ai" className={({ isActive }) => (isActive ? "active" : undefined)}>
            AI
          </NavLink>
        </nav>
        <select
          className="sectioned-nav-mobile"
          aria-label="Settings section"
          value={section}
          onChange={(e) => navigate(`/settings/${e.target.value}`)}
        >
          <option value="account">Account</option>
          <option value="library">Library</option>
          <option value="ai">AI</option>
        </select>
        <div className="sectioned-content">
          {section === "account" ? (
            <>
<section className="panel">
        <h2 className="section-title">Appearance</h2>
        <label>Theme</label>
        <select
          value={theme}
          onChange={(e) => {
            const next = e.target.value as typeof theme;
            setTheme(next);
            void saveProfilePatch({ theme: next });
          }}
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </section>

<section className="panel">
        <h2 className="section-title">{messages.profiles}</h2>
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
        <h2 className="section-title">{messages.knownPasswords}</h2>
        <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>{messages.knownPasswordsHint}</p>
        <div className="toolbar">
          <input
            type="password"
            value={draftPassword}
            aria-label={messages.addPassword}
            placeholder={messages.addPassword}
            onChange={(e) => setDraftPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void clientApi.addKnownPassword(draftPassword).then((r) => {
                  setDraftPassword("");
                  setPasswords(r.passwords);
                  setPasswordMsg(r.added ? "Password saved." : "That password is already saved.");
                });
              }
            }}
          />
          <button
            type="button"
            className="btn primary"
            onClick={() =>
              void clientApi
                .addKnownPassword(draftPassword)
                .then((r) => {
                  setDraftPassword("");
                  setPasswords(r.passwords);
                  setPasswordMsg(r.added ? "Password saved." : "That password is already saved.");
                })
                .catch((err: Error) => setPasswordMsg(err.message))
            }
          >
            {messages.addPassword}
          </button>
        </div>
        {passwordMsg ? <p style={{ color: "var(--ok)" }}>{passwordMsg}</p> : null}
        {passwords.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>{messages.noKnownPasswords}</p>
        ) : (
          <ul>
            {passwords.map((pw) => (
              <li key={pw.id} className="toolbar">
                <code>{pw.masked}</code>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void clientApi.removeKnownPassword(pw.id).then((r) => setPasswords(r.passwords))
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

<section className="panel">
        <h2 className="section-title">Deployment</h2>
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
            <h3 style={{ fontSize: "0.95rem" }}>Authorized accounts</h3>
            <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
              Allow specific emails (`user@example.com`) or whole domains (`@example.com`).
              When the list is non-empty, every sign-in must match. With an empty list, the
              first account can still bootstrap; further sign-ups are blocked until you add
              entries.
            </p>
            <div className="toolbar">
              <input
                value={draftAllow}
                placeholder="user@example.com or @example.com"
                onChange={(e) => setDraftAllow(e.target.value)}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={!draftAllow.trim()}
                onClick={() =>
                  void clientApi
                    .addAllowList(draftAllow.trim())
                    .then((r) => {
                      setDraftAllow("");
                      setAllowMsg("Allow-list updated.");
                      setSettings((s) => (s ? { ...s, allowList: r.allowList } : s));
                    })
                    .catch((err: Error) => setAllowMsg(err.message))
                }
              >
                Add
              </button>
            </div>
            {allowMsg ? <p style={{ color: "var(--ok)" }}>{allowMsg}</p> : null}
            {settings.allowList.length === 0 ? (
              <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>No allow-list entries yet.</p>
            ) : (
              <ul>
                {settings.allowList.map((entry) => (
                  <li key={entry.id} className="toolbar">
                    <code>{entry.value}</code>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void clientApi
                          .removeAllowList(entry.id)
                          .then((r) => {
                            setAllowMsg("Entry removed.");
                            setSettings((s) => (s ? { ...s, allowList: r.allowList } : s));
                          })
                          .catch((err: Error) => setAllowMsg(err.message))
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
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
            </>
          ) : null}
          {section === "library" ? (
            <>
<section className="panel">
        <h2 className="section-title">Library &amp; files</h2>
        {(
          [
            ["hideLiveCompanions", "Hide Live Photo companions in grid"],
            ["scanOnLoad", "Scan empty locations on load"],
            ["embedOnSave", "Write metadata to file when saving"],
            ["writeGps", "Write GPS to file"],
            ["watchEnabled", "Watch folders for changes"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={libraryFlags[key]}
              onChange={(e) => {
                const next = { ...libraryFlags, [key]: e.target.checked };
                setLibraryFlags(next);
                void saveProfilePatch(next);
              }}
            />{" "}
            {label}
          </label>
        ))}
        <div className="toolbar" style={{ marginTop: "0.75rem" }}>
          <button
            type="button"
            className="btn"
            onClick={() => void clientApi.geocodeNow().then(() => setMsg("Geocode job started"))}
          >
            Geocode now
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void clientApi.clearCache("thumbnails").then(() => setMsg("Thumbnail cache cleared"))
            }
          >
            Clear thumbnails
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void clientApi.diagnosticsBundle().then((r) => setMsg(`Diagnostics: ${r.path}`))
            }
          >
            Export diagnostics
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void clientApi.catalogBackup().then((r) => setMsg(`Catalog backup: ${r.path}`))
            }
          >
            Backup catalogs
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              const path = prompt("Path to catalog backup directory");
              if (!path) return;
              if (
                !confirm(
                  "Restore will replace catalog and overlay databases. Media files stay where they are. Re-enter secrets after restore. Continue?",
                )
              ) {
                return;
              }
              void clientApi
                .catalogRestore(path, true)
                .then(() => setMsg(`Restored catalogs from ${path}. Sign in secrets must be re-entered.`))
                .catch((e: Error) => setMsg(e.message));
            }}
          >
            Restore catalogs
          </button>
        </div>
      </section>

<section className="panel">
        <h2 className="section-title">Cache</h2>
        <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
          Clear derived caches per mounted location. Thumbnails affect the active catalog mount selected below.
        </p>
        <select
          aria-label="Cache location"
          value={cacheLocationId}
          onChange={(e) => setCacheLocationId(e.target.value)}
        >
          <option value="">First location</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          {cacheCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .clearCache(cat, cacheLocationId || undefined)
                  .then(() => setMsg(`Cleared ${cat} cache`))
              }
            >
              Clear {cat}
            </button>
          ))}
        </div>
      </section>
            </>
          ) : null}
          {section === "ai" ? (
            <>
<section className="panel">
        <h2 className="section-title">AI</h2>
        <p style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: 0 }}>
          Face, NSFW, and caption/analyze settings are shared across all profiles on this
          installation.
        </p>
        <label>Face tier</label>
        <select
          value={aiFlags.faceTier}
          onChange={(e) => {
            const next = { ...aiFlags, faceTier: e.target.value as typeof aiFlags.faceTier };
            setAiFlags(next);
            void saveProfilePatch({ faceTier: next.faceTier });
          }}
        >
          <option value="essential">Essential (offline)</option>
          <option value="enhanced">Enhanced</option>
          <option value="cloud">Cloud (Ollama / remote)</option>
        </select>
        {aiFlags.faceTier === "cloud" ? (
          <div style={{ margin: "0.5rem 0" }}>
            <label>Cloud face provider</label>
            <select
              value={aiFlags.cloudFaceProvider}
              onChange={(e) => {
                const next = {
                  ...aiFlags,
                  cloudFaceProvider: e.target.value as typeof aiFlags.cloudFaceProvider,
                };
                setAiFlags(next);
                void saveProfilePatch({ cloudFaceProvider: next.cloudFaceProvider });
              }}
            >
              <option value="ollama">Local Ollama (OpenAI-compatible)</option>
              <option value="aws-rekognition">AWS Rekognition (not configured)</option>
              <option value="azure-face">Azure Face (not configured)</option>
            </select>
            {aiFlags.cloudFaceProvider === "ollama" ? (
              <>
                <label>Ollama face endpoint</label>
                <input
                  value={aiFlags.cloudFaceEndpoint}
                  placeholder="Leave blank to use caption or chat endpoint"
                  onChange={(e) => {
                    const next = { ...aiFlags, cloudFaceEndpoint: e.target.value };
                    setAiFlags(next);
                    void saveProfilePatch({ cloudFaceEndpoint: e.target.value });
                  }}
                />
                <label>Ollama face model</label>
                <input
                  value={aiFlags.cloudFaceModel}
                  placeholder="qwen3.8:27b"
                  onChange={(e) => {
                    const next = { ...aiFlags, cloudFaceModel: e.target.value };
                    setAiFlags(next);
                    void saveProfilePatch({ cloudFaceModel: e.target.value });
                  }}
                />
                <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                  Uses a vision model to return face boxes. Download Essential models to embed crops
                  for clustering and People matching.
                </p>
              </>
            ) : aiFlags.cloudFaceProvider === "aws-rekognition" ? (
              <>
                <label>AWS region</label>
                <input
                  value={aiFlags.awsRegion}
                  placeholder="us-east-1"
                  aria-label="AWS region"
                  onChange={(e) => {
                    setAiFlags({ ...aiFlags, awsRegion: e.target.value });
                    void saveProfilePatch({ awsRegion: e.target.value });
                  }}
                />
                <label>Access key ID {aiFlags.awsAccessKeyIdSet ? "(saved)" : ""}</label>
                <input
                  type="password"
                  value={aiFlags.awsAccessKeyId}
                  placeholder={aiFlags.awsAccessKeyIdSet ? "•••••••• (leave blank to keep)" : "AKIA…"}
                  aria-label="AWS Access Key ID"
                  onChange={(e) => setAiFlags({ ...aiFlags, awsAccessKeyId: e.target.value })}
                  onBlur={(e) => {
                    if (e.target.value.trim()) {
                      void saveProfilePatch({ awsAccessKeyId: e.target.value.trim() }).then((ok) => {
                        if (!ok) return;
                        setAiFlags((f) => ({ ...f, awsAccessKeyId: "", awsAccessKeyIdSet: true }));
                      });
                    }
                  }}
                />
                <label>Secret access key {aiFlags.awsSecretAccessKeySet ? "(saved)" : ""}</label>
                <input
                  type="password"
                  value={aiFlags.awsSecretAccessKey}
                  placeholder={
                    aiFlags.awsSecretAccessKeySet ? "•••••••• (leave blank to keep)" : "••••••••••••••••"
                  }
                  aria-label="AWS Secret Access Key"
                  onChange={(e) => setAiFlags({ ...aiFlags, awsSecretAccessKey: e.target.value })}
                  onBlur={(e) => {
                    if (e.target.value.trim()) {
                      void saveProfilePatch({ awsSecretAccessKey: e.target.value.trim() }).then(
                        (ok) => {
                          if (!ok) return;
                          setAiFlags((f) => ({
                            ...f,
                            awsSecretAccessKey: "",
                            awsSecretAccessKeySet: true,
                          }));
                        },
                      );
                    }
                  }}
                />
                <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                  AWS Rekognition returns face boxes and quality scores. Credentials are stored in the
                  gateway secret store and sent to the worker at analysis time.
                </p>
              </>
            ) : (
              <>
                <label>Azure Face endpoint</label>
                <input
                  value={aiFlags.azureFaceEndpoint}
                  placeholder="https://{region}.api.cognitive.microsoft.com"
                  aria-label="Azure Face endpoint"
                  onChange={(e) => {
                    setAiFlags({ ...aiFlags, azureFaceEndpoint: e.target.value });
                    void saveProfilePatch({ azureFaceEndpoint: e.target.value });
                  }}
                />
                <label>API key {aiFlags.azureFaceKeySet ? "(saved)" : ""}</label>
                <input
                  type="password"
                  value={aiFlags.azureFaceKey}
                  placeholder={
                    aiFlags.azureFaceKeySet ? "•••••••• (leave blank to keep)" : "32-character key"
                  }
                  aria-label="Azure Face API key"
                  onChange={(e) => setAiFlags({ ...aiFlags, azureFaceKey: e.target.value })}
                  onBlur={(e) => {
                    if (e.target.value.trim()) {
                      void saveProfilePatch({ azureFaceKey: e.target.value.trim() }).then((ok) => {
                        if (!ok) return;
                        setAiFlags((f) => ({ ...f, azureFaceKey: "", azureFaceKeySet: true }));
                      });
                    }
                  }}
                />
                <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                  Azure Face returns face boxes and attributes. Credentials are stored in the gateway
                  secret store and sent to the worker at analysis time.
                </p>
              </>
            )}
          </div>
        ) : null}
        <ModelInstallPanel
          faceTier={aiFlags.faceTier}
          nsfwEnabled={aiFlags.nsfwEnabled}
          onMessage={setMsg}
        />
        <label>
          <input
            type="checkbox"
            checked={aiFlags.nsfwEnabled}
            onChange={(e) => {
              const next = { ...aiFlags, nsfwEnabled: e.target.checked };
              setAiFlags(next);
              void saveProfilePatch(next);
            }}
          />{" "}
          NSFW detection enabled
        </label>
        <label>NSFW threshold</label>
        <input
          type="number"
          step={0.05}
          min={0}
          max={1}
          value={aiFlags.nsfwThreshold}
          onChange={(e) => {
            const next = { ...aiFlags, nsfwThreshold: Number(e.target.value) };
            setAiFlags(next);
            void saveProfilePatch(next);
          }}
        />
        <label>Video face mode</label>
        <select
          value={aiFlags.videoFaceMode}
          onChange={(e) => {
            const next = { ...aiFlags, videoFaceMode: e.target.value };
            setAiFlags(next);
            void saveProfilePatch(next);
          }}
        >
          <option value="poster">Poster frame</option>
          <option value="multi-sample">Multi-sample</option>
          <option value="off">Off</option>
        </select>
        <label>Likeness presets (comma-separated)</label>
        <input
          placeholder="preset-a,preset-b"
          onBlur={(e) =>
            void saveProfilePatch({
              likenessPresets: e.target.value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            })
          }
        />
        <label>
          <input
            type="checkbox"
            checked={aiFlags.autoAssignFaces}
            onChange={(e) => {
              const next = { ...aiFlags, autoAssignFaces: e.target.checked };
              setAiFlags(next);
              void saveProfilePatch(next);
            }}
          />{" "}
          Auto-assign faces (preview jobs)
        </label>
        <label>Similar-duplicate Hamming threshold</label>
        <input
          type="number"
          min={1}
          max={32}
          value={aiFlags.hammingThreshold}
          onChange={(e) => {
            const next = { ...aiFlags, hammingThreshold: Number(e.target.value) };
            setAiFlags(next);
            void saveProfilePatch(next);
          }}
        />
        <p style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: "0.75rem" }}>
          Analysis runs per folder. Open{" "}
          <Link to="/tools/analyze">Tools → Analyze</Link> or use a location’s menu, then pick the
          mount to scan.
        </p>
      </section>

<section className="panel" id="models-settings">
        <h2 className="section-title">Models &amp; endpoints</h2>
        <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
          Separate endpoints and models for chat, image analysis, image generation, and video
          generation. API keys are write-only and stored encrypted.
        </p>
        {!profileSettingsReady && !profileSettingsError ? (
          <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>Loading saved endpoints…</p>
        ) : null}
        {profileSettingsError ? (
          <p style={{ color: "var(--danger, #b91c1c)", fontSize: "0.85rem" }}>
            {profileSettingsError}{" "}
            <button type="button" className="btn" onClick={() => void reloadProfileSettings()}>
              Retry
            </button>
          </p>
        ) : null}

        <fieldset disabled={!profileSettingsReady} style={{ border: 0, margin: 0, padding: 0 }}>
        <h3 style={{ fontSize: "0.95rem", marginBottom: "0.35rem" }}>Chat</h3>
        <label>Endpoint URL</label>
        <input
          value={modelFlags.assistantChatUrl}
          placeholder="http://127.0.0.1:11434/v1"
          aria-label="Chat endpoint URL"
          onChange={(e) => {
            const next = { ...modelFlags, assistantChatUrl: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ assistantChatUrl: e.target.value });
          }}
        />
        <label>Model</label>
        <input
          value={modelFlags.assistantChatModel}
          placeholder="qwen3.8:27b"
          aria-label="Chat model"
          onChange={(e) => {
            const next = { ...modelFlags, assistantChatModel: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ assistantChatModel: e.target.value });
          }}
        />
        <label>API key {modelFlags.assistantChatApiKeySet ? "(saved)" : ""}</label>
        <input
          type="password"
          value={modelFlags.assistantChatApiKey}
          placeholder={modelFlags.assistantChatApiKeySet ? "•••••••• (leave blank to keep)" : "Optional"}
          aria-label="Chat API key"
          onChange={(e) => setModelFlags({ ...modelFlags, assistantChatApiKey: e.target.value })}
          onBlur={(e) => {
            if (e.target.value.trim()) {
              void saveProfilePatch({ assistantChatApiKey: e.target.value.trim() }).then((ok) => {
                if (!ok) return;
                setModelFlags((m) => ({ ...m, assistantChatApiKey: "", assistantChatApiKeySet: true }));
              });
            }
          }}
        />

        <h3 style={{ fontSize: "0.95rem", margin: "1rem 0 0.35rem" }}>Image analysis</h3>
        <label>Caption provider</label>
        <select
          value={modelFlags.captionProvider}
          aria-label="Caption provider"
          onChange={(e) => {
            const captionProvider = e.target.value as typeof modelFlags.captionProvider;
            const next = { ...modelFlags, captionProvider };
            if (captionProvider === "ollama" && !next.captionEndpoint.trim()) {
              next.captionEndpoint = "http://127.0.0.1:11434/v1";
            }
            setModelFlags(next);
            void saveProfilePatch({
              captionProvider,
              ...(captionProvider === "ollama" && !modelFlags.captionEndpoint.trim()
                ? { captionEndpoint: "http://127.0.0.1:11434/v1" }
                : {}),
              ...(captionProvider === "none" ? { captionEndpoint: modelFlags.captionEndpoint } : {}),
            });
          }}
        >
          <option value="openai">OpenAI-compatible</option>
          <option value="ollama">Ollama (local)</option>
          <option value="none">Off (no captions / vision tags)</option>
        </select>
        {modelFlags.captionProvider !== "none" ? (
          <>
            <label>Caption / vision endpoint URL</label>
            <input
              value={modelFlags.captionEndpoint}
              placeholder="http://127.0.0.1:11434/v1"
              aria-label="Image analysis endpoint"
              onChange={(e) => {
                const next = { ...modelFlags, captionEndpoint: e.target.value };
                setModelFlags(next);
                void saveProfilePatch({ captionEndpoint: e.target.value });
              }}
            />
            <label>Caption model</label>
            <input
              value={modelFlags.captionModel}
              placeholder="qwen3.8:27b"
              aria-label="Caption model"
              onChange={(e) => {
                const next = { ...modelFlags, captionModel: e.target.value };
                setModelFlags(next);
                void saveProfilePatch({ captionModel: e.target.value });
              }}
            />
            <label>Vision model (optional override)</label>
            <input
              value={modelFlags.captionVisionModel}
              placeholder="Same as caption model if empty"
              aria-label="Vision model"
              onChange={(e) => {
                const next = { ...modelFlags, captionVisionModel: e.target.value };
                setModelFlags(next);
                void saveProfilePatch({ captionVisionModel: e.target.value });
              }}
            />
            <label>Caption prompt (optional)</label>
            <textarea
              value={modelFlags.captionPrompt}
              placeholder="Extra instructions for captions and tags"
              aria-label="Caption prompt"
              rows={3}
              onChange={(e) => {
                const next = { ...modelFlags, captionPrompt: e.target.value };
                setModelFlags(next);
                void saveProfilePatch({ captionPrompt: e.target.value });
              }}
            />
            <label>API key {modelFlags.captionApiKeySet ? "(saved)" : ""}</label>
            <input
              type="password"
              value={modelFlags.captionApiKey}
              placeholder={modelFlags.captionApiKeySet ? "•••••••• (leave blank to keep)" : "Optional"}
              aria-label="Image analysis API key"
              onChange={(e) => setModelFlags({ ...modelFlags, captionApiKey: e.target.value })}
              onBlur={(e) => {
                if (e.target.value.trim()) {
                  void saveProfilePatch({ captionApiKey: e.target.value.trim() }).then((ok) => {
                    if (!ok) return;
                    setModelFlags((m) => ({ ...m, captionApiKey: "", captionApiKeySet: true }));
                  });
                }
              }}
            />
          </>
        ) : (
          <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
            Scene tags and captions require a vision provider. NSFW can still use the ONNX
            classifier when enabled above.
          </p>
        )}
        <label>Min scene tag confidence</label>
        <input
          type="number"
          step={0.05}
          min={0}
          max={1}
          value={aiFlags.minSceneTagConfidence}
          aria-label="Min scene tag confidence"
          onChange={(e) => {
            const next = { ...aiFlags, minSceneTagConfidence: Number(e.target.value) };
            setAiFlags(next);
            void saveProfilePatch(next);
          }}
        />

        <h3 style={{ fontSize: "0.95rem", margin: "1rem 0 0.35rem" }}>Image generation</h3>
        <label>Provider</label>
        <select
          value={modelFlags.imageGenProvider}
          aria-label="Image generation provider"
          onChange={(e) => {
            const imageGenProvider = e.target.value as typeof modelFlags.imageGenProvider;
            const next = { ...modelFlags, imageGenProvider };
            setModelFlags(next);
            void saveProfilePatch({ imageGenProvider });
          }}
        >
          <option value="comfyui">ComfyUI</option>
          <option value="openai">OpenAI-compatible</option>
          <option value="xai">xAI</option>
        </select>
        <label>Endpoint URL</label>
        <input
          value={modelFlags.comfyImageUrl}
          placeholder={
            modelFlags.imageGenProvider === "comfyui"
              ? "http://127.0.0.1:8188"
              : "https://api.openai.com/v1"
          }
          aria-label="Image generation endpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyImageUrl: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyImageUrl: e.target.value });
          }}
        />
        <label>
          {modelFlags.imageGenProvider === "comfyui" ? "Default workflow" : "Model"}
        </label>
        {modelFlags.imageGenProvider === "comfyui" ? (
          <select
            value={modelFlags.comfyImageModel || "qwen-rapid-aio"}
            aria-label="Image generation model"
            onChange={(e) => {
              const next = { ...modelFlags, comfyImageModel: e.target.value };
              setModelFlags(next);
              void saveProfilePatch({ comfyImageModel: e.target.value });
            }}
          >
            {COMFY_WORKFLOW_PRESETS.filter((p) => p.modality === "image").map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            value={modelFlags.comfyImageModel}
            placeholder="dall-e-3 / …"
            aria-label="Image generation model"
            onChange={(e) => {
              const next = { ...modelFlags, comfyImageModel: e.target.value };
              setModelFlags(next);
              void saveProfilePatch({ comfyImageModel: e.target.value });
            }}
          />
        )}
        <label>ComfyUI checkpoint (optional override)</label>
        <input
          value={modelFlags.comfyImageCheckpoint}
          placeholder="Leave blank to use workflow default"
          aria-label="Image ComfyUI checkpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyImageCheckpoint: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyImageCheckpoint: e.target.value });
          }}
        />
        {modelFlags.imageGenProvider === "comfyui" ? (
          <>
            <label>Custom workflow path (optional)</label>
            <input
              value={modelFlags.comfyImageWorkflowPath}
              placeholder="C:\path\to\api-format-workflow.json"
              aria-label="Image custom ComfyUI workflow path"
              onChange={(e) => {
                const next = { ...modelFlags, comfyImageWorkflowPath: e.target.value };
                setModelFlags(next);
                void saveProfilePatch({ comfyImageWorkflowPath: e.target.value });
              }}
            />
            <p style={{ color: "var(--muted)", fontSize: "0.85rem", margin: "0.25rem 0 0.5rem" }}>
              Export API-format JSON from ComfyUI. When set, overrides the bundled preset.
            </p>
            <label>Node mapping (optional, one per line: key=nodeId)</label>
            <textarea
              rows={3}
              value={modelFlags.comfyImageNodeMapping}
              placeholder={"prompt=6\nnegative=7\ncheckpoint=4"}
              aria-label="Image ComfyUI node mapping"
              onChange={(e) => {
                const next = { ...modelFlags, comfyImageNodeMapping: e.target.value };
                setModelFlags(next);
              }}
              onBlur={(e) => void saveProfilePatch({ comfyImageNodeMapping: e.target.value })}
            />
          </>
        ) : null}
        <label>API key {modelFlags.imageGenApiKeySet ? "(saved)" : ""}</label>
        <input
          type="password"
          value={modelFlags.imageGenApiKey}
          placeholder={modelFlags.imageGenApiKeySet ? "•••••••• (leave blank to keep)" : "Optional"}
          aria-label="Image generation API key"
          onChange={(e) => setModelFlags({ ...modelFlags, imageGenApiKey: e.target.value })}
          onBlur={(e) => {
            if (e.target.value.trim()) {
              void saveProfilePatch({ imageGenApiKey: e.target.value.trim() }).then((ok) => {
                if (!ok) return;
                setModelFlags((m) => ({ ...m, imageGenApiKey: "", imageGenApiKeySet: true }));
              });
            }
          }}
        />

        <h3 style={{ fontSize: "0.95rem", margin: "1rem 0 0.35rem" }}>Video generation</h3>
        <label>Provider</label>
        <select
          value={modelFlags.videoGenProvider}
          aria-label="Video generation provider"
          onChange={(e) => {
            const videoGenProvider = e.target.value as typeof modelFlags.videoGenProvider;
            const next = { ...modelFlags, videoGenProvider };
            setModelFlags(next);
            void saveProfilePatch({ videoGenProvider });
          }}
        >
          <option value="comfyui">ComfyUI</option>
          <option value="openai">OpenAI-compatible</option>
          <option value="xai">xAI</option>
        </select>
        <label>Endpoint URL</label>
        <input
          value={modelFlags.comfyVideoUrl}
          placeholder={
            modelFlags.videoGenProvider === "comfyui"
              ? "http://127.0.0.1:8188"
              : "https://api.x.ai/v1"
          }
          aria-label="Video generation endpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoUrl: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyVideoUrl: e.target.value });
          }}
        />
        <label>
          {modelFlags.videoGenProvider === "comfyui" ? "Default workflow" : "Model"}
        </label>
        {modelFlags.videoGenProvider === "comfyui" ? (
          <select
            value={modelFlags.comfyVideoModel || "minimax-h3"}
            aria-label="Video generation model"
            onChange={(e) => {
              const next = { ...modelFlags, comfyVideoModel: e.target.value };
              setModelFlags(next);
              void saveProfilePatch({ comfyVideoModel: e.target.value });
            }}
          >
            {COMFY_WORKFLOW_PRESETS.filter((p) => p.modality === "video").map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            value={modelFlags.comfyVideoModel}
            placeholder="grok-imagine-video / …"
            aria-label="Video generation model"
            onChange={(e) => {
              const next = { ...modelFlags, comfyVideoModel: e.target.value };
              setModelFlags(next);
              void saveProfilePatch({ comfyVideoModel: e.target.value });
            }}
          />
        )}
        <p style={{ fontSize: "0.85rem", opacity: 0.75, margin: "0.5rem 0 0.25rem" }}>
          MiniMax H3 uses Comfy API partner nodes (no local UNET). Wan fields below are only for the Wan video workflow.
        </p>
        <label>ComfyUI Wan UNET checkpoint</label>
        <input
          value={modelFlags.comfyVideoCheckpoint}
          placeholder="wan2.1_t2v_….safetensors"
          aria-label="Video ComfyUI checkpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoCheckpoint: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyVideoCheckpoint: e.target.value });
          }}
        />
        <label>Reference (I2V) checkpoint</label>
        <input
          value={modelFlags.comfyVideoReferenceCheckpoint}
          placeholder="optional i2v unet"
          aria-label="Video reference checkpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoReferenceCheckpoint: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyVideoReferenceCheckpoint: e.target.value });
          }}
        />
        <label>CLIP</label>
        <input
          value={modelFlags.comfyVideoClip}
          placeholder="umt5_xxl_fp8_e4m3fn_scaled.safetensors"
          aria-label="Video ComfyUI CLIP"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoClip: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyVideoClip: e.target.value });
          }}
        />
        <label>VAE</label>
        <input
          value={modelFlags.comfyVideoVae}
          placeholder="wan_2.1_vae.safetensors"
          aria-label="Video ComfyUI VAE"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoVae: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyVideoVae: e.target.value });
          }}
        />
        <label>CLIP vision (image-to-video)</label>
        <input
          value={modelFlags.comfyVideoClipVision}
          placeholder="clip_vision_h.safetensors"
          aria-label="Video ComfyUI CLIP vision"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoClipVision: e.target.value };
            setModelFlags(next);
            void saveProfilePatch({ comfyVideoClipVision: e.target.value });
          }}
        />
        {modelFlags.videoGenProvider === "comfyui" ? (
          <>
            <label>Custom workflow path (optional)</label>
            <input
              value={modelFlags.comfyVideoWorkflowPath}
              placeholder="C:\path\to\api-format-workflow.json"
              aria-label="Video custom ComfyUI workflow path"
              onChange={(e) => {
                const next = { ...modelFlags, comfyVideoWorkflowPath: e.target.value };
                setModelFlags(next);
                void saveProfilePatch({ comfyVideoWorkflowPath: e.target.value });
              }}
            />
            <p style={{ color: "var(--muted)", fontSize: "0.85rem", margin: "0.25rem 0 0.5rem" }}>
              Export API-format JSON from ComfyUI. When set, overrides the bundled preset.
            </p>
            <label>Node mapping (optional, one per line: key=nodeId)</label>
            <textarea
              rows={3}
              value={modelFlags.comfyVideoNodeMapping}
              placeholder={"prompt=6\nnegative=7\nunet=37"}
              aria-label="Video ComfyUI node mapping"
              onChange={(e) => {
                const next = { ...modelFlags, comfyVideoNodeMapping: e.target.value };
                setModelFlags(next);
              }}
              onBlur={(e) => void saveProfilePatch({ comfyVideoNodeMapping: e.target.value })}
            />
          </>
        ) : null}
        <label>API key {modelFlags.videoGenApiKeySet ? "(saved)" : ""}</label>
        <input
          type="password"
          value={modelFlags.videoGenApiKey}
          placeholder={modelFlags.videoGenApiKeySet ? "•••••••• (leave blank to keep)" : "Optional"}
          aria-label="Video generation API key"
          onChange={(e) => setModelFlags({ ...modelFlags, videoGenApiKey: e.target.value })}
          onBlur={(e) => {
            if (e.target.value.trim()) {
              void saveProfilePatch({ videoGenApiKey: e.target.value.trim() }).then((ok) => {
                if (!ok) return;
                setModelFlags((m) => ({ ...m, videoGenApiKey: "", videoGenApiKeySet: true }));
              });
            }
          }}
        />
        </fieldset>
      </section>

<section className="panel" id="assistant-settings">
        <h2 className="section-title">Assistant &amp; places</h2>
        {(
          [
            ["assistantEnabled", "Assistant enabled"],
            ["assistantSearch", "Library search"],
            ["assistantChat", "Chat"],
            ["assistantImage", "Image generation"],
            ["assistantVideo", "Video generation"],
            ["assistantAutoSpeak", "Speak replies automatically"],
            ["assistantConfirmDestructive", "Confirm library actions"],
            ["assistantToolQuery", "Tool: search library"],
            ["assistantToolDescribe", "Tool: describe and similar"],
            ["assistantToolList", "Tool: list people and locations"],
            ["assistantToolGenerate", "Tool: generate media"],
            ["assistantToolAction", "Tool: organize, duplicates, analysis"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={Boolean(assistantFlags[key])}
              onChange={(e) => {
                const next = { ...assistantFlags, [key]: e.target.checked };
                setAssistantFlags(next);
                void saveProfilePatch({ [key]: e.target.checked });
              }}
            />{" "}
            {label}
          </label>
        ))}
        <label>Nominatim base URL</label>
        <input
          value={assistantFlags.placesNominatimUrl}
          onChange={(e) => {
            const next = { ...assistantFlags, placesNominatimUrl: e.target.value };
            setAssistantFlags(next);
            void saveProfilePatch({ placesNominatimUrl: e.target.value });
          }}
        />
      </section>
            </>
          ) : null}
        </div>
      </div>
    </div>

  );
}
