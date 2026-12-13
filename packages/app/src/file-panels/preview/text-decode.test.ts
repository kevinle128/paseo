// Ported from t3code (MIT), packages/shared/src/filePreview.test.ts, apps/web/src/components/files/fullFileText.test.ts @ 5769aab5. See ./LICENSE.t3code
import { describe, expect, it } from "vitest";
import { decodeFileText } from "./text-decode";
import { decodeUtf8Strict as decodeUtf8StrictBuiltin } from "./text-decode-utf8.native";
import { decodeUtf8Strict as decodeUtf8StrictDecoder } from "./text-decode-utf8";

const GBK_SOURCE = new Uint8Array([
  0x2f, 0x2f, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 0xd7, 0xa2, 0xca, 0xcd, 0x0a, 0x69, 0x6e, 0x74, 0x20,
  0x61, 0x20, 0x3d, 0x20, 0x31, 0x3b, 0x0a,
]);
// "배정번호,건조 1존 OP\n102410,75.6648\n" encoded as CP949
const CP949 = new Uint8Array([
  0xb9, 0xe8, 0xc1, 0xa4, 0xb9, 0xf8, 0xc8, 0xa3, 0x2c, 0xb0, 0xc7, 0xc1, 0xb6, 0x20, 0x31, 0xc1,
  0xb8, 0x20, 0x4f, 0x50, 0x0a, 0x31, 0x30, 0x32, 0x34, 0x31, 0x30, 0x2c, 0x37, 0x35, 0x2e, 0x36,
  0x36, 0x34, 0x38, 0x0a,
]);

function strictText(bytes: Uint8Array): string {
  const decoded = decodeFileText(bytes, { strict: true });
  if (!decoded.ok) throw new Error(decoded.reason);
  return decoded.text;
}

describe("legacy encoding detection", () => {
  it("decodes GBK, even when every byte pair is also a Hangul syllable", () => {
    expect(strictText(GBK_SOURCE)).toBe("// 中文注释\nint a = 1;\n");
    const hello = [0xc4, 0xe3, 0xba, 0xc3];
    expect(strictText(new Uint8Array(hello))).toBe("你好");
    expect(strictText(new Uint8Array([...hello, ...hello, ...hello, ...hello]))).toBe(
      "你好你好你好你好",
    );
  });

  it("does not show a CP949/EUC-KR file as GB18030 Chinese mojibake", () => {
    expect(strictText(CP949)).toBe("배정번호,건조 1존 OP\n102410,75.6648\n");
    expect(strictText(CP949.subarray(4, 21))).toBe("번호,건조 1존 OP\n");
    expect(strictText(CP949.subarray(0, 8))).toBe("배정번호");
    // Common Korean words whose syllables alone must not read as Chinese.
    for (const [text, bytes] of [
      ["안녕하세요", [0xbe, 0xc8, 0xb3, 0xe7, 0xc7, 0xcf, 0xbc, 0xbc, 0xbf, 0xe4]],
      ["괜찮습니다", [0xb1, 0xa6, 0xc2, 0xfa, 0xbd, 0xc0, 0xb4, 0xcf, 0xb4, 0xd9]],
      ["쉽습니다", [0xbd, 0xb1, 0xbd, 0xc0, 0xb4, 0xcf, 0xb4, 0xd9]],
    ] as const) {
      expect(strictText(new Uint8Array(bytes))).toBe(text);
    }
  });

  it("still prefers UTF-8 when the bytes are valid UTF-8", () => {
    expect(strictText(new TextEncoder().encode("// 中文注释\n"))).toBe("// 中文注释\n");
  });
});

describe("decodeFileText", () => {
  it("reads GBK whole, and other text that is not UTF-8 as before", () => {
    expect(decodeFileText(Uint8Array.from([0x41, 0xd6, 0xd0, 0xce, 0xc4, 0x0a]))).toEqual({
      ok: true,
      text: "A中文\n",
    });
    expect(decodeFileText(Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x78]))).toEqual({
      ok: true,
      text: "caf� x",
    });
  });

  it("keeps valid UTF-8 around a stray byte instead of switching to GB18030", () => {
    const bytes = Uint8Array.from([
      ...new TextEncoder().encode("log \u00e9t\u00e9 \u00e9"),
      0xe9,
      0x78,
      0x0a,
    ]);
    expect(decodeFileText(bytes)).toEqual({ ok: true, text: "log \u00e9t\u00e9 \u00e9\ufffdx\n" });
  });

  it("keeps GBK after an ASCII prefix when its pairs happen to form a few UTF-8 characters", () => {
    // "系统提示" in GBK reads as UTF-8 "ϵͳ��ʾ": three valid characters and two replacements.
    const gbk = [0xcf, 0xb5, 0xcd, 0xb3, 0xcc, 0xe1, 0xca, 0xbe];
    const bytes = Uint8Array.from([...new TextEncoder().encode("[info] "), ...gbk, 0x0a]);
    expect(decodeFileText(bytes)).toEqual({ ok: true, text: "[info] 系统提示\n" });
  });

  it("strict decoding refuses control-heavy bytes the daemon calls binary", () => {
    const control = Uint8Array.from([0x01, 0x02, 0x41, 0x01, 0x02, 0x42, 0x01, 0x02, 0x0a]);
    expect(decodeFileText(control, { strict: true })).toEqual({ ok: false, reason: "binary" });
    const tabs = Uint8Array.from([0x41, 0x09, 0x42, 0x0d, 0x0a, 0x09, 0x09, 0x43, 0x0a]);
    expect(decodeFileText(tabs, { strict: true })).toEqual({ ok: true, text: "A\tB\r\n\t\tC\n" });
  });

  it("strict decoding refuses a binary file and text in no supported encoding", () => {
    const utf16 = Uint8Array.from([0x68, 0, 0x65, 0, 0x6c, 0, 0x6c, 0, 0x6f, 0]);
    expect(decodeFileText(utf16, { strict: true })).toEqual({ ok: false, reason: "binary" });
    const latin1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x78]);
    expect(decodeFileText(latin1, { strict: true })).toEqual({ ok: false, reason: "notText" });
    expect(decodeFileText(GBK_SOURCE, { strict: true })).toEqual({
      ok: true,
      text: "// 中文注释\nint a = 1;\n",
    });
    expect(decodeFileText(CP949.subarray(0, 7), { strict: true, truncated: true })).toEqual({
      ok: true,
      text: "배정번",
    });
  });
});

describe("decodeUtf8Strict", () => {
  const decoders = [
    ["TextDecoder", decodeUtf8StrictDecoder],
    ["string builtins", decodeUtf8StrictBuiltin],
  ] as const;

  it.each(decoders)("%s drops only a valid split tail and refuses malformed bytes", (_, decode) => {
    const han = new TextEncoder().encode("a中");
    expect(decode(han.subarray(0, 3), true)).toBe("a");
    expect(decode(han.subarray(0, 3), false)).toBeNull();
    expect(decode(han, false)).toBe("a中");
    expect(decode(Uint8Array.of(0xff), false)).toBeNull();
    expect(decode(Uint8Array.of(0xef, 0xbb, 0xbf, 0x78), false)).toBe("x");
    expect(decode(new TextEncoder().encode("😀").subarray(0, 2), true)).toBe("");
    // 80 cannot follow E0, so the tail is malformed, not incomplete.
    expect(decode(Uint8Array.of(0x61, 0xe0, 0x80), true)).toBeNull();
  });
});
