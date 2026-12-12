import { describe, expect, it } from "vitest";
import { prepareVideoFirstFrame, type FirstFrameTarget } from "./first-frame";

function freshVideo(overrides: Partial<FirstFrameTarget> = {}): FirstFrameTarget & {
  seeks: number[];
} {
  const seeks: number[] = [];
  let time = 0;
  const video = {
    autoplay: false,
    paused: true,
    seeking: false,
    duration: 1,
    readyState: 1,
    played: { length: 0 },
    src: "blob:http://localhost/abc",
    seeks,
    get currentTime() {
      return time;
    },
    set currentTime(value: number) {
      seeks.push(value);
      time = value;
    },
    ...overrides,
  };
  return video;
}

describe("prepareVideoFirstFrame", () => {
  it("seeks to 0 for a fresh paused element", () => {
    const video = freshVideo();
    prepareVideoFirstFrame(video);
    expect(video.seeks).toEqual([0]);
  });

  it.each<[string, Partial<FirstFrameTarget>]>([
    ["autoplay", { autoplay: true }],
    ["playing", { paused: false }],
    ["seeking", { seeking: true }],
    ["played before", { played: { length: 1 } }],
    ["has current data", { readyState: 2 }],
    ["duration NaN", { duration: Number.NaN }],
    ["duration Infinity", { duration: Number.POSITIVE_INFINITY }],
    ["duration 0", { duration: 0 }],
    ["time fragment", { src: "blob:http://localhost/abc#t=2" }],
  ])("does nothing when %s", (_name, overrides) => {
    const video = freshVideo(overrides);
    prepareVideoFirstFrame(video);
    expect(video.seeks).toEqual([]);
  });

  it("does nothing when the element is past time 0", () => {
    const video = freshVideo();
    video.currentTime = 1;
    video.seeks.length = 0;
    prepareVideoFirstFrame(video);
    expect(video.seeks).toEqual([]);
  });

  it("does not throw when the seek is rejected", () => {
    const video = {
      ...freshVideo(),
      get currentTime() {
        return 0;
      },
      set currentTime(_value: number) {
        throw new Error("rejected");
      },
    };
    expect(() => prepareVideoFirstFrame(video)).not.toThrow();
  });
});
