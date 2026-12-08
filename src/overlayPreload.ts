import { contextBridge, ipcRenderer } from "electron";

// zz: bridge of the overlay window (src/native/overlay)
contextBridge.exposeInMainWorld("overlay", {
  onState: (callback: (state: unknown) => void) => {
    ipcRenderer.removeAllListeners("overlay:state");
    ipcRenderer.on("overlay:state", (_, state) => callback(state));
    ipcRenderer.send("overlay:ready");
  },
  action: (action: string) => ipcRenderer.send("overlay:action", action),
  size: (width: number, height: number) =>
    ipcRenderer.send("overlay:size", width, height),
});
