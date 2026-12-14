// Ported from t3code (MIT), apps/web/src/components/files/EpubViewer.tsx @ 5769aab5. See ../../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- the frame and its bars take inline styles and handlers that depend on the chapter, and re-render only with it */
import { useEffect, useMemo, useRef, useState } from "react";
import { externalUrl } from "../../office/links";
import type { EpubLocation, EpubPage } from "../epub-protocol";
import {
  addClickListener,
  attributeOf,
  closestLink,
  documentBody,
  documentRoot,
  documentView,
  elementById,
  elementsByName,
  queryAll,
  scrollToElement,
} from "./document-access";
import { epubSource, prepareEpubDocument, releaseLinks } from "./epub-source";
import { MediaDialog } from "./media-dialog";
import { Narration } from "./narration";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface-types";

function goToAnchor(doc: Document, anchor: string | undefined) {
  if (anchor) {
    const target = elementById(doc, anchor) ?? elementsByName(doc, anchor)[0];
    if (target) scrollToElement(target);
  } else documentView(doc)?.scrollTo(0, 0);
}

/**
 * Audio and video with a source of their own or a `source` child. `:has()` needs iOS 15.4, so the
 * filter is plain code.
 */
export function mediaElements(doc: Document): HTMLMediaElement[] {
  return queryAll(doc, "audio,video").filter(
    (element): element is HTMLMediaElement =>
      element.hasAttribute("src") || element.querySelector("source[src]") !== null,
  );
}

export interface ReadingFrameProps {
  readonly page: EpubPage;
  readonly name: string;
  readonly location: EpubLocation;
  readonly zoom: number;
  readonly navigate: (location: EpubLocation) => void;
  readonly openExternal: (url: string) => void;
  readonly labels: EpubSurfaceLabels;
  readonly palette: EpubSurfacePalette;
}

export function ReadingFrame(props: ReadingFrameProps) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const fixed = props.page.fixed;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [media, setMedia] = useState<readonly HTMLMediaElement[]>([]);
  const [openMedia, setOpenMedia] = useState<HTMLMediaElement | null>(null);
  // The `srcDoc` string whose click handler is registered. A page or theme change gives a new
  // string, so the frame is closed to input again until its own `load`.
  const [armed, setArmed] = useState<string | null>(null);

  // Fit the authored viewport to its container as the preview resizes.
  useEffect(() => {
    const element = container.current;
    if (!element || !fixed) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fixed]);
  const scale = fixed
    ? Math.min(size.width / fixed.width, size.height / fixed.height) * props.zoom
    : 1;
  // Change the sandboxed document's reading size without reloading or losing position.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!fixed && doc && documentBody(doc))
      documentRoot(doc).style.setProperty("zoom", String(props.zoom), "important");
  }, [fixed, props.zoom]);
  const anchor = props.location.anchor;
  // A table-of-contents entry can change the anchor within the current document.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (doc && documentBody(doc)) goToAnchor(doc, anchor);
  }, [anchor]);
  const darkPage = props.palette.dark && !props.page.styles?.length && !fixed;
  // The source holds the whole chapter, so it is rebuilt only when the page or the theme changes.
  const srcDoc = useMemo(() => epubSource(props.page, darkPage), [props.page, darkPage]);
  const interactive = armed === srcDoc;
  const { border } = props.palette;
  return (
    <div
      style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, height: "100%" }}
    >
      {props.page.narration?.length && !openMedia ? (
        <Narration
          cues={props.page.narration}
          frame={frame}
          labels={props.labels}
          palette={props.palette}
        />
      ) : null}
      {media.length > 0 ? (
        <div
          style={{
            display: "flex",
            flexShrink: 0,
            gap: 8,
            overflowX: "auto",
            padding: "4px 12px",
            borderBottom: `1px solid ${border}`,
          }}
        >
          {media.map((item, index) => (
            <button
              // The authored media order is fixed within a chapter.
              // oxlint-disable-next-line react/no-array-index-key
              key={`${item.localName}:${index}`}
              type="button"
              onClick={() => {
                for (const element of media) element.pause();
                setOpenMedia(item);
              }}
              style={{
                minHeight: 44,
                padding: "0 12px",
                border: `1px solid ${border}`,
                borderRadius: 6,
                background: "transparent",
                color: props.palette.foreground,
                font: "inherit",
                cursor: "pointer",
              }}
            >
              {item.title.trim() ||
                item.getAttribute("aria-label")?.trim() ||
                (item.localName === "video"
                  ? props.labels.videoPreview
                  : props.labels.audioPreview)}
            </button>
          ))}
        </div>
      ) : null}
      {openMedia ? (
        <MediaDialog
          media={openMedia}
          labels={props.labels}
          palette={props.palette}
          onClose={() => setOpenMedia(null)}
        />
      ) : null}
      <div ref={container} style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <div
          style={
            fixed
              ? {
                  margin: "0 auto",
                  width: fixed.width * scale,
                  height: fixed.height * scale,
                  overflow: "hidden",
                }
              : { width: "100%", height: "100%" }
          }
        >
          <iframe
            ref={frame}
            title={props.name}
            srcDoc={srcDoc}
            sandbox="allow-same-origin"
            inert={!interactive}
            tabIndex={interactive ? undefined : -1}
            style={{
              display: "block",
              border: 0,
              pointerEvents: interactive ? undefined : "none",
              background: darkPage ? undefined : "white",
              ...(fixed
                ? {
                    width: fixed.width,
                    height: fixed.height,
                    transform: `scale(${scale})`,
                    transformOrigin: "top left",
                  }
                : { width: "100%", height: "100%" }),
            }}
            onLoad={(event) => {
              const doc = event.currentTarget.contentDocument;
              if (!doc || !documentBody(doc)) return;
              // The handler comes first, so a later throw cannot leave the frame without it, and
              // the links only get their `href` after it exists.
              addClickListener(doc, (click) => {
                const link = closestLink(click.target);
                if (!link) return;
                click.preventDefault();
                const href = attributeOf(link, "data-epub-external");
                if (href !== null) {
                  const url = externalUrl(href);
                  if (url && click.isTrusted) latest.current.openExternal(url);
                  return;
                }
                const linkIndex = attributeOf(link, "data-epub-index");
                if (linkIndex === null) return;
                const index = Number(linkIndex);
                const target = attributeOf(link, "data-epub-anchor") ?? undefined;
                if (index === latest.current.location.index) goToAnchor(doc, target);
                latest.current.navigate({ index, ...(target ? { anchor: target } : {}) });
              });
              releaseLinks(doc);
              setArmed(srcDoc);
              prepareEpubDocument(doc);
              // WKWebView can only start media from controls in the parent of this sandbox.
              if ("ReactNativeWebView" in window && "webkit" in window) {
                setMedia(mediaElements(doc));
              }
              if (!fixed)
                documentRoot(doc).style.setProperty(
                  "zoom",
                  String(latest.current.zoom),
                  "important",
                );
              goToAnchor(doc, latest.current.location.anchor);
            }}
          />
        </div>
      </div>
    </div>
  );
}
