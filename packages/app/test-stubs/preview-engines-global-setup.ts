import { execFileSync } from "node:child_process";
import path from "node:path";

// Browser tests load the engines from `public/`, which is generated and git-ignored. The copy is a
// no-op when the folder is current, so a test run that skipped `npm run build:app-deps` still works.
export default function setup(): void {
  execFileSync(process.execPath, [path.resolve(__dirname, "../scripts/copy-preview-engines.mjs")], {
    stdio: "inherit",
  });
}
