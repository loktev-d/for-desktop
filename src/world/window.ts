import { contextBridge, ipcRenderer } from "electron";

import { version } from "../../package.json";

// stoat:// links wait in the main process until the app is ready for them,
// so a reload before then loses nothing
let onNavigate: ((path: string) => void) | undefined;
async function takeNavigation() {
  const pending: { id: number; target: string } | null =
    await ipcRenderer.invoke("takeNavigation");
  if (pending && onNavigate) {
    onNavigate(pending.target);
    ipcRenderer.send("navigationDone", pending.id);
  }
}
ipcRenderer.on("navigate", () => {
  if (onNavigate) void takeNavigation();
});

contextBridge.exposeInMainWorld("native", {
  versions: {
    node: () => process.versions.node,
    chrome: () => process.versions.chrome,
    electron: () => process.versions.electron,
    desktop: () => version,
  },

  minimise: () => ipcRenderer.send("minimise"),
  maximise: () => ipcRenderer.send("maximise"),
  close: () => ipcRenderer.send("close"),

  setBadgeCount: (count: number) => ipcRenderer.send("setBadgeCount", count),

  onceScreenPicker: (
    onScreenPick: (
      sources: {
        idx: number;
        name: string;
        isFullScreen: boolean;
        nativeAvailable?: boolean;
        image?: string;
      }[],
    ) => void,
  ) => {
    const eventName = "screenPicker";
    ipcRenderer.removeAllListeners(eventName);
    ipcRenderer.once(eventName, (_, sources) => onScreenPick(sources));
  },
  screenPickerCallback: (idx: number, audio: boolean, native = false) =>
    ipcRenderer.send("screenPickerCallback", idx, audio, native),

  isWayland: () => ipcRenderer.invoke("getIsWayland"),
  streamVisibility:
    process.platform === "win32"
      ? (rects: number[][]) => ipcRenderer.invoke("stream:visibility", rects)
      : undefined,
  destroyVirtualMic: () => ipcRenderer.invoke("destroyVirtualMic"),

  // zz: what the user is playing (see src/native/activity)
  activity: {
    get: () => ipcRenderer.invoke("activity:get"),
    onChange: (callback: (activity: unknown) => void) => {
      ipcRenderer.removeAllListeners("activity");
      ipcRenderer.on("activity", (_, activity) => callback(activity));
    },
  },

  // zz: in-game overlay (see src/native/overlay)
  overlay: {
    update: (state: unknown) => ipcRenderer.send("overlay:update", state),
    onAction: (callback: (action: string) => void) => {
      ipcRenderer.removeAllListeners("overlay:action");
      ipcRenderer.on("overlay:action", (_, action) => callback(action));
    },
  },

  onNavigate: (callback: (path: string) => void) => {
    onNavigate = callback;
    void takeNavigation();
  },
});
