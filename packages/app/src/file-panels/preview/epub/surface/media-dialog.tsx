// Ported from t3code (MIT), apps/web/src/components/files/EpubMediaDialog.tsx @ 5769aab5. See ../../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- the dialog takes inline styles and renders only while open */
import { useEffect, useId, useRef } from "react";
import { CloseIcon } from "./icons";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface-types";

const localBlob = (src: string | null) => (src?.startsWith("blob:") ? src : undefined);

const FOCUSABLE = "button, [href], input, select, textarea, audio[controls], video[controls]";

// The dialog is a plain element: `<dialog>.showModal()` needs iOS 15.4 and the app supports 15.1.
export function MediaDialog(props: {
  readonly media: HTMLMediaElement;
  readonly labels: EpubSurfaceLabels;
  readonly palette: EpubSurfacePalette;
  readonly onClose: () => void;
}) {
  const media = props.media;
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose.current();
        return;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      opener?.focus();
    };
  }, []);

  // Focus wraps through sentinels around the panel, so Tab first walks the native media controls:
  // inside them `document.activeElement` is still the media element.
  const wrapFocus = (edge: "first" | "last") => {
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    (edge === "first" ? items[0] : items.at(-1))?.focus();
  };

  const src = localBlob(media.getAttribute("src"));
  const sources = Array.from(media.querySelectorAll("source"), (source) => (
    <source
      key={`${source.src}:${source.type}`}
      src={localBlob(source.getAttribute("src"))}
      type={source.type}
    />
  ));
  const tracks = Array.from(media.querySelectorAll("track"), (track) => (
    <track
      key={`${track.src}:${track.kind}:${track.srclang}`}
      src={localBlob(track.getAttribute("src"))}
      kind={track.kind}
      srcLang={track.srclang}
      label={track.label}
      default={track.default}
    />
  ));
  const isVideo = media.localName === "video";
  const title =
    media.title.trim() ||
    media.getAttribute("aria-label")?.trim() ||
    (isVideo ? props.labels.videoPreview : props.labels.audioPreview);
  const { background, border, foreground } = props.palette;
  return (
    <div
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      {/* The scrim is the theme's text colour at half strength, so the app chrome holds no fixed colour. */}
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          background: foreground,
          opacity: 0.5,
          pointerEvents: "none",
        }}
      />
      <span tabIndex={0} data-focus-sentinel="start" onFocus={() => wrapFocus("last")} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          position: "relative",
          zIndex: 1,
          width: "100%",
          maxWidth: 640,
          maxHeight: "100%",
          overflow: "auto",
          border: `1px solid ${border}`,
          borderRadius: 8,
          background,
          color: foreground,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", padding: "12px 16px" }}>
          <h2 id={titleId} style={{ flex: 1, margin: 0, fontSize: 16, fontWeight: 600 }}>
            {title}
          </h2>
          <button
            ref={close}
            type="button"
            aria-label={props.labels.closeMedia}
            onClick={props.onClose}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 44,
              height: 44,
              border: "none",
              borderRadius: 6,
              background: "transparent",
              color: "inherit",
              cursor: "pointer",
            }}
          >
            <CloseIcon />
          </button>
        </div>
        <div style={{ padding: "0 16px 16px" }}>
          {isVideo ? (
            <video
              aria-label={title}
              style={{ width: "100%", maxHeight: "60dvh" }}
              controls
              playsInline
              preload="metadata"
              src={src}
              poster={localBlob(media.getAttribute("poster"))}
              muted={media.muted}
              loop={media.loop}
            >
              {sources}
              {tracks}
            </video>
          ) : (
            <audio
              aria-label={title}
              style={{ width: "100%" }}
              controls
              preload="metadata"
              src={src}
              muted={media.muted}
              loop={media.loop}
            >
              {sources}
              {tracks}
            </audio>
          )}
        </div>
      </div>
      <span tabIndex={0} data-focus-sentinel="end" onFocus={() => wrapFocus("first")} />
    </div>
  );
}
