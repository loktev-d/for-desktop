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
  if (process.platform === "win32")
    contextBridge.exposeInMainWorld("stoyakShare", {
      start: (token: string, height: number, fps: number) =>
        ipcRenderer.invoke("share:start", token, height, fps),
      stop: () => ipcRenderer.invoke("share:stop"),
      onEnded: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.once("share:ended", listener);
        return () => {
          ipcRenderer.removeListener("share:ended", listener);
        };
      },
    });
  contextBridge.executeInMainWorld({ func: installStreamDiagnostics });
}
