// Ported from t3code (MIT), apps/web/src/components/files/EpubNarration.tsx @ 5769aab5. See ../../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- the player and its bar take inline styles and handlers that read the cue state through refs */
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type { EpubNarrationCue } from "../epub-protocol";
import {
  elementById,
  documentView,
  elementRect,
  scrollToElement,
  setClass,
} from "./document-access";
import { HeadphonesIcon, PauseIcon } from "./icons";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface-types";

const ACTIVE_CLASS = "t3-epub-narration-active";

export function Narration(props: {
  readonly cues: readonly EpubNarrationCue[];
  readonly frame: RefObject<HTMLIFrameElement | null>;
  readonly labels: EpubSurfaceLabels;
  readonly palette: EpubSurfacePalette;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const index = useRef(0);
  const request = useRef(0);
  const highlight = useRef<Element | null>(null);

  function mark(cue: EpubNarrationCue | undefined) {
    const doc = props.frame.current?.contentDocument;
    const target = cue?.anchor && doc ? elementById(doc, cue.anchor) : null;
    if (target === highlight.current) return;
    if (highlight.current) setClass(highlight.current, ACTIVE_CLASS, false);
    highlight.current = target ?? null;
    const view = doc ? documentView(doc) : null;
    if (!target || !view) return;
    setClass(target, ACTIVE_CLASS, true);
    const rect = elementRect(target);
    if (rect.top < 0 || rect.bottom > view.innerHeight)
      scrollToElement(target, { block: "nearest", inline: "nearest" });
  }

  function pause() {
    active.current = false;
    request.current++;
    audio.current?.pause();
    setPlaying(false);
  }

  function finish() {
    pause();
    index.current = 0;
    if (audio.current) audio.current.removeAttribute("src");
    mark(undefined);
  }

  function fail() {
    finish();
    setFailed(true);
  }

  function play(cue: EpubNarrationCue, resume: boolean) {
    const player = audio.current;
    if (!player) return;
    const command = ++request.current;
    const sameSource = player.getAttribute("src") === cue.src;
    const reload = sameSource && player.error !== null;
    const start = resume && sameSource ? player.currentTime : cue.begin;
    if (!sameSource) player.src = cue.src;
    else if (reload) player.load();
    if (!resume || !sameSource || reload) player.currentTime = start;
    void player.play().catch(() => {
      if (command !== request.current) return;
      fail();
    });
  }

  function advance() {
    const previous = props.cues[index.current];
    const next = props.cues[++index.current];
    if (!next) return finish();
    const player = audio.current;
    if (
      !player ||
      player.ended ||
      previous?.src !== next.src ||
      previous.end === undefined ||
      Math.abs(next.begin - previous.end) > 0.02
    ) {
      play(next, false);
    }
  }

  function synchronize() {
    const player = audio.current;
    const cue = props.cues[index.current];
    if (!active.current || !player || !cue) return;
    if (!player.seeking && cue.end !== undefined && player.currentTime >= cue.end) {
      advance();
    }
    if (active.current) mark(props.cues[index.current]);
  }

  const synchronizeWhilePlaying = useEffectEvent(synchronize);

  // Cancel narration callbacks when the chapter is replaced.
  useEffect(() => {
    const player = audio.current;
    if (!player) return;
    let timer: number | undefined;
    const stop = () => window.clearInterval(timer);
    const start = () => {
      stop();
      synchronizeWhilePlaying();
      timer = window.setInterval(() => synchronizeWhilePlaying(), 50);
    };
    player.addEventListener("playing", start);
    player.addEventListener("pause", stop);
    return () => {
      active.current = false;
      // These refs hold counters and the highlighted node, which the cleanup must read as they are then.
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      request.current++;
      stop();
      player.removeEventListener("playing", start);
      player.removeEventListener("pause", stop);
      player.pause();
      if (highlight.current) setClass(highlight.current, ACTIVE_CLASS, false);
    };
  }, []);

  const toggle = () => {
    if (active.current) return pause();
    const cue = props.cues[index.current];
    if (!cue) return;
    setFailed(false);
    setPlaying(true);
    active.current = true;
    play(cue, true);
  };

  const { border, foreground } = props.palette;
  return (
    <div
      style={{
        display: "flex",
        flexShrink: 0,
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        minHeight: 44,
        padding: "4px 12px",
        borderBottom: `1px solid ${border}`,
        color: foreground,
      }}
    >
      <button
        type="button"
        onClick={toggle}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          minHeight: 44,
          padding: "0 12px",
          border: `1px solid ${border}`,
          borderRadius: 6,
          background: "transparent",
          color: "inherit",
          font: "inherit",
          cursor: "pointer",
        }}
      >
        {playing ? <PauseIcon /> : <HeadphonesIcon />}
        {playing ? props.labels.pauseNarration : props.labels.readAloud}
      </button>
      {failed ? (
        <span role="status" style={{ fontSize: 12 }}>
          {props.labels.narrationFailed}
        </span>
      ) : null}
      <audio
        ref={audio}
        preload="none"
        onTimeUpdate={synchronize}
        onError={({ currentTarget: player }) => {
          if (!active.current || !player.error) return;
          fail();
        }}
        onEnded={() => {
          if (!active.current || !audio.current?.ended) return;
          advance();
        }}
      />
    </div>
  );
}
