// Ported from t3code (MIT), apps/web/src/components/files/epubMedia.test.ts @ 5769aab5. See ../LICENSE.t3code
import { expect, it } from "vitest";
import { parseXml } from "../document/document-xml";
import { mediaFragment, ttmlCaptions } from "./epub-media";

it.each([
  ["a later valid time", "clip.wav#t=1&t=2", "#t=2"],
  ["a valid time before an invalid one", "clip.wav#t=2&t=bad", "#t=2"],
])("media fragments use the last valid temporal value: %s", (_, href, fragment) => {
  expect(mediaFragment(href)).toBe(fragment);
});

it("TTML captions show only caption text, not metadata or foreign elements", () => {
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
      <body><div><p begin="1s" end="2s"><ttm:title>Editor note</ttm:title
        ><x:note xmlns:x="urn:example">Cue 7</x:note><span>Door closes</span></p></div></body>
    </tt>
  `);
  expect(ttmlCaptions(captions)).toBe("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nDoor closes\n");
});

it("TTML captions keep the timing of successive spans in one paragraph", () => {
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml">
      <body><div><p begin="1s" end="5s"><span begin="0s" end="2s">First line</span><br/><span
        begin="2s" end="4s">Second line</span></p></div></body>
    </tt>
  `);
  expect(ttmlCaptions(captions)).toBe(
    "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nFirst line\n\n00:00:03.000 --> 00:00:05.000\nSecond line\n",
  );
});

it("TTML captions advance a sequence by the end of an untimed paragraph's spans", () => {
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml">
      <body><div timeContainer="seq"><p> <span end="1s">One</span> </p><p><span
        end="1s">Two</span></p></div></body>
    </tt>
  `);
  expect(ttmlCaptions(captions)).toBe(
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nOne\n\n00:00:01.000 --> 00:00:02.000\nTwo\n",
  );
});

it("TTML captions advance a sequence past a trailing timed whitespace span", () => {
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml">
      <body><div timeContainer="seq"><p><span end="1s">One</span><span begin="1s"
        end="3s"> </span></p><p><span end="1s">Two</span></p></div></body>
    </tt>
  `);
  expect(ttmlCaptions(captions)).toBe(
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nOne\n\n00:00:03.000 --> 00:00:04.000\nTwo\n",
  );
});

it("TTML captions stop before the repeated text of many spans grows past the output limit", () => {
  const spans = Array.from(
    { length: 1000 },
    (_, index) => `<span begin="${index * 2}s" end="${index * 2 + 1}s">a</span>`,
  ).join("");
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml">
      <body><div><p begin="0s" end="2000s">${"b".repeat(100_000)} ${spans}</p></div></body>
    </tt>
  `);
  const output = ttmlCaptions(captions);
  expect(output.startsWith("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n")).toBe(true);
  expect(output.length).toBeLessThanOrEqual(4 * 1024 * 1024 + 16);
});

it("TTML captions keep the last of 1025 short spans in one paragraph", () => {
  const spans = Array.from(
    { length: 1025 },
    (_, index) => `<span begin="${index}s" end="${index + 1}s">w${index}</span>`,
  ).join("");
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml">
      <body><div><p begin="0s" end="1025s">${spans}</p></div></body>
    </tt>
  `);
  const output = ttmlCaptions(captions);
  expect(output).toContain("00:17:04.000 --> 00:17:05.000\nw1024\n");
  expect(output.match(/-->/g)).toHaveLength(1025);
});

it("DFXP captions in the October 2006 namespace convert with their frame rate", () => {
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/2006/10/ttaf1" xmlns:ttp="http://www.w3.org/2006/10/ttaf1#parameter"
      ttp:frameRate="25">
      <body><div><p begin="00:00:01:15" end="00:00:03:00">Stage lights fade in</p></div></body>
    </tt>
  `);
  expect(ttmlCaptions(captions)).toBe(
    "WEBVTT\n\n00:00:01.600 --> 00:00:03.000\nStage lights fade in\n",
  );
});

it.each([
  ["a begin frame past the frame rate", 'ttp:frameRate="25"', 'begin="00:00:01:25" end="2s"'],
  ["the clock time base", 'ttp:timeBase="clock"', 'begin="1s" end="2s"'],
  ["discontinuous SMPTE ticks", 'ttp:timeBase="smpte"', 'begin="10t" end="20t"'],
])("TTML captions skip cues with %s", (_, parameters, timing) => {
  const captions = parseXml(`
    <tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ${parameters}>
      <body><div><p ${timing}>Door closes</p></div></body>
    </tt>
  `);
  expect(ttmlCaptions(captions)).toBe("");
});
