import "./world/config";
import "./world/window";

import { contextBridge } from "electron";
import { installStreamDiagnostics } from "./world/streamDiagnostics";

declare const __STOYAK_FLAVOR__: string;

if (
  __STOYAK_FLAVOR__ === "test" &&
  process.isMainFrame &&
  location.origin === "https://stoat.zz.dvp.flant.dev"
) {
  contextBridge.executeInMainWorld({ func: installStreamDiagnostics });
}
