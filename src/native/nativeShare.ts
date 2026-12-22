import { type WebContents, desktopCapturer, screen } from "electron";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { installShareDiagnostics } from "./shareDiagnostics";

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
  if (screen.getDisplayMatching(bounds).id !== display.id) return;
  const { x: left, y: top } = screen.dipToScreenRect(null, bounds);
  return {
    kind: "display",
    left,
    top,
    rounding: Math.max(0, Math.ceil(scaleFactor) - 1),
    width: Math.round(display.size.width * scaleFactor),
    height: Math.round(display.size.height * scaleFactor),
  };
}

export function installNativeShare(
  view: WebContents,
  trusted: (event: Electron.IpcMainInvokeEvent) => boolean,
) {
  const exe = join(process.resourcesPath, "Stoyak-Share", "stoyak-share.exe");
  if (process.platform !== "win32") return;
  const attempt = installShareDiagnostics(view, trusted);
  if (!existsSync(exe)) {
    attempt("unknown").finish("failed", "missing-executable");
    return;
  }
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
      if (!trusted(event)) return false;
      const log = attempt(
        !pending
          ? "unknown"
          : pending.source.id.startsWith("window:")
            ? "window"
            : "display",
        limit,
        fps,
      );
      if (current || !pending)
        return log.finish("failed", current ? "busy" : "missing-source");
      const selection = pending;
      pending = undefined;
      if (Date.now() > selection.expires)
        return log.finish("failed", "source-expired");
      if (
        typeof token !== "string" ||
        !token.length ||
        token.length > 16384 ||
        ![720, 1080, 1440].includes(limit) ||
        ![30, 60].includes(fps)
      )
        return log.finish("failed", "invalid-request");
      const request = generation;
      const target = await captureTarget(selection.source).catch(
        () => undefined,
      );
      if (request !== generation || view.isDestroyed())
        return log.finish("cancelled", "source-changed");
      if (current) return log.finish("failed", "busy");
      if (Date.now() > selection.expires)
        return log.finish("failed", "source-expired");
      if (!target) return log.finish("failed", "source-unavailable");
      const launch = () =>
        spawn(exe, ["--desktop"], {
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        });
      let child: ReturnType<typeof launch>;
      try {
        child = launch();
      } catch {
        return log.finish("failed", "spawn");
      }
      current = child;
      return new Promise<boolean>((resolve) => {
        let ready = false;
        let failure: string | undefined;
        const timer = setTimeout(() => {
          failure = "startup-timeout";
          child.kill();
          resolve(false);
        }, 20000);
        child.on("error", () => {
          failure ??= "spawn";
          clearTimeout(timer);
          resolve(false);
        });
        child.stdin.on("error", () => {
          failure ??= "stdin";
          child.kill();
        });
        child.once("close", (code, signal) => {
          log.close(code, signal, request !== generation, failure);
          clearTimeout(timer);
          if (current === child) current = undefined;
          if (ready && !view.isDestroyed()) view.send("share:ended");
          resolve(false);
        });
        createInterface({ input: child.stdout }).on("line", (line) => {
          log.event(line);
          if (
            line === "READY" &&
            !failure &&
            !child.killed &&
            !child.stdin.writableEnded
          ) {
            clearTimeout(timer);
            ready = true;
            log.live();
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
