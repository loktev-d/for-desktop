import { app, ipcMain } from "electron";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { BUILD_URL, mainWindow } from "./window";

export function visibilityHelperPath() {
  return join(
    app.isPackaged ? process.resourcesPath : join(app.getAppPath(), ".vite"),
    "visibility.exe",
  );
}

// Keep one helper while viewing, and fail open to LiveKit on errors.
export function initStreamVisibility() {
  let helper: ChildProcessWithoutNullStreams | undefined;
  let pending: ((result: number[] | null) => void) | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let retryAfter = 0;
  const stop = () => {
    clearTimeout(timer);
    helper?.kill();
    helper = undefined;
    pending?.(null);
    pending = undefined;
  };
  app.on("before-quit", stop);
  mainWindow.on("closed", stop);
  ipcMain.handle("stream:visibility", (event, rects: number[][]) => {
    if (
      event.sender !== mainWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      new URL(event.sender.getURL()).origin !== BUILD_URL.origin ||
      pending ||
      Date.now() < retryAfter ||
      !Array.isArray(rects) ||
      !rects.length ||
      rects.length > 64 ||
      !rects.every(
        (r) =>
          Array.isArray(r) &&
          r.length === 4 &&
          r.every((n) => Number.isSafeInteger(n) && Math.abs(n) <= 100000),
      )
    )
      return null;
    if (!mainWindow.isVisible() || mainWindow.isMinimized())
      return rects.map(() => 0);
    if (!helper) {
      const handle = mainWindow.getNativeWindowHandle().readBigUInt64LE();
      const child = (helper = spawn(
        visibilityHelperPath(),
        [handle.toString()],
        {
          windowsHide: true,
        },
      ));
      const failed = () => {
        if (helper !== child) return;
        retryAfter = Date.now() + 30000;
        stop();
      };
      child.on("error", failed);
      child.stdin.on("error", failed);
      child.on("exit", failed);
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (helper !== child) return;
        try {
          pending?.(JSON.parse(line));
          pending = undefined;
          clearTimeout(timer);
          timer = setTimeout(stop, 5000);
        } catch {
          failed();
        }
      });
    }
    return new Promise<number[] | null>((resolve) => {
      pending = resolve;
      clearTimeout(timer);
      timer = setTimeout(stop, 2000);
      helper!.stdin.write(JSON.stringify(rects) + "\n");
    });
  });
}
