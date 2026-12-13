import type { Method } from "../worker-rpc";

export interface NotebookOutput {
  readonly kind: "text" | "image" | "html";
  readonly text: string;
}

export interface NotebookCell {
  readonly kind: "markdown" | "code" | "raw";
  readonly source: string;
  readonly outputs: NotebookOutput[];
}

export interface Notebook {
  readonly type: "notebook";
  readonly language: string;
  readonly cells: NotebookCell[];
}

/** The notebook worker's one method: read a whole `.ipynb` file into cells and saved outputs. */
export interface NotebookWorkerMethods {
  open: Method<{ bytes: ArrayBuffer }, Notebook>;
}
