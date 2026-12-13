// Ported from t3code (MIT), apps/web/src/components/files/office/slide-text.ts @ 5769aab5. See ../LICENSE.t3code
// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See ../LICENSE.opencode.
/* oxlint-disable typescript/consistent-type-definitions, eslint/max-nested-callbacks, oxc/no-map-spread -- the slide modules stay line for line with their source */
import { inspectPresentation, type DeckSnapshot } from "@betteroffice/pptx";
import { z } from "zod";

/** A text style a deck draws with. */
export type FontStyle = { readonly bold: boolean; readonly italic: boolean };

/** A family the deck names, with the styles its text asks for. */
export type DeckFamily = { readonly name: string; readonly styles: readonly FontStyle[] };

/** The scripts the bundled Latin faces may lack, which have a bundled fallback face. */
export type FallbackScript = "hebrew" | "arabic" | "cjk-jp" | "cjk-kr" | "cjk-sc";

/** What a deck's text needs from the fonts, and which slides it hides. */
export type DeckText = {
  /** Most important first: the face registered first also draws every family the deck names but nobody found. */
  readonly families: readonly DeckFamily[];
  readonly scripts: readonly FallbackScript[];
  /** One flag per slide, in deck order. */
  readonly hidden: readonly boolean[];
};

const RunStyle = z.object({
  bold: z.boolean().nullish(),
  italic: z.boolean().nullish(),
  fontFamily: z.string().nullish(),
});

const Body = z.object({
  paragraphs: z.array(
    z.object({
      properties: z.object({ defaultRun: RunStyle.nullish() }).nullish(),
      runs: z.array(z.object({ text: z.string(), properties: RunStyle.nullish() })),
    }),
  ),
});
type Body = z.infer<typeof Body>;

type Shape = {
  readonly text?: Body | null | undefined;
  readonly children?: readonly Shape[] | undefined;
  readonly data?: Table | null | undefined;
};

const Table = z.object({
  rows: z.array(z.object({ cells: z.array(z.object({ text: Body.nullish() })) })).optional(),
});
type Table = z.infer<typeof Table>;

/** A slide object: a shape, group, picture or graphic frame. */
const Shape: z.ZodType<Shape> = z.lazy(() =>
  z.object({
    text: Body.nullish(),
    children: z.array(Shape).optional(),
    // A table's cells; other frames, such as charts, carry no rows.
    data: Table.nullish(),
  }),
);

const ThemeFont = z.object({ latin: z.string() });

// The engine's own key for a slide object is `shapes`. A theme or a font scheme may be missing: the deck then
// keeps its hidden flags and takes its families from the runs alone.
const Inspected = z.object({
  slides: z.array(z.object({ hidden: z.boolean().optional(), shapes: z.array(Shape) })),
  layouts: z.array(z.object({ shapes: z.array(Shape) })).optional(),
  masters: z
    .array(
      z.object({
        shapes: z.array(Shape),
        textStyles: z
          .record(z.string(), z.array(z.object({ defaultRun: RunStyle.nullish() })))
          .nullish(),
      }),
    )
    .optional(),
  themes: z
    .array(
      z.object({
        theme: z
          .object({
            fontScheme: z.object({ majorFont: ThemeFont, minorFont: ThemeFont }).nullish(),
          })
          .nullish(),
      }),
    )
    .optional(),
  // The text a chart draws counts toward its scripts: titles, series, categories, axis titles, formats and data labels.
  charts: z.array(z.object({ chart: z.unknown().optional() })).optional(),
});

