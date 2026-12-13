/** The daemon's image table changed over time, so these formats arrive as image or as binary. */
export const imagePreviewPanel = {
  // No fileKind: a daemon whose image table predates these formats reports them as binary. The
  // panel reads the bytes and picks the decoder by extension, so any kind opens the same way.
  catalog: {
    id: "builtin:image-by-extension",
    builtin: true,
    files: { extensions: ["bmp", "heic", "heif", "avif", "tif", "tiff", "ico", "jfif"] },
  },
  // The existing "Image" title: `definePreviewPanel` derives the title key from the id name, and
  // there is no "image-by-extension" title.
  presentation: { title: "image", icon: "Image" },
} as const;
