/**
 * How many pixels of a bitmap or canvas are dark and opaque: alpha above 128 and red, green and blue
 * below 100. `region` limits the count to a rectangle of the source, in its own pixels.
 */
export function darkPixels(
  source: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
  region?: { x: number; y: number; width: number; height: number },
): number {
  const canvas = new OffscreenCanvas(source.width, source.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2d canvas is unavailable");
  context.drawImage(source, 0, 0);
  const { x, y, width, height } = region ?? {
    x: 0,
    y: 0,
    width: source.width,
    height: source.height,
  };
  const { data } = context.getImageData(x, y, width, height);
  let dark = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (
      data[index + 3] > 128 &&
      data[index] < 100 &&
      data[index + 1] < 100 &&
      data[index + 2] < 100
    )
      dark += 1;
  }
  return dark;
}
