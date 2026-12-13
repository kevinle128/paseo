// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.test.ts @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { openEpub } from "./epub-parse";

describe("openEpub", () => {
  it("keeps an EPUB stylesheet imported with a media type under a linked stylesheet's media", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html><head><link rel="stylesheet" href="book.css" media="screen"/></head><body><p>Text</p></body></html>',
      )
      .file("book.css", '@import url("fonts.css") screen;\nh1{color:blue}')
      .file("fonts.css", '@namespace x "urn:x";x|p{color:red}');
    const page = await (await openEpub(archive)).page(0);
    expect(page.styles).toEqual([
      { css: '@namespace x "urn:x";@media screen{x|p{color:red}}', media: "screen" },
      { css: "\nh1{color:blue}", media: "screen" },
    ]);
  });

  it("preserves EPUB table column and column group spans", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><table><colgroup><col span="2" style="width:100px"/><col style="width:300px"/></colgroup><colgroup span="2"/></table></body></html>',
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.html).toContain(
      '<colgroup><col span="2" style="width:100px"><col style="width:300px"></colgroup><colgroup span="2"></colgroup>',
    );
  });

  it("keeps EPUB table frame and rules", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><table border="1" frame="hsides" rules="groups"><tbody><tr><td>a</td></tr></tbody></table></body></html>',
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.html).toContain('<table border="1" frame="hsides" rules="groups">');
  });

  it("renders only the first supported EPUB switch case or its fallback", async () => {
    const math = "http://www.w3.org/1998/Math/MathML";
    const svg = "http://www.w3.org/2000/svg";
    const ops = "http://www.idpf.org/2007/ops";
    const cml = "http://www.xml-cml.org/schema";
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="${ops}" xmlns:ops="${ops}"><body>
          <epub:switch>
            <epub:case required-namespace="${math}"><math xmlns="${math}"><mi>x</mi></math></epub:case>
            <epub:case required-namespace="${svg}">skip second match</epub:case>
            <epub:default>skip math fallback</epub:default>
          </epub:switch>
          <ops:switch>
            <ops:case required-namespace="${svg}"><svg xmlns="${svg}"><switch><text>SVG switch</text></switch></svg></ops:case>
            <ops:default>skip SVG fallback</ops:default>
          </ops:switch>
          <epub:switch>
            <epub:case required-namespace="${cml}"><cml xmlns="${cml}">skip CML</cml></epub:case>
            <epub:default><span>CML fallback</span></epub:default>
          </epub:switch>
        </body></html>`,
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.html).toContain(`<math xmlns="${math}"><mi>x</mi></math>`);
    expect(page.html).toContain(
      `<svg xmlns="${svg}"><switch><text>SVG switch</text></switch></svg>`,
    );
    expect(page.html).toContain("<span>CML fallback</span>");
    expect(page.html).not.toContain("skip ");
  });

  it("keeps EPUB ruby readings apart from their base text in titles", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
          <li><a href="a.xhtml">第一章 <ruby>漢字<rt>かんじ</rt></ruby>の話</a></li>
          <li><a href="b.xhtml"><ruby><rb>旧</rb><rb>金</rb><rb>山</rb><rtc>San Francisco</rtc></ruby></a></li>
        </ol></nav></body></html>`,
      )
      .file(
        "a.xhtml",
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First.</p></body></html>',
      )
      .file(
        "b.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第二章 <ruby><rb>東京</rb><rtc><rt>とうきょう</rt></rtc></ruby>と<ruby>京都<rp>(</rp><rt>きょうと</rt><rp>)</rp><rtc>Kyoto</rtc></ruby></h1></body></html>`,
      );
    const book = await openEpub(archive);
    expect(book.contents).toEqual([
      { index: 0, title: "第一章 漢字(かんじ)の話" },
      { index: 1, title: "旧金山(San Francisco)" },
    ]);
    expect((await book.page(1)).title).toBe("第二章 東京(とうきょう)と京都(きょうと)(Kyoto)");
  });

  it("names EPUB chapters from only the matching branch of an epub:switch", async () => {
    const math = "http://www.w3.org/1998/Math/MathML";
    const pi = `<epub:switch><epub:case required-namespace="${math}"><math xmlns="${math}"><mi>π</mi></math></epub:case><epub:default>pi</epub:default></epub:switch>`;
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
          <li><a href="a.xhtml">Digits of ${pi}</a></li>
        </ol></nav></body></html>`,
      )
      .file(
        "a.xhtml",
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First.</p></body></html>',
      )
      .file(
        "b.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><h1>Area and ${pi}</h1></body></html>`,
      );
    const book = await openEpub(archive);
    expect(book.contents).toEqual([{ index: 0, title: "Digits of π" }]);
    expect((await book.page(1)).title).toBe("Area and π");
  });

  it("leaves MathML annotations out of EPUB chapter titles", async () => {
    const math = (tex: string, body: string) =>
      `<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics>${body}<annotation encoding="application/x-tex">${tex}</annotation></semantics></math>`;
    const energy = math(
      "E=mc^2",
      "<mrow><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></mrow>",
    );
    const pi = math("\\pi", "<mi>π</mi>");
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
          <li><a href="a.xhtml">Proof of ${energy}</a></li>
        </ol></nav></body></html>`,
      )
      .file(
        "a.xhtml",
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First.</p></body></html>',
      )
      .file(
        "b.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Area and ${pi}</h1></body></html>`,
      );
    const book = await openEpub(archive);
    expect(book.contents).toEqual([{ index: 0, title: "Proof of E=mc2" }]);
    expect((await book.page(1)).title).toBe("Area and π");
  });

  it("names an EPUB chapter from the alt text of an image heading", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
          <item id="img" href="prologue.png" media-type="image/png"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
          <li><a href="a.xhtml">One</a></li>
        </ol></nav></body></html>`,
      )
      .file("a.xhtml", "<html><body><p>First.</p></body></html>")
      .file(
        "b.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml"><head><title></title></head><body>
          <h1><img src="prologue.png" alt="Prologue"/></h1><p>It began at night.</p>
        </body></html>`,
      );
    const book = await openEpub(archive);
    // The chapter picker reads these three in order: the chapter's contents title, the page title
    // of the open chapter, then "Chapter N". The second chapter is missing from the contents.
    expect(book.contents).toEqual([{ index: 0, title: "One" }]);
    expect(book.chapters[1]?.title).toBeUndefined();
    expect((await book.page(1)).title).toBe("Prologue");
  });

  it("keeps a line break in an EPUB contents label as a space", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
          <li><a href="a.xhtml">Chapter One<br/>The Beginning</a></li>
        </ol></nav></body></html>`,
      )
      .file("a.xhtml", "<html><body><p>First.</p></body></html>")
      .file("b.xhtml", "<html><body><h1>Chapter Two<br/>The Storm</h1></body></html>");
    const book = await openEpub(archive);
    expect(book.contents).toEqual([{ index: 0, title: "Chapter One The Beginning" }]);
    expect(book.chapters[0]?.title).toBe("Chapter One The Beginning");
    expect((await book.page(1)).title).toBe("Chapter Two The Storm");
  });

  it("cuts long EPUB titles before a flag or joined emoji that crosses the limit", async () => {
    const flagged = `${"a".repeat(118)}🇯🇵 tail`;
    const family = `${"b".repeat(117)}👨‍👩‍👧 tail`;
    const prepended = `${"c".repeat(119)}\u06001 tail`;
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
          <li><a href="a.xhtml">${flagged}</a></li>
          <li><a href="b.xhtml">${prepended}</a></li>
        </ol></nav></body></html>`,
      )
      .file("a.xhtml", "<html><body><p>First.</p></body></html>")
      .file("b.xhtml", `<html><body><h1>${family}</h1></body></html>`);
    const book = await openEpub(archive);
    expect(book.contents).toEqual([
      { index: 0, title: "a".repeat(118) },
      { index: 1, title: "c".repeat(119) },
    ]);
    expect((await book.page(1)).title).toBe("b".repeat(117));
  });

  it("applies an EPUB stylesheet imported with a supports() condition", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html><head><link rel="stylesheet" href="book.css"/></head><body><p>Text</p></body></html>',
      )
      .file("book.css", '@import "grid.css" supports(display: grid) screen;')
      .file("grid.css", '@import "print.css" supports(not (display: flex)) print;p{display:grid}')
      .file("print.css", "p{color:black}");
    const page = await (await openEpub(archive)).page(0);
    expect(page.styles).toEqual([
      {
        css: "@supports (display: grid){@supports (not (display: flex)){@media print{p{color:black}}}}",
        media: "screen",
      },
      { css: "@supports (display: grid){p{display:grid}}", media: "screen" },
    ]);
  });

  it("applies an EPUB stylesheet imported into a cascade layer", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html><head><link rel="stylesheet" href="book.css"/></head><body><p>Text</p></body></html>',
      )
      .file(
        "book.css",
        '@layer grid, base;\n@import "base.css" layer(base);\n@import "grid.css" layer supports(display: grid) screen;\n@import url("base.css")layer(base)screen;\n@import "base.css" layer(grid)supports(display: grid);\n@import "base.css" layer(wide)(min-width: 1px);',
      )
      .file("base.css", "p{color:navy}")
      .file("grid.css", '@layer/* ; { */cell;@import "cell.css" print;p{display:grid}')
      .file("cell.css", "p{margin:0}");
    const page = await (await openEpub(archive)).page(0);
    expect(page.styles).toEqual([
      { css: "@layer grid, base;", media: "" },
      { css: "@layer base{p{color:navy}}", media: "" },
      {
        css: "@supports (display: grid){@layer --t3-epub-anonymous-0{@layer/* ; { */cell;}}",
        media: "screen",
      },
      {
        css: "@supports (display: grid){@layer --t3-epub-anonymous-0{@media print{p{margin:0}}}}",
        media: "screen",
      },
      {
        css: "@supports (display: grid){@layer --t3-epub-anonymous-0{p{display:grid}}}",
        media: "screen",
      },
      { css: "@layer base{p{color:navy}}", media: "screen" },
      { css: "@supports (display: grid){@layer grid{p{color:navy}}}", media: "" },
      { css: "@layer wide{p{color:navy}}", media: "(min-width: 1px)" },
    ]);
  });

  it("reads EPUB stylesheets with many comments before a malformed @namespace without backtracking", async () => {
    const css = `@namespace x "urn:x";${"/* a */ ".repeat(3000)}@namespace`;
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html><head><link rel="stylesheet" href="book.css"/></head><body><p>Text</p></body></html>',
      )
      .file("book.css", css);
    const page = await (await openEpub(archive)).page(0);
    expect(page.styles).toEqual([{ css, media: "" }]);
  });

  it("keeps EPUB data URL images and fonts that declare MIME parameters", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html><head><link rel="stylesheet" href="book.css"/></head><body><img alt="Kept" src="data:image/png;charset=utf-8;base64,${png}"/><img alt="Not base64" src="data:image/png;charset=utf-8,${png}"/><img alt="SVG" src="data:image/svg+xml;charset=utf-8;base64,PHN2Zz4="/></body></html>`,
      )
      .file(
        "book.css",
        '@font-face{src:url("data:font/woff2;charset=utf-8;base64,d09GMgAAAAAAAAAA")}',
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.assets).toHaveLength(1);
    expect(page.html).toContain(`alt="Kept" src="${page.assets[0]}"`);
    expect(page.html).toContain("Not base64SVG");
    expect(page.styles).toEqual([
      { css: '@font-face{src:url("data:font/woff2;base64,d09GMgAAAAAAAAAA")}', media: "" },
    ]);
    URL.revokeObjectURL(page.assets[0]!);
  });

  it("keeps an EPUB video poster given as a data URL", async () => {
    const jpeg = Buffer.from(
      "ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffd9",
      "hex",
    ).toString("base64");
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file("clip.mp4", new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]))
      .file(
        "one.xhtml",
        `<html><body><video src="clip.mp4" poster="data:image/jpeg;base64,${jpeg}"></video></body></html>`,
      );
    const page = await (await openEpub(archive)).page(0);
    const poster = /poster="([^"]+)"/.exec(page.html)?.[1];
    expect(poster).toBeDefined();
    expect(page.assets).toContain(poster);
    for (const url of page.assets) URL.revokeObjectURL(url);
  });

  it("shows an EPUB object image given as a data URL", async () => {
    const jpeg = Buffer.from(
      "ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffd9",
      "hex",
    ).toString("base64");
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html><body><object data="data:image/jpeg;base64,${jpeg}" type="image/jpeg">Map</object></body></html>`,
      );
    const page = await (await openEpub(archive)).page(0);
    const src = /<img[^>]* src="([^"]+)"/.exec(page.html)?.[1];
    expect(src).toBeDefined();
    expect(page.assets).toContain(src);
    expect(page.html).toContain('alt="Map"');
    for (const url of page.assets) URL.revokeObjectURL(url);
  });

  it("keeps EPUB audio and video sources given as data URLs", async () => {
    const wav = Buffer.from("524946462400000057415645", "hex").toString("base64");
    const mp4 = Buffer.from("000000106674797069736f6d00000000", "hex").toString("base64");
    const m4a = Buffer.from("00000010667479704d34412000000000", "hex").toString("base64");
    const ogg = Buffer.from("4f67675300020000", "hex").toString("base64");
    const webm = Buffer.from("1a45dfa39f42868101", "hex").toString("base64");
    const mp3 = Buffer.from("49443303000000000000", "hex").toString("base64");
    const mp3Frame = Buffer.from("fffb9000", "hex").toString("base64");
    const webp = Buffer.from("524946462400000057454250", "hex").toString("base64");
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html><body>
          <audio id="direct" src="data:audio/wav;base64,${wav}"></audio>
          <audio id="source"><source src="data:audio/x-wav;base64,${wav}" type="audio/wave"/><source src='data:audio/ogg; codecs="opus";base64,${ogg}'/><source src="data:audio/webm;base64,${webm}"/><source src="data:audio/mp3;base64,${mp3}"/><source src="data:audio/mpeg;base64,${mp3Frame}"/><source src="data:audio/x-m4a;base64,${m4a}"/><source src="data:audio/wav;base64,${webp}"/><source src="data:audio/wav;base64,${mp4}"/><source src="data:text/html;base64,PGI+eDwvYj4="/><source src="data:audio/wav,RIFF0000WAVE"/></audio>
          <video id="clip" src="data:video/mp4;codecs=avc1.42E01E%2Cmp4a.40.2;base64,${mp4}"><source src="data:video/webm;base64,${webm}"/></video>
        </body></html>`,
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.assets).toHaveLength(9);
    expect(page.html).toContain(`<audio id="direct" src="${page.assets[0]}" controls></audio>`);
    expect(page.html).toContain(`<source type="audio/wav" src="${page.assets[1]}">`);
    expect(page.html).toContain(
      `<video id="clip" src="${page.assets[7]}" controls playsinline><source src="${page.assets[8]}"></video>`,
    );
    expect(page.html.match(/<source\b/g)).toHaveLength(7);
    const types = await Promise.all(
      page.assets.map(async (url) => (await fetch(url)).headers.get("Content-Type")),
    );
    expect(types).toEqual([
      "audio/wav",
      "audio/wav",
      "audio/ogg",
      "audio/webm",
      "audio/mpeg",
      "audio/mpeg",
      "audio/mp4",
      "video/mp4",
      "video/webm",
    ]);
    for (const url of page.assets) URL.revokeObjectURL(url);
  });

  it("keeps EPUB data URL images declared as image/jpg", async () => {
    const jpeg = Buffer.from(
      "ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffd9",
      "hex",
    ).toString("base64");
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html><body><img alt="Photo" src="data:image/jpg;base64,${jpeg}"/></body></html>`,
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.assets).toHaveLength(1);
    expect(page.html).toContain(`alt="Photo" src="${page.assets[0]}"`);
    URL.revokeObjectURL(page.assets[0]!);
  });

  it("opens a spine image chapter whose manifest type is image/jpg", async () => {
    const jpeg = Buffer.from(
      "ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffd9",
      "hex",
    );
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="page" href="page.jpg" media-type="image/jpg"/></manifest><spine><itemref idref="page"/></spine></package>',
      )
      .file("page.jpg", jpeg);
    const page = await (await openEpub(archive)).page(0);
    expect(page.imagePage).toBe(true);
    expect(page.html).toBe(`<img src="${page.assets[0]}" alt="">`);
    expect(page.fixed).toEqual({ width: 1, height: 1 });
    URL.revokeObjectURL(page.assets[0]!);
  });

  it("renders image/jpg manifest resources without extensions and matching objects", async () => {
    const jpeg = Buffer.from(
      "ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffd9",
      "hex",
    );
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/><item id="cover" href="cover" media-type="image/jpg"/><item id="banner" href="banner.jpg" media-type="image/jpg"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html><body><img alt="Cover" src="cover"/><object data="banner.jpg" type="image/jpg">Fallback</object></body></html>',
      )
      .file("cover", jpeg)
      .file("banner.jpg", jpeg);
    const page = await (await openEpub(archive)).page(0);
    expect(page.assets).toHaveLength(2);
    expect(page.html).toContain(`alt="Cover" src="${page.assets[0]}"`);
    expect(page.html).toContain(`alt="Fallback" src="${page.assets[1]}"`);
    expect(page.html).not.toContain(">Fallback<");
    for (const url of page.assets) URL.revokeObjectURL(url);
  });

  it("keeps EPUB data URL fonts declared with legacy font types", async () => {
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        '<html><head><link rel="stylesheet" href="book.css"/></head><body><p>Text</p></body></html>',
      )
      .file(
        "book.css",
        '@font-face{src:url("data:application/x-font-woff;charset=utf-8;base64,d09GRgAAAAAAAAAA"),url("data:font/truetype;charset=utf-8;base64,AAEAAAAAAAAAAAAA"),url("data:font/opentype;base64,T1RUTwAAAAAAAAAA")}',
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.styles).toEqual([
      {
        css: '@font-face{src:url("data:font/woff;base64,d09GRgAAAAAAAAAA"),url("data:font/ttf;base64,AAEAAAAAAAAAAAAA"),url("data:font/otf;base64,T1RUTwAAAAAAAAAA")}',
        media: "",
      },
    ]);
  });

  it("keeps EPUB data URL fonts and images labelled application/octet-stream", async () => {
    // Fontello's embedded CSS labels its icon font this way; browsers sniff generic data URLs.
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html><head><link rel="stylesheet" href="book.css"/></head><body><img alt="Kept" src="data:application/octet-stream;base64,${png}"/></body></html>`,
      )
      .file(
        "book.css",
        "@font-face{src:url('data:application/octet-stream;base64,d09GRgAAAAAAAAAA') format('woff')}",
      );
    const page = await (await openEpub(archive)).page(0);
    expect(page.assets).toHaveLength(1);
    expect(page.html).toContain(`alt="Kept" src="${page.assets[0]}"`);
    expect(page.styles).toEqual([
      {
        css: "@font-face{src:url(\"data:font/woff;base64,d09GRgAAAAAAAAAA\") format('woff')}",
        media: "",
      },
    ]);
    URL.revokeObjectURL(page.assets[0]!);
  });

  it("reads EPUB chapters in spine order and removes active and remote content", async () => {
    const reversedList = '<ol reversed="reversed"><li>First</li><li>Second</li><li>Third</li></ol>';
    const metadata = Buffer.alloc(65_537);
    metadata.set([0xff, 0xe2, 0xff, 0xff]);
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      ...Array.from({ length: 5 }, () => metadata),
      Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 35, 0, 33]),
    ]);
    const archive = new JSZip()
      .file("Book/logo.jpg", jpeg)
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="Book/book.opf"/></rootfiles></container>',
      )
      .file(
        "Book/book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/><item id="b" href="two&amp;&#x26;&#38;.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
      )
      .file(
        "Book/one.xhtml",
        `<html><head><title>${"a".repeat(119)}🚀</title></head><body><h1>First chapter</h1>${reversedList}<img src="cover.png" alt="Cover"/><img src="logo.jpg" alt="Logo"/><img src="https://example.com/tracker.png"/><script>alert(1)</script><style>@import "https://example.com/style.css";</style></body></html>`,
      )
      .file(
        "Book/two&&&.xhtml",
        '<?xml-stylesheet href="a<b.css"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html><head><title>Second</title></head><body><h1>Second chapter</h1><p>A&nbsp;B &copy; &mdash; &NotEqualTilde; &amp;lt;</p><p>Run <tt>make install</tt> with <acronym title="GNU Compiler Collection">GCC</acronym>.</p><center><p>Archive <strike>draft</strike> edition</p></center><pre><![CDATA[Use &amp; and &lt; literally]]></pre><pre><![CDATA[<!DOCTYPE html><!ENTITY author "Ada">]]></pre><!-- <!ENTITY note "x"> --><img src="cover.png" alt="&lt; &copy; &NotEqualTilde;"/></body></html>',
      )
      .file(
        "Book/cover.png",
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
          "base64",
        ),
      );
    const book = await openEpub(archive);
    const first = await book.page(0);
    const second = await book.page(1);
    expect([first.title, second.title]).toEqual(["Second", "a".repeat(119)]);
    expect(first.html).toContain("A\u00a0B © — ≂̸ &amp;lt;");
    expect(first.html).toContain(
      '<p>Run <tt>make install</tt> with <acronym title="GNU Compiler Collection">GCC</acronym>.</p>',
    );
    expect(first.html).toContain("<center><p>Archive <strike>draft</strike> edition</p></center>");
    expect(first.html).toContain("<pre>Use &amp;amp; and &amp;lt; literally</pre>");
    expect(first.html).toContain(
      "<pre>&lt;!DOCTYPE html&gt;&lt;!ENTITY author &quot;Ada&quot;&gt;</pre>",
    );
    expect(first.html).toContain('alt="&lt; © ≂̸"');
    expect(second.html).toContain(reversedList);
    expect(second.html).toContain(`src="${second.assets[0]}"`);
    expect(second.html).toContain(`alt="Logo" src="${second.assets[1]}"`);
    const image = await fetch(second.assets[0]!);
    expect(image.headers.get("Content-Type")).toBe("image/png");
    for (const url of [...first.assets, ...second.assets]) URL.revokeObjectURL(url);
    expect(second.html).not.toMatch(/https:|script|alert/);
  });

  const bookWith = (type: string, name: string, content: string) =>
    new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest><item id="a" href="${name}" media-type="${type}"/></manifest><spine><itemref idref="a"/></spine></package>`,
      )
      .file(name, content);

  it("fails an image chapter whose SVG markup is not well formed", async () => {
    const archive = bookWith(
      "image/svg+xml",
      "one.svg",
      '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>',
    );
    await expect((await openEpub(archive)).page(0)).rejects.toMatchObject({ code: "xmlInvalid" });
  });

  it("recovers a chapter whose XHTML markup is not well formed", async () => {
    const archive = bookWith(
      "application/xhtml+xml",
      "one.xhtml",
      '<html><body><p onclick="alert(1)">Open <b>tag</p><script>alert(2)</script><iframe src="x.html"></iframe></body></html>',
    );
    const page = await (await openEpub(archive)).page(0);
    expect(page.html).toContain("Open <b>tag</b>");
    expect(page.html).not.toMatch(/onclick|<script|alert|<iframe/i);
  });

  const styledBook = (css: Record<string, string>) => {
    const archive = bookWith(
      "application/xhtml+xml",
      "one.xhtml",
      '<html><head><link rel="stylesheet" href="book.css"/></head><body><p>Text</p></body></html>',
    );
    for (const [name, content] of Object.entries(css)) archive.file(name, content);
    return archive;
  };

  it("resolves a minified EPUB @import with no space before its URL", async () => {
    const archive = styledBook({
      "book.css": "@import\"a.css\";@import'b.css';p{color:blue}",
      "a.css": "h1{color:red}",
      "b.css": "h2{color:green}",
    });
    const page = await (await openEpub(archive)).page(0);
    expect(page.styles).toEqual([
      { css: "h1{color:red}", media: "" },
      { css: "h2{color:green}", media: "" },
      { css: "p{color:blue}", media: "" },
    ]);
  });

  it("reads EPUB stylesheets with many unterminated comments in linear time", async () => {
    const css = `p{color:red}${"/* ".repeat(200_000)}`;
    const archive = styledBook({ "book.css": css });
    const started = performance.now();
    const page = await (await openEpub(archive)).page(0);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(page.styles).toEqual([{ css, media: "" }]);
  });

  it("stops decoding imported EPUB stylesheets once the style budget is spent", async () => {
    const archive = styledBook({
      "book.css": '@import "big.css";'.repeat(50),
      "big.css": `p{color:red}${" ".repeat(1024 * 1024)}`,
    });
    const big = archive.file("big.css")!;
    const decode = vi.spyOn(big, "async");
    await (await openEpub(archive)).page(0);
    expect(decode).toHaveBeenCalledTimes(1);
  });
});
