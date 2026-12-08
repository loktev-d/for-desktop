import path from "node:path";

import { app } from "electron";

/**
 * zz: build flavor. STOYAK_FLAVOR=test at build time (tags test-v*) makes
 * "Stoyak Test": its own name, data folder, Windows app id and update
 * channel, so it installs and runs next to the real Stoyak.
 *
 * Imported first by main.ts: the data folder must be set before anything
 * (electron-store, the single instance lock) uses it.
 */
declare const __STOYAK_FLAVOR__: string;

export const TEST_BUILD = __STOYAK_FLAVOR__ === "test";
export const APP_NAME = TEST_BUILD ? "Stoyak Test" : "Stoyak";

if (TEST_BUILD) {
  app.setName(APP_NAME);
  app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));
}
