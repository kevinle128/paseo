/** The preview engine host (`loader.js`) did not load or did not install itself. */
export class EngineLoadError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "EngineLoadError";
  }
}
