/** Mono 8-bit PCM WAV of silence, for tests that need a file a browser can decode. */
export function pcmWavBytes(input: {
  seconds: number;
  sampleRate?: number;
}): Uint8Array<ArrayBuffer> {
  const sampleRate = input.sampleRate ?? 8000;
  const dataLength = input.seconds * sampleRate;
  const bytes = new Uint8Array(44 + dataLength);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      bytes[offset + index] = text.charCodeAt(index);
    }
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, "data");
  view.setUint32(40, dataLength, true);
  bytes.fill(0x80, 44);
  return bytes;
}
