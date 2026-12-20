import { type WebContents, desktopCapturer, screen } from "electron";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

type Source = Pick<
  Electron.DesktopCapturerSource,
  "id" | "display_id" | "name"
>;

function windowHandle(id: string) {
  const match = /^window:([1-9]\d*):[01]$/.exec(id);
  const handle = Number(match?.[1]);
  return Number.isSafeInteger(handle) && handle <= 0xffffffff
    ? handle
    : undefined;
}

export function canCaptureSource(source: Source) {
  return (
    windowHandle(source.id) !== undefined ||
    (source.id.startsWith("screen:") && !!source.display_id)
  );
}

async function captureTarget(source: Source) {
  const handle = windowHandle(source.id);
  if (handle !== undefined) {
    const windows = await desktopCapturer.getSources({
      types: ["window"],
      fetchWindowIcons: false,
      thumbnailSize: { width: 0, height: 0 },
    });
    if (!windows.some((w) => w.id === source.id && w.name === source.name))
      return;
    return { kind: "window", handle };
  }
  if (!source.id.startsWith("screen:") || !source.display_id) return;
  const display = screen
    .getAllDisplays()
    .find((d) => String(d.id) === source.display_id);
  if (!display) return;
  const { bounds, scaleFactor } = display;
  const { x, y } = screen.dipToScreenPoint({
    x: bounds.x + Math.floor(bounds.width / 2),
    y: bounds.y + Math.floor(bounds.height / 2),
  });
  return {
    kind: "display",
    x,
    y,
    width: Math.round(display.size.width * scaleFactor),
    height: Math.round(display.size.height * scaleFactor),
  };
}

export function installNativeShare(
  view: WebContents,
  trusted: (event: Electron.IpcMainInvokeEvent) => boolean,
) {
  const exe = join(process.resourcesPath, "Stoyak-Share", "stoyak-share.exe");
  if (process.platform !== "win32" || !existsSync(exe)) return;
  let pending: { source: Source; expires: number } | undefined;
  let generation = 0;
  let current: ChildProcess | undefined;
  function stop() {
    generation++;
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
      const request = generation;
      const target = await captureTarget(selection.source).catch(
        () => undefined,
      );
      if (
        !target ||
        request !== generation ||
        current ||
        view.isDestroyed() ||
        Date.now() > selection.expires
      )
        return false;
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
            ...target,
            limit,
            fps,
          }) + "\n",
        );
      });
    },
  );
  return (source?: Electron.DesktopCapturerSource) => {
    generation++;
    pending =
      source && canCaptureSource(source)
        ? {
            source: {
              id: source.id,
              display_id: source.display_id,
              name: source.name,
            },
            expires: Date.now() + 30000,
          }
        : undefined;
  };
}
