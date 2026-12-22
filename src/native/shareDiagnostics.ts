import { type WebContents, app } from "electron";
import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const limit = 64 * 1024;
const reasons = new Set([
  "token",
  "source",
  "bridge",
  "audio",
  "portal-audio",
  "portal-token",
]);
const diagnostic =
  /^DIAG(?: (?:stage|encoder|reason|property|detail)=[a-zA-Z0-9_-]{1,64}){1,5}$/;

async function previous(path: string) {
  try {
    const file = await lstat(path);
    if (file.isFile() && file.size <= limit)
      return (await readFile(path, "utf8"))
        .split("\n")
        .filter((line) =>
          /^\d{4}-\d{2}-\d{2}T[\d.:]+Z version=[\w.-]+ platform=(win32|linux) source=[a-z]+ [\w= .[\]-]+$/.test(
            line,
          ),
        )
        .map((line) => line + "\n")
        .join("");
  } catch {
    return "";
  }
  return "";
}

export function installShareDiagnostics(
  view: WebContents,
  trusted: (event: Electron.IpcMainInvokeEvent) => boolean,
) {
  const file = join(app.getPath("userData"), "screen-share.log");
  let report = previous(file);
  function save(entry: string) {
    report = report.then(async (history) => {
      const next = history + entry + "\n";
      const text =
        next.length <= limit
          ? next
          : next.slice(next.indexOf("\n", next.length - limit) + 1);
      try {
        await writeFile(file + ".tmp", text, { mode: 0o600 });
        await rename(file + ".tmp", file);
      } catch {
        return text;
      }
      return text;
    });
  }
  view.ipc.handle("share:report", (event) => (trusted(event) ? report : ""));
  view.ipc.handle("share:failure", (event, reason: string) => {
    if (trusted(event) && reasons.has(reason))
      attempt("renderer").finish("failed", reason);
  });

  view.ipc.handle("share:fallback", (event) => {
    if (trusted(event)) attempt("renderer").finish("fallback", "chromium");
  });

  function attempt(
    source: "window" | "display" | "portal" | "renderer" | "unknown",
    height?: number,
    fps?: number,
  ) {
    const started = Date.now();
    const prefix = [
      new Date(started).toISOString(),
      "version=" + app.getVersion(),
      "platform=" + process.platform,
      "source=" + source,
    ];
    if (Number.isInteger(height)) prefix.push("height=" + height);
    if (Number.isInteger(fps)) prefix.push("fps=" + fps);
    const trace: string[] = [];
    let ready = false;
    let done = false;
    function write(
      result: string,
      reason: string,
      code?: number | null,
      signal?: NodeJS.Signals | null,
    ) {
      const parts = [
        ...prefix,
        "result=" + result,
        "reason=" + reason,
        "elapsedMs=" + (Date.now() - started),
      ];
      if (typeof code === "number") parts.push("exit=" + code);
      if (signal) parts.push("signal=" + signal);
      save([...parts, ...trace].join(" "));
      trace.length = 0;
    }
    function finish(
      result: "cancelled" | "failed" | "stopped" | "crashed" | "fallback",
      reason: string,
      code?: number | null,
      signal?: NodeJS.Signals | null,
    ) {
      if (!done) write(result, reason, code, signal);
      done = true;
      return false;
    }
    return {
      finish,
      event(line: string) {
        if (done || !diagnostic.test(line)) return;
        if (trace.length >= 32) trace.shift();
        trace.push("[" + (Date.now() - started) + "ms " + line.slice(5) + "]");
        if (ready && line.startsWith("DIAG stage=codec "))
          write("switch", "codec");
      },
      live() {
        if (ready || done) return;
        ready = true;
        write("ready", "published");
      },
      close(
        code: number | null,
        signal: NodeJS.Signals | null,
        cancelled: boolean,
        reason?: string,
      ) {
        const failed = !!(signal || code || reason);
        const result = ready
          ? failed && !cancelled
            ? "crashed"
            : "stopped"
          : cancelled
            ? "cancelled"
            : "failed";
        finish(
          result,
          reason ??
            (cancelled
              ? "stop-requested"
              : ready
                ? "publisher-exit"
                : "exit-before-ready"),
          code,
          signal,
        );
      },
    };
  }
  return attempt;
}
