import "./world/config";
import "./world/window";

import { contextBridge, ipcRenderer } from "electron";
import { installStreamDiagnostics } from "./world/streamDiagnostics";

declare const __STOYAK_FLAVOR__: string;

if (
  process.isMainFrame &&
  location.origin === "https://stoat.zz.dvp.flant.dev"
) {
  if (__STOYAK_FLAVOR__ === "test") {
    contextBridge.exposeInMainWorld("stoyakTestStream", (active: boolean) =>
      ipcRenderer.invoke("test:stream", active),
    );
    contextBridge.exposeInMainWorld("stoyakTestCapture", {
      sample: () => ipcRenderer.invoke("test:capture"),
      setZeroCopy: (next: boolean) =>
        ipcRenderer.invoke("test:zero-copy", next),
    });
    contextBridge.executeInMainWorld({ func: installStreamDiagnostics });
  }
  const portal =
    process.platform === "linux" &&
    process.argv.includes("--stoyak-wayland-share");
  if (process.platform === "win32" || portal)
    contextBridge.exposeInMainWorld("stoyakShare", {
      report: () =>
        navigator.userActivation.isActive
          ? ipcRenderer.invoke("share:report")
          : Promise.resolve(""),
      fallback: () => ipcRenderer.invoke("share:fallback"),
      failure: (reason: string) => ipcRenderer.invoke("share:failure", reason),
      ...(portal
        ? {
            portal: true,
            startPortal: async (
              height: number,
              fps: number,
              requestToken: () => Promise<string>,
              audio: boolean,
            ) => {
              if (!navigator.userActivation.isActive) return "cancelled";
              const id = crypto.randomUUID();
              const authorize = async (
                _: Electron.IpcRendererEvent,
                request: string,
              ) => {
                if (id !== request) return;
                const token = await Promise.resolve()
                  .then(requestToken)
                  .catch(() => "");
                await ipcRenderer
                  .invoke("share:authorize", id, token)
                  .catch(() => {});
              };
              ipcRenderer.on("share:request-token", authorize);
              try {
                return await ipcRenderer.invoke(
                  "share:portal",
                  id,
                  height,
                  fps,
                  audio,
                );
              } finally {
                ipcRenderer.removeListener("share:request-token", authorize);
              }
            },
          }
        : {
            start: (token: string, height: number, fps: number) =>
              ipcRenderer.invoke("share:start", token, height, fps),
          }),
      stop: () => ipcRenderer.invoke("share:stop"),
      onEnded: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.once("share:ended", listener);
        return () => {
          ipcRenderer.removeListener("share:ended", listener);
        };
      },
    });
}
