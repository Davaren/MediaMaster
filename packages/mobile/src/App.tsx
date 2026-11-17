/**
 * Mobile companion shell (spec §20).
 * Includes: device gallery browse, lightbox, reduced editor, duplicates, theme, light assistant.
 * Gated off: organize, repair, phone backup, People.
 */
import { useEffect, useMemo, useState } from "react";
import { MOBILE_ADJUSTMENTS, MOBILE_EDITOR_TOOLS, libraryFilter } from "@mediamaster/shared";
import type { EditDocument } from "@mediamaster/shared";
import { emptyEditDocument } from "@mediamaster/shared";
import { createPhotoLibrary, type PhotoLibrary, type PhotoLibraryItem } from "./photoLibrary.js";
import { findExactDuplicates } from "./duplicates.js";
import {
  readMobileUploadFlags,
  writeMobileUploadFlags,
  type MobileUploadFlags,
} from "./mobileSettings.js";

type DeviceItem = PhotoLibraryItem & { uri: string };

const HIDDEN_ON_MOBILE = ["Organize", "Repair", "Phone backup", "People"];

function loadUploadFlags(): MobileUploadFlags {
  if (typeof localStorage === "undefined") return { autoUpload: false, unmeteredOnly: true };
  return readMobileUploadFlags(localStorage);
}

