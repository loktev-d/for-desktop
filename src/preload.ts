import "./world/config";
import "./world/window";

import { contextBridge, ipcRenderer } from "electron";
import { installStreamDiagnostics } from "./world/streamDiagnostics";

declare const __STOYAK_FLAVOR__: string;

if (
  __STOYAK_FLAVOR__ === "test" &&
  process.isMainFrame &&
  location.origin === "https://stoat.zz.dvp.flant.dev"
) {
  contextBridge.exposeInMainWorld("stoyakTestStream", (active: boolean) =>
    ipcRenderer.invoke("test:stream", active),
  );
  contextBridge.exposeInMainWorld("stoyakTestCapture", {
    sample: () => ipcRenderer.invoke("test:capture"),
    setZeroCopy: (next: boolean) => ipcRenderer.invoke("test:zero-copy", next),
  });
  contextBridge.executeInMainWorld({ func: installStreamDiagnostics });
}
