export interface VideoPlayerProps {
  /** Local URL from `useFileUrl`: blob URL on web, file:// URL on native. */
  readonly uri: string;
  /** File name, for the accessibility label. */
  readonly label: string;
  /** False while the file tab is hidden. */
  readonly panelActive: boolean;
  /** The platform cannot load or decode `uri` (the current prop value). Called with that uri. */
  readonly onError: (uri: string) => void;
  readonly testID?: string;
}
