import { type WebContents, screen } from "electron";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export function installNativeShare(
  view: WebContents,
  trusted: (event: Electron.IpcMainInvokeEvent) => boolean,
) {
  const exe = join(process.resourcesPath, "Stoyak-Share", "stoyak-share.exe");
  if (process.platform !== "win32" || !existsSync(exe)) return;
  let pending: { display: string; expires: number } | undefined;
  let current: ChildProcess | undefined;
  function stop() {
    pending = undefined;
    const child = current;
    if (!child || child.stdin?.writableEnded) return;
    child.stdin?.end("\n");
    const timer = setTimeout(() => {
      if (child.exitCode === null && !child.signalCode) child.kill();
    }, 4000);
    child.once("close", () => clearTimeout(timer));
  }
  view.on("did-start-navigation", (e) => {
    if (e.isMainFrame && !e.isSameDocument) stop();
  });
  view.on("render-process-gone", stop);
  view.once("destroyed", stop);
  view.ipc.handle("share:stop", (event) => {
    if (trusted(event)) stop();
  });
  view.ipc.handle(
    "share:start",
    async (event, token: string, limit: number, fps: number) => {
      if (!trusted(event) || current || !pending) return false;
      const selection = pending;
      pending = undefined;
      if (
        Date.now() > selection.expires ||
        typeof token !== "string" ||
        !token.length ||
        token.length > 16384 ||
        ![720, 1080, 1440].includes(limit) ||
        ![30, 60].includes(fps)
      )
        return false;
      const display = screen
        .getAllDisplays()
        .find((d) => String(d.id) === selection.display);
      if (!display) return false;
      const { bounds, scaleFactor } = display;
      const { x, y } = screen.dipToScreenPoint({
        x: bounds.x + Math.floor(bounds.width / 2),
        y: bounds.y + Math.floor(bounds.height / 2),
      });
      const width = display.size.width * scaleFactor,
        height = display.size.height * scaleFactor;
      const child = spawn(exe, ["--desktop"], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      current = child;
      return new Promise<boolean>((resolve) => {
        let ready = false;
        const timer = setTimeout(() => {
          child.kill();
          resolve(false);
        }, 20000);
        child.on("error", () => {
          clearTimeout(timer);
          resolve(false);
        });
        child.stdin.on("error", () => child.kill());
        child.once("close", () => {
          clearTimeout(timer);
          if (current === child) current = undefined;
          if (ready && !view.isDestroyed()) view.send("share:ended");
          resolve(false);
        });
        createInterface({ input: child.stdout }).on("line", (line) => {
          if (line === "READY" && !child.killed && !child.stdin.writableEnded) {
            clearTimeout(timer);
            ready = true;
            resolve(true);
          }
        });
        child.stdin.write(
          JSON.stringify({
            token,
            x,
            y,
            width: Math.round(width),
            height: Math.round(height),
            limit,
            fps,
          }) + "\n",
        );
      });
    },
  );
  return (source?: Electron.DesktopCapturerSource) => {
    pending =
      source?.id.startsWith("screen:") && source.display_id
        ? { display: source.display_id, expires: Date.now() + 30000 }
        : undefined;
  };
}
