import { useEffect, useState } from "react";
import type { ProfileSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

export function SettingsPage() {
  const { session, messages, refreshSession, locations } = useApp();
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
    nsfwEnabled: true,
    nsfwThreshold: 0.7,
    videoFaceMode: "poster",
    autoAssignFaces: false,
    hammingThreshold: 8,
  });
  const [modelFlags, setModelFlags] = useState({
    assistantChatUrl: "",
    assistantChatModel: "",
    assistantChatApiKey: "",
    assistantChatApiKeySet: false,
    captionEndpoint: "",
    captionModel: "",
    captionVisionModel: "",
    captionApiKey: "",
    captionApiKeySet: false,
    imageGenProvider: "comfyui" as "comfyui" | "openai" | "xai",
    comfyImageUrl: "",
    comfyImageModel: "",
    comfyImageCheckpoint: "",
    imageGenApiKey: "",
    imageGenApiKeySet: false,
    videoGenProvider: "comfyui" as "comfyui" | "openai" | "xai",
    comfyVideoUrl: "",
    comfyVideoModel: "",
    comfyVideoCheckpoint: "",
    comfyVideoReferenceCheckpoint: "",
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

  useEffect(() => {
    void reload();
    void clientApi
      .profileSettings()
      .then((s) => {
        if (s.theme === "light" || s.theme === "dark" || s.theme === "system") setTheme(s.theme);
        setLibraryFlags({
          hideLiveCompanions: s.hideLiveCompanions !== false,
          scanOnLoad: !!s.scanOnLoad,
          embedOnSave: !!s.embedOnSave,
          writeGps: !!s.writeGps,
          watchEnabled: s.watchEnabled !== false,
        });
        setAiFlags({
          faceTier:
            s.faceTier === "enhanced" || s.faceTier === "cloud" ? s.faceTier : "essential",
          nsfwEnabled: s.nsfwEnabled !== false,
          nsfwThreshold: typeof s.nsfwThreshold === "number" ? s.nsfwThreshold : 0.7,
          videoFaceMode: String(s.videoFaceMode || "poster"),
          autoAssignFaces: !!s.autoAssignFaces,
          hammingThreshold: typeof s.hammingThreshold === "number" ? s.hammingThreshold : 8,
        });
        const asProv = (v: unknown): "comfyui" | "openai" | "xai" =>
          v === "openai" || v === "xai" || v === "comfyui" ? v : "comfyui";
        setModelFlags({
          assistantChatUrl: String(s.assistantChatUrl || ""),
          assistantChatModel: String(s.assistantChatModel || ""),
          assistantChatApiKey: "",
          assistantChatApiKeySet: !!s.assistantChatApiKeySet,
          captionEndpoint: String(s.captionEndpoint || ""),
          captionModel: String(s.captionModel || ""),
          captionVisionModel: String(s.captionVisionModel || ""),
          captionApiKey: "",
          captionApiKeySet: !!s.captionApiKeySet,
          imageGenProvider: asProv(s.imageGenProvider),
          comfyImageUrl: String(s.comfyImageUrl || ""),
          comfyImageModel: String(s.comfyImageModel || ""),
          comfyImageCheckpoint: String(s.comfyImageCheckpoint || ""),
          imageGenApiKey: "",
          imageGenApiKeySet: !!s.imageGenApiKeySet,
          videoGenProvider: asProv(s.videoGenProvider),
          comfyVideoUrl: String(s.comfyVideoUrl || ""),
          comfyVideoModel: String(s.comfyVideoModel || ""),
          comfyVideoCheckpoint: String(s.comfyVideoCheckpoint || ""),
          comfyVideoReferenceCheckpoint: String(s.comfyVideoReferenceCheckpoint || ""),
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
      })
      .catch(() => undefined);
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

  return (
    <div>
      <h1 style={{ fontSize: "1.25rem" }}>{messages.accountAccess}</h1>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Appearance</h2>
        <label>Theme</label>
        <select
          value={theme}
          onChange={(e) => {
            const next = e.target.value as typeof theme;
            setTheme(next);
            void clientApi.saveProfileSettings({ theme: next });
          }}
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Library &amp; files</h2>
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
                void clientApi.saveProfileSettings(next);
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

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Cache</h2>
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

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>AI</h2>
        <label>Face tier</label>
        <select
          value={aiFlags.faceTier}
          onChange={(e) => {
            const next = { ...aiFlags, faceTier: e.target.value as typeof aiFlags.faceTier };
            setAiFlags(next);
            void clientApi.saveProfileSettings(next);
          }}
        >
          <option value="essential">Essential (offline)</option>
          <option value="enhanced">Enhanced</option>
          <option value="cloud">Cloud</option>
        </select>
        <label>
          <input
            type="checkbox"
            checked={aiFlags.nsfwEnabled}
            onChange={(e) => {
              const next = { ...aiFlags, nsfwEnabled: e.target.checked };
              setAiFlags(next);
              void clientApi.saveProfileSettings(next);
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
            void clientApi.saveProfileSettings(next);
          }}
        />
        <label>Video face mode</label>
        <select
          value={aiFlags.videoFaceMode}
          onChange={(e) => {
            const next = { ...aiFlags, videoFaceMode: e.target.value };
            setAiFlags(next);
            void clientApi.saveProfileSettings(next);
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
            void clientApi.saveProfileSettings({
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
              void clientApi.saveProfileSettings(next);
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
            void clientApi.saveProfileSettings(next);
          }}
        />
        <button
          type="button"
          className="btn primary"
          style={{ marginTop: "0.5rem" }}
          onClick={() =>
            void clientApi
              .analyze({
                steps: { faces: true, embeddings: true, tags: true, captions: false },
                nsfw: aiFlags.nsfwEnabled,
                nsfwThreshold: aiFlags.nsfwThreshold,
                faceTier: aiFlags.faceTier,
              })
              .then((r) => setMsg(`Analyze task ${r.task.id}`))
          }
        >
          Run library analysis
        </button>
      </section>

      <section className="panel" id="models-settings" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Models &amp; endpoints</h2>
        <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
          Separate endpoints and models for chat, image analysis, image generation, and video
          generation. API keys are write-only and stored encrypted.
        </p>

        <h3 style={{ fontSize: "0.95rem", marginBottom: "0.35rem" }}>Chat</h3>
        <label>Endpoint URL</label>
        <input
          value={modelFlags.assistantChatUrl}
          placeholder="http://127.0.0.1:11434/v1"
          aria-label="Chat endpoint URL"
          onChange={(e) => {
            const next = { ...modelFlags, assistantChatUrl: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ assistantChatUrl: e.target.value });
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
            void clientApi.saveProfileSettings({ assistantChatModel: e.target.value });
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
              void clientApi.saveProfileSettings({ assistantChatApiKey: e.target.value.trim() }).then(() =>
                setModelFlags((m) => ({ ...m, assistantChatApiKey: "", assistantChatApiKeySet: true })),
              );
            }
          }}
        />

        <h3 style={{ fontSize: "0.95rem", margin: "1rem 0 0.35rem" }}>Image analysis</h3>
        <label>Caption / vision endpoint URL</label>
        <input
          value={modelFlags.captionEndpoint}
          placeholder="http://127.0.0.1:11434/v1"
          aria-label="Image analysis endpoint"
          onChange={(e) => {
            const next = { ...modelFlags, captionEndpoint: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ captionEndpoint: e.target.value });
          }}
        />
        <label>Caption model</label>
        <input
          value={modelFlags.captionModel}
          placeholder="qwen3-vl:8b"
          aria-label="Caption model"
          onChange={(e) => {
            const next = { ...modelFlags, captionModel: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ captionModel: e.target.value });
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
            void clientApi.saveProfileSettings({ captionVisionModel: e.target.value });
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
              void clientApi.saveProfileSettings({ captionApiKey: e.target.value.trim() }).then(() =>
                setModelFlags((m) => ({ ...m, captionApiKey: "", captionApiKeySet: true })),
              );
            }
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
            void clientApi.saveProfileSettings({ imageGenProvider });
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
            void clientApi.saveProfileSettings({ comfyImageUrl: e.target.value });
          }}
        />
        <label>Model</label>
        <input
          value={modelFlags.comfyImageModel}
          placeholder="sdxl / dall-e-3 / …"
          aria-label="Image generation model"
          onChange={(e) => {
            const next = { ...modelFlags, comfyImageModel: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ comfyImageModel: e.target.value });
          }}
        />
        <label>ComfyUI checkpoint</label>
        <input
          value={modelFlags.comfyImageCheckpoint}
          placeholder="model.safetensors"
          aria-label="Image ComfyUI checkpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyImageCheckpoint: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ comfyImageCheckpoint: e.target.value });
          }}
        />
        <label>API key {modelFlags.imageGenApiKeySet ? "(saved)" : ""}</label>
        <input
          type="password"
          value={modelFlags.imageGenApiKey}
          placeholder={modelFlags.imageGenApiKeySet ? "•••••••• (leave blank to keep)" : "Optional"}
          aria-label="Image generation API key"
          onChange={(e) => setModelFlags({ ...modelFlags, imageGenApiKey: e.target.value })}
          onBlur={(e) => {
            if (e.target.value.trim()) {
              void clientApi.saveProfileSettings({ imageGenApiKey: e.target.value.trim() }).then(() =>
                setModelFlags((m) => ({ ...m, imageGenApiKey: "", imageGenApiKeySet: true })),
              );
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
            void clientApi.saveProfileSettings({ videoGenProvider });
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
            void clientApi.saveProfileSettings({ comfyVideoUrl: e.target.value });
          }}
        />
        <label>Model</label>
        <input
          value={modelFlags.comfyVideoModel}
          placeholder="wan / grok-imagine-video / …"
          aria-label="Video generation model"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoModel: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ comfyVideoModel: e.target.value });
          }}
        />
        <label>ComfyUI checkpoint</label>
        <input
          value={modelFlags.comfyVideoCheckpoint}
          placeholder="video checkpoint"
          aria-label="Video ComfyUI checkpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoCheckpoint: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ comfyVideoCheckpoint: e.target.value });
          }}
        />
        <label>Reference checkpoint</label>
        <input
          value={modelFlags.comfyVideoReferenceCheckpoint}
          placeholder="optional"
          aria-label="Video reference checkpoint"
          onChange={(e) => {
            const next = { ...modelFlags, comfyVideoReferenceCheckpoint: e.target.value };
            setModelFlags(next);
            void clientApi.saveProfileSettings({ comfyVideoReferenceCheckpoint: e.target.value });
          }}
        />
        <label>API key {modelFlags.videoGenApiKeySet ? "(saved)" : ""}</label>
        <input
          type="password"
          value={modelFlags.videoGenApiKey}
          placeholder={modelFlags.videoGenApiKeySet ? "•••••••• (leave blank to keep)" : "Optional"}
          aria-label="Video generation API key"
          onChange={(e) => setModelFlags({ ...modelFlags, videoGenApiKey: e.target.value })}
          onBlur={(e) => {
            if (e.target.value.trim()) {
              void clientApi.saveProfileSettings({ videoGenApiKey: e.target.value.trim() }).then(() =>
                setModelFlags((m) => ({ ...m, videoGenApiKey: "", videoGenApiKeySet: true })),
              );
            }
          }}
        />
      </section>

      <section className="panel" id="assistant-settings" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Assistant &amp; places</h2>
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
                void clientApi.saveProfileSettings({ [key]: e.target.checked });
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
            void clientApi.saveProfileSettings({ placesNominatimUrl: e.target.value });
          }}
        />
      </section>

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

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>{messages.knownPasswords}</h2>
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