export function MobileApp() {
  const [photoLibrary] = useState<PhotoLibrary>(() => createPhotoLibrary());
  const [permission, setPermission] = useState(() => photoLibrary.permissionState());
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  const [items, setItems] = useState<DeviceItem[]>([]);
  const [selected, setSelected] = useState<DeviceItem | null>(null);
  const [tab, setTab] = useState<"gallery" | "editor" | "duplicates" | "assistant" | "settings">("gallery");
  const [doc, setDoc] = useState<EditDocument>(emptyEditDocument());
  const [autoUpload, setAutoUpload] = useState(() => loadUploadFlags().autoUpload);
  const [unmeteredOnly, setUnmeteredOnly] = useState(() => loadUploadFlags().unmeteredOnly);
  const [dupMode, setDupMode] = useState<"exact" | "similar">("exact");
  const [dupGroups, setDupGroups] = useState<Array<{ key: string; names: string[] }>>([]);
  const [dupMsg, setDupMsg] = useState<string | null>(null);
  const [assistantQuery, setAssistantQuery] = useState("");
  const [assistantChat, setAssistantChat] = useState<Array<{ role: "user" | "assistant"; text: string }>>([]);
  const [galleryMsg, setGalleryMsg] = useState<string | null>(null);

  const empty = useMemo(() => items.length === 0, [items.length]);

  useEffect(() => {
    if (typeof localStorage === "undefined") return;
    writeMobileUploadFlags({ autoUpload, unmeteredOnly }, localStorage);
  }, [autoUpload, unmeteredOnly]);

  useEffect(() => {
    if (tab !== "gallery" || permission !== "granted") return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await photoLibrary.list();
        const withThumbs: DeviceItem[] = [];
        for (const item of list) {
          const uri = await photoLibrary.getThumbnail(item.id);
          withThumbs.push({ ...item, uri });
        }
        if (!cancelled) setItems(withThumbs);
      } catch (e) {
        if (!cancelled) setGalleryMsg(e instanceof Error ? e.message : "Could not load library");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, permission, photoLibrary]);

  async function requestLibraryAccess() {
    const next = await photoLibrary.requestPermission();
    setPermission(next);
    if (next === "granted") setGalleryMsg(null);
  }

  return (
    <div data-theme={theme === "system" ? undefined : theme} style={{ padding: 16, fontFamily: "system-ui" }}>
      <header style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16, alignItems: "center" }}>
        <strong>MediaMaster</strong>
        <span style={{ fontSize: "0.75rem", color: "#888" }}>Companion</span>
        {(
          [
            ["gallery", "Gallery"],
            ["editor", "Editor"],
            ["duplicates", "Duplicates"],
            ["assistant", "Assistant"],
            ["settings", "Settings"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </header>

      <p style={{ fontSize: "0.8rem", color: "#666" }}>Not available on mobile: {HIDDEN_ON_MOBILE.join(", ")}</p>

      {tab === "gallery" && (
        <section>
          <p>Device photo library. Grant library permission via Capacitor Media plugin when linked.</p>
          {permission === "prompt" ? (
            <button type="button" onClick={() => void requestLibraryAccess()}>
              Allow photo library access
            </button>
          ) : null}
          {permission === "denied" ? (
            <p>
              Photo library access is off. Enable it in system settings, or on Windows set{" "}
              <code>MEDIAMASTER_DEVICE_LIBRARY</code> to a folder of sample images for development.
            </p>
          ) : null}
          {galleryMsg ? <p style={{ color: "#c44" }}>{galleryMsg}</p> : null}
          {permission === "granted" && empty ? <p>No device items indexed yet.</p> : null}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4, marginTop: 8 }}>
            {items.map((it) => (
              <button
                key={it.id}
                type="button"
                style={{ padding: 0, border: "none", background: "none" }}
                onClick={() => setSelected(it)}
              >
                <img src={it.uri} alt={it.name} style={{ width: "100%", aspectRatio: 1, objectFit: "cover" }} />
              </button>
            ))}
          </div>
          {selected ? (
            <h3 style={{ marginTop: 12 }}>
              Viewing {selected.name}{" "}
              <button type="button" onClick={() => setSelected(null)}>
                Close
              </button>
            </h3>
          ) : null}
        </section>
      )}

      {tab === "editor" && (
        <section>
          <p>Reduced editor: {MOBILE_EDITOR_TOOLS.join(", ")}; adjustments {MOBILE_ADJUSTMENTS.join(", ")}.</p>
          <label>Rotate</label>
          <select
            value={doc.rotate}
            onChange={(e) => setDoc({ ...doc, rotate: Number(e.target.value) as EditDocument["rotate"] })}
          >
            {[0, 90, 180, 270].map((n) => (
              <option key={n} value={n}>
                {n}°
              </option>
            ))}
          </select>
          <label>
            <input type="checkbox" checked={doc.flipH} onChange={(e) => setDoc({ ...doc, flipH: e.target.checked })} />{" "}
            Flip H
          </label>
          <label>
            <input type="checkbox" checked={doc.flipV} onChange={(e) => setDoc({ ...doc, flipV: e.target.checked })} />{" "}
            Flip V
          </label>
          {MOBILE_ADJUSTMENTS.map((key) => (
            <div key={key}>
              <label>{key}</label>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={(doc.adjustments as Record<string, number>)[key] ?? 0}
                onChange={(e) =>
                  setDoc({
                    ...doc,
                    adjustments: { ...doc.adjustments, [key]: Number(e.target.value) },
                  })
                }
              />
            </div>
          ))}
        </section>
      )}

      {tab === "duplicates" && (
        <section>
          <p>Exact and similar duplicates within the device library only.</p>
          <select value={dupMode} onChange={(e) => setDupMode(e.target.value as typeof dupMode)}>
            <option value="exact">Exact</option>
            <option value="similar">Similar</option>
          </select>
          <button
            type="button"
            onClick={() => {
              if (dupMode === "similar") {
                setDupMsg(
                  "Similar-photo hashing on device is optional and not enabled (no GPL deps).",
                );
                setDupGroups([]);
                return;
              }
              const groups = findExactDuplicates(items);
              setDupGroups(
                groups.map((g) => ({
                  key: g.key,
                  names: g.items.map((i) => i.name),
                })),
              );
              setDupMsg(
                groups.length
                  ? `Found ${groups.length} exact group${groups.length === 1 ? "" : "s"}`
                  : "No exact duplicates (same name + size)",
              );
            }}
          >
            Scan
          </button>
          {dupMsg ? <p>{dupMsg}</p> : null}
          <ul>
            {dupGroups.map((g) => (
              <li key={g.key}>{g.names.join(", ")}</li>
            ))}
          </ul>
        </section>
      )}

      {tab === "assistant" && (
        <section>
          <h2 style={{ margin: "0 0 8px", fontSize: "1.1rem" }}>Assistant</h2>
          <p style={{ color: "#667", fontSize: "0.85rem" }}>
            Light assistant. Library search is parsed on device; actions that change files stay on the host.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, margin: "12px 0" }}>
            {assistantChat.length === 0 ? (
              <p style={{ color: "#667" }}>Try “photos from last year” or “videos”.</p>
            ) : (
              assistantChat.map((msg, i) => (
                <div
                  key={i}
                  style={{
                    alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
                    maxWidth: "90%",
                    padding: "8px 12px",
                    borderRadius: 12,
                    background: msg.role === "user" ? "#3d8bfd" : "#1a1e28",
                    color: msg.role === "user" ? "#fff" : "#e8eaef",
                  }}
                >
                  {msg.text}
                </div>
              ))
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={assistantQuery}
              onChange={(e) => setAssistantQuery(e.target.value)}
              placeholder="Ask the library…"
              style={{ flex: 1 }}
            />
            <button
              type="button"
              onClick={() => {
                const q = assistantQuery.trim();
                if (!q) return;
                const filter = libraryFilter(q);
                const summary = Object.keys(filter).length
                  ? `Search ready: ${Object.entries(filter)
                      .map(([key, value]) => `${key}=${String(value)}`)
                      .join(", ")}`
                  : "Connect to a MediaMaster host for chat and confirmed library actions.";
                setAssistantChat((chat) => [
                  ...chat,
                  { role: "user", text: q },
                  { role: "assistant", text: summary },
                ]);
                setAssistantQuery("");
              }}
            >
              Send
            </button>
          </div>
        </section>
      )}

      {tab === "settings" && (
        <section>
          <label>
            Theme{" "}
            <select value={theme} onChange={(e) => setTheme(e.target.value as typeof theme)}>
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label>
            <input type="checkbox" checked={autoUpload} onChange={(e) => setAutoUpload(e.target.checked)} /> Auto-upload
            to host
          </label>
          <label>
            <input
              type="checkbox"
              checked={unmeteredOnly}
              disabled={!autoUpload}
              onChange={(e) => setUnmeteredOnly(e.target.checked)}
            />{" "}
            Unmetered network only
          </label>
          <p style={{ fontSize: "0.85rem" }}>Configure host URL in Capacitor build after `npm run build -w @mediamaster/mobile`.</p>
        </section>
      )}
    </div>
  );
}