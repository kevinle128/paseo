export interface EpubSurfaceLabels {
  readonly readAloud: string;
  readonly pauseNarration: string;
  readonly narrationFailed: string;
  readonly audioPreview: string;
  readonly videoPreview: string;
  readonly closeMedia: string;
}

export interface EpubSurfacePalette {
  readonly dark: boolean;
  readonly foreground: string;
  readonly muted: string;
  readonly border: string;
  readonly background: string;
}
