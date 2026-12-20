import type { WebContents } from "electron";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { destroyVirtualMic, startVirtualMic } from "./virtualMic";

type Result = "ready" | "cancelled" | "failed";

function publisherEnvironment() {
  const env = { ...process.env };
  if (!env.APPDIR) return env;
  for (const name of [
    "LD_LIBRARY_PATH",
    "LD_PRELOAD",
    "GST_PLUGIN_PATH",
    "GST_PLUGIN_SYSTEM_PATH",
    "GST_PLUGIN_PATH_1_0",
    "GST_PLUGIN_SYSTEM_PATH_1_0",
  ]) {
    if (env[name]?.includes(env.APPDIR)) delete env[name];
  }
  return env;
}

export function installPortalShare(
  view: WebContents,
  trusted: (event: Electron.IpcMainInvokeEvent) => boolean,
) {
  const exe = join(process.resourcesPath, "Stoyak-Share", "stoyak-share");
  let active:
    | { stop: () => void; authorize: (id: string, token: string) => void }
    | undefined;
  const stop = () => active?.stop();
  view.on("did-start-navigation", (e) => {
    if (e.isMainFrame && !e.isSameDocument) stop();
  });
  view.on("render-process-gone", stop);
  view.once("destroyed", stop);
  view.ipc.handle("share:stop", (event) => {
    if (trusted(event)) stop();
  });
  view.ipc.handle("share:authorize", (event, id: string, token: string) => {
    if (trusted(event)) active?.authorize(id, token);
  });
  view.ipc.handle(
    "share:portal",
    (event, id: string, limit: number, fps: number, audio: boolean) => {
      if (
        !trusted(event) ||
        active ||
        typeof id !== "string" ||
        id.length !== 36 ||
        typeof audio !== "boolean" ||
        ![720, 1080, 1440].includes(limit) ||
        ![30, 60].includes(fps)
      )
        return "cancelled";
      if (!existsSync(exe)) return "failed";
      const child = spawn(exe, ["--desktop"], {
        stdio: ["pipe", "pipe", "ignore"],
        env: publisherEnvironment(),
      });
      return new Promise<Result>((resolve) => {
        let phase:
          "picker" | "audio" | "token" | "starting" | "live" | "stopping" =
          "picker";
        let result: Result = "failed";
        let mic = false;
        let timer = setTimeout(() => end("cancelled"), 120000);
        function end(reason: Result) {
          if (phase === "stopping") return;
          const live = phase === "live";
          result = live ? "ready" : reason;
          phase = "stopping";
          clearTimeout(timer);
          if (live) {
            child.stdin.end("\n");
            timer = setTimeout(() => child.kill("SIGKILL"), 4000);
          } else child.kill("SIGKILL");
        }
        active = {
          stop: () => end("cancelled"),
          authorize: (request, token) => {
            if (phase !== "token" || request !== id) return;
            if (
              typeof token !== "string" ||
              !token.length ||
              token.length > 16384 ||
              /[\r\n]/.test(token)
            ) {
              end("failed");
              return;
            }
            phase = "starting";
            child.stdin.write(token + "\n");
          },
        };
        child.once("error", () => end("failed"));
        child.stdin.on("error", () => end("failed"));
        child.once("close", async () => {
          clearTimeout(timer);
          const live = phase === "live" || result === "ready";
          phase = "stopping";
          if (mic) await destroyVirtualMic().catch(() => {});
          active = undefined;
          if (live && !view.isDestroyed()) view.send("share:ended");
          resolve(result);
        });
        createInterface({ input: child.stdout }).on("line", async (line) => {
          if (line === "CANCELLED") {
            end("cancelled");
          } else if (line === "PORTAL_READY" && phase === "picker") {
            clearTimeout(timer);
            timer = setTimeout(() => end("failed"), 30000);
            phase = "audio";
            if (audio) {
              mic = true;
              try {
                await startVirtualMic();
              } catch {
                end("failed");
                return;
              }
            }
            if (phase !== "audio" || view.isDestroyed()) return;
            phase = "token";
            view.send("share:request-token", id);
          } else if (line === "READY" && phase === "starting") {
            clearTimeout(timer);
            phase = "live";
            resolve("ready");
          }
        });
        child.stdin.write(
          JSON.stringify({ kind: "portal", limit, fps }) + "\n",
        );
      });
    },
  );
}