/** The engine's inspection when it has the shape this file reads, else undefined. */
export function parseInspected(value: unknown) {
  const parsed = Inspected.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

const scriptRanges: readonly (readonly [FallbackScript, RegExp])[] = [
  ["hebrew", /[\u0590-\u05FF\uFB1D-\uFB4F]/u],
  ["arabic", /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u],
  ["cjk-jp", /[\u3040-\u30FF\u31F0-\u31FF\uFF66-\uFF9F]/u],
  ["cjk-kr", /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u],
];

const hanRange = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/u;

function scripts(text: string): FallbackScript[] {
  const found = scriptRanges.flatMap((entry) => (entry[1].test(text) ? [entry[0]] : []));

  // The Japanese and Korean faces also draw the Chinese characters their text mixes in.
  return hanRange.test(text) && !found.some((script) => script.startsWith("cjk-"))
    ? [...found, "cjk-sc"]
    : found;
}

/**
 * Reads the families, styles and scripts a deck's text uses, from its slides, layouts, masters and theme, and the
 * scripts its charts use. When the engine's inspection does not decode, the slides' own runs stand in, without theme
 * fonts, chart text or hidden flags.
 */
export function deckText(bytes: Uint8Array, snapshot: DeckSnapshot): DeckText {
  const inspected = parseInspected(inspectPresentation(withoutMedia(bytes)));

  if (!inspected) return fromSnapshot(snapshot);

  const schemes =
    inspected.themes?.flatMap((theme) =>
      theme.theme?.fontScheme ? [theme.theme.fontScheme] : [],
    ) ?? [];
  const minor = schemes[0]?.minorFont.latin ?? "";

  const shapes = [
    ...inspected.slides.flatMap((slide) => slide.shapes),
    ...(inspected.layouts ?? []).flatMap((layout) => layout.shapes),
    ...(inspected.masters ?? []).flatMap((master) => master.shapes),
  ];

  const defaults = (inspected.masters ?? []).flatMap((master) =>
    Object.values(master.textStyles ?? {}).flatMap((levels) =>
      levels.flatMap((level) => (level.defaultRun ? [{ text: "", style: level.defaultRun }] : [])),
    ),
  );

  return summarize(
    [...shapes.flatMap(shapeRuns), ...defaults].flatMap((run) => {
      const family = run.style?.fontFamily;
      if (!schemes.length || (family && !family.startsWith("+mn") && !family.startsWith("+mj")))
        return [run];
      return schemes.map((scheme) => ({
        ...run,
        style: {
          ...run.style,
          fontFamily: family?.startsWith("+mj") ? scheme.majorFont.latin : scheme.minorFont.latin,
        },
      }));
    }),
    (family) => (family?.startsWith("+") ? "" : (family ?? "")),
    minor,
    inspected.slides.map((slide) => slide.hidden ?? false),
    (inspected.charts ?? []).flatMap((chart) => chartStrings(chart.chart)).join(""),
  );
}

/** A file in the deck's zip package: where its central directory record and its local data sit. */
type Entry = {
  readonly name: string;
  readonly record: number;
  readonly length: number;
  readonly local: number;
};

/**
 * The package without its pictures and media. The inspection reads only the deck's text and styles, but returns every
 * picture as base64, which for a deck of photos costs tens of megabytes of engine memory the worker never gives back.
 * Entries keep their compressed bytes. A package this cannot read, such as a ZIP64 one, stays as it is.
 */
function withoutMedia(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = endOfDirectory(view);

  if (end === undefined) return bytes;

  const count = view.getUint16(end + 10, true);
  const directory = view.getUint32(end + 16, true);

  if (count === 0xffff || directory === 0xffffffff || directory > end) return bytes;

  const entries = readEntries(view, directory, end, count);

  if (!entries || !entries.some((entry) => entry.name.startsWith("ppt/media/"))) return bytes;

  // An entry's local header and data run up to the next entry's, or to the central directory.
  const starts = entries.map((entry) => entry.local).toSorted((left, right) => left - right);

  const kept = entries
    .filter((entry) => !entry.name.startsWith("ppt/media/"))
    .map((entry) => ({
      entry,
      start: entry.local,
      end: starts.find((start) => start > entry.local) ?? directory,
    }));

  // Where each kept entry's local data and directory record land in the new package.
  const locals = offsets(kept.map((part) => part.end - part.start));
  const records = offsets(kept.map((part) => part.entry.length));
  const size = locals.at(-1) ?? 0;
  const directorySize = records.at(-1) ?? 0;
  const out = new Uint8Array(size + directorySize + 22);
  const writer = new DataView(out.buffer);

  kept.forEach((part, index) => {
    const local = locals[index] ?? 0;
    const record = size + (records[index] ?? 0);

    out.set(bytes.subarray(part.start, part.end), local);
    out.set(bytes.subarray(part.entry.record, part.entry.record + part.entry.length), record);
    writer.setUint32(record + 42, local, true);
  });

  const tail = size + directorySize;

  out.set(bytes.subarray(end, end + 22), tail);
  writer.setUint16(tail + 8, kept.length, true);
  writer.setUint16(tail + 10, kept.length, true);
  writer.setUint32(tail + 12, directorySize, true);
  writer.setUint32(tail + 16, size, true);
  writer.setUint16(tail + 20, 0, true);

  return out;
}

/** Where each length starts when they are laid end to end, then where the last ends. */
function offsets(lengths: readonly number[]) {
  return lengths.reduce(
    (list, length) => {
      list.push((list.at(-1) ?? 0) + length);

      return list;
    },
    [0],
  );
}

/** Where the end of central directory record starts, searched back from the end past any comment. */
function endOfDirectory(view: DataView) {
  const last = view.byteLength - 22;
  const first = Math.max(0, last - 0xffff);

  for (let at = last; at >= first; at--) if (view.getUint32(at, true) === 0x06054b50) return at;

  return undefined;
}

/**
 * The central directory's records, from `directory` up to the end record at `end`; undefined when one is malformed: it
 * runs past the directory, or its local header does not sit before it.
 */
function readEntries(view: DataView, directory: number, end: number, count: number) {
  const decoder = new TextDecoder();

  return Array.from({ length: count }).reduce<{ at: number; entries: Entry[] } | undefined>(
    (state) => {
      if (!state || state.at + 46 > end || view.getUint32(state.at, true) !== 0x02014b50)
        return undefined;

      const nameLength = view.getUint16(state.at + 28, true);
      const length =
        46 + nameLength + view.getUint16(state.at + 30, true) + view.getUint16(state.at + 32, true);
      const local = view.getUint32(state.at + 42, true);

      // A local header is 30 bytes before its name and data.
      if (state.at + length > end || local + 30 > directory) return undefined;

      const name = decoder.decode(
        new Uint8Array(view.buffer, view.byteOffset + state.at + 46, nameLength),
      );

      state.entries.push({ name, record: state.at, length, local });

      return { at: state.at + length, entries: state.entries };
    },
    { at: directory, entries: [] },
  )?.entries;
}

type Run = { readonly text: string; readonly style: z.infer<typeof RunStyle> | null | undefined };

function shapeRuns(shape: Shape): Run[] {
  return [
    ...bodyRuns(shape.text),
    ...(shape.data?.rows ?? []).flatMap((row) => row.cells.flatMap((cell) => bodyRuns(cell.text))),
    ...(shape.children ?? []).flatMap(shapeRuns),
  ];
}

function bodyRuns(body: Body | null | undefined): Run[] {
  return (body?.paragraphs ?? []).flatMap((paragraph) =>
    paragraph.runs.map((run) => ({
      text: run.text,
      style: {
        fontFamily: run.properties?.fontFamily ?? paragraph.properties?.defaultRun?.fontFamily,
        bold: run.properties?.bold ?? paragraph.properties?.defaultRun?.bold,
        italic: run.properties?.italic ?? paragraph.properties?.defaultRun?.italic,
      },
    })),
  );
}

function fromSnapshot(snapshot: DeckSnapshot): DeckText {
  const runs = (drawings: DeckSnapshot["slides"][number]["shapes"]): Run[] =>
    drawings.flatMap((drawing) => [
      ...drawing.textStories.flatMap((story) =>
        story.paragraphs.flatMap((paragraph) =>
          paragraph.runs.map((run) => ({ text: run.text, style: run.style })),
        ),
      ),
      ...runs(drawing.children),
    ]);

  return summarize(
    snapshot.slides.flatMap((slide) => runs(slide.shapes)),
    (family) => family ?? "",
    "",
    snapshot.slides.map(() => false),
  );
}

/**
 * Groups runs by the family they resolve to: the theme's body font first, then by how much text each draws. The
 * masters' default runs count too, so a theme font that placeholders inherit without naming it is still found.
 */
function summarize(
  runs: readonly Run[],
  resolve: (family: string | null | undefined) => string,
  theme: string,
  hidden: readonly boolean[],
  chartText = "",
): DeckText {
  const families = new Map<
    string,
    { name: string; weight: number; styles: Map<string, FontStyle> }
  >();
  const body = theme.trim().toLowerCase();
  const text = runs.map((run) => run.text).join("");

  runs.forEach((run) => {
    const name = resolve(run.style?.fontFamily).trim();

    if (!name) return;

    const style = { bold: run.style?.bold ?? false, italic: run.style?.italic ?? false };
    const family = families.get(name.toLowerCase()) ?? {
      name,
      weight: 0,
      styles: new Map<string, FontStyle>(),
    };

    family.weight += run.text.length;
    family.styles.set(`${style.bold}|${style.italic}`, style);
    families.set(name.toLowerCase(), family);
  });

  return {
    families: [...families.entries()]
      .toSorted((left, right) => rank(right, body) - rank(left, body))
      .map((entry) => ({
        name: entry[1].name,
        // Regular first, so a family's first face is the one its unstyled text draws with.
        styles: [...entry[1].styles.values()].toSorted(
          (left, right) => styleRank(left) - styleRank(right),
        ),
      })),
    scripts: scripts(text + chartText),
    hidden,
  };
}

/** Chart fields that name a font or the workbook cells behind a series, which the chart never draws. */
const undrawnChartKeys = new Set(["font", "categoryFormula", "valueFormula"]);

function chartStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(chartStrings);
  if (typeof value !== "object" || value === null) return [];

  return Object.entries(value).flatMap(([key, entry]) =>
    undrawnChartKeys.has(key) ? [] : chartStrings(entry),
  );
}

function rank(entry: readonly [string, { readonly weight: number }], body: string) {
  return entry[0] === body ? Number.POSITIVE_INFINITY : entry[1].weight;
}

function styleRank(style: FontStyle) {
  return (style.bold ? 1 : 0) + (style.italic ? 2 : 0);
}
