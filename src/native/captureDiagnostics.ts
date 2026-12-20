import { WebContentsView, app, contentTracing } from "electron";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";

const feature = "ZeroCopyDesktopCapture";
const marker = () => join(app.getPath("userData"), "test-zero-copy");
let active = false;

export function configureCapture() {
  const enabled = app.commandLine
    .getSwitchValue("enable-features")
    .split(",")
    .filter(Boolean);
  if (existsSync(marker()) && !enabled.includes(feature)) {
    enabled.push(feature);
    app.commandLine.appendSwitch("enable-features", enabled.join(","));
  }
  active =
    enabled.includes(feature) &&
    !app.commandLine
      .getSwitchValue("disable-features")
      .split(",")
      .includes(feature);
}

export function zeroCopyState(next?: boolean) {
  if (next === true) {
    mkdirSync(app.getPath("userData"), { recursive: true });
    writeFileSync(marker(), "1");
  } else if (next === false) rmSync(marker(), { force: true });
  return { active, next: existsSync(marker()) };
}

const counters = {
  DirectXCapturerFrameTime: "DXGI",
  ScreenGdiCapturerFrameTime: "GDI",
  WgcCapturerFrameTime: "WGC",
} as const;
type Histogram = { name: string; count: number; sum: number };
type TraceEvent = {
  name: string;
  cat: string;
  ph: string;
  dur?: number;
  args?: { is_refresh_frame?: boolean };
};

export function captureIntervals(now: Histogram[], before: Histogram[]) {
  return Object.entries(counters).flatMap(([key, backend]) => {
    const name = "WebRTC.DesktopCapture.Win." + key;
    const h = now.find((r) => r.name === name);
    const prev = before.find((r) => r.name === name);
    if (!h) return [];
    const frames = h.count - (prev?.count ?? 0);
    const ms = h.sum - (prev?.sum ?? 0);
    return frames > 0 && ms >= 0
      ? [{ backend, frames, meanMs: Math.round((100 * ms) / frames) / 100 }]
      : [];
  });
}

const events = new Set([
  "CaptureFrame",
  "WebRtcVideoTrackSource::DeliverFrame",
  "VideoEncoder::Encode",
  "OnCaptureResult",
  "ScreenCapturerWinDirectx::CaptureFrame",
  "ScreenCapturerWinGdi::CaptureFrame",
]);

export function collectTimes(rows: TraceEvent[], times: Map<string, number[]>) {
  for (const row of rows) {
    if (
      row.cat !== "webrtc" ||
      row.ph !== "X" ||
      !events.has(row.name) ||
      row.dur === undefined ||
      row.dur < 0 ||
      row.args?.is_refresh_frame
    )
      continue;
    const values = times.get(row.name) ?? [];
    if (values.length < 1000) values.push(row.dur);
    times.set(row.name, values);
  }
}

export function summarize(times: Map<string, number[]>) {
  return Object.fromEntries(
    [...times].map(([key, v]) => {
      v.sort((a, b) => a - b);
      return [
        key,
        {
          frames: v.length,
          meanMs:
            Math.round(v.reduce((a, b) => a + b, 0) / v.length / 10) / 100,
          p95Ms: v[Math.ceil(v.length * 0.95) - 1] / 1000,
        },
      ];
    }),
  );
}

let recording = false;
async function measureTrace(signal: AbortSignal) {
  if (recording || signal.aborted) return;
  recording = true;
  try {
    await contentTracing.startRecording({
      included_categories: ["webrtc"],
      excluded_categories: ["*"],
      enable_argument_filter: true,
      recording_mode: "record-until-full",
      trace_buffer_size_in_kb: 4096,
    });
    const start = Date.now();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, 3000);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      if (signal.aborted) done();
      else signal.addEventListener("abort", done, { once: true });
    });
    const end = Date.now();
    const file = await contentTracing.stopRecording();
    try {
      if (signal.aborted) return;
      const times = new Map<string, number[]>();
      const data = JSON.parse(await readFile(file, "utf8"));
      collectTimes(data.traceEvents, times);
      return { start, end, timings: summarize(times) };
    } finally {
      await unlink(file);
    }
  } finally {
    recording = false;
  }
}

export function startCaptureDiagnostics() {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const session = view.webContents.debugger;
  const controller = new AbortController();
  let previous: Histogram[] | undefined;
  let busy = false;
  let nextTrace = 0;
  let trace: Awaited<ReturnType<typeof measureTrace>> | null;
  const stop = () => {
    controller.abort();
    if (view.webContents && !view.webContents.isDestroyed()) {
      if (session.isAttached()) session.detach();
      view.webContents.close();
    }
  };
  async function sample() {
    if (busy || controller.signal.aborted) return;
    if (Date.now() >= nextTrace && !recording) {
      nextTrace = Date.now() + 12000;
      void measureTrace(controller.signal).then(
        (result) => {
          trace = result;
        },
        () => {
          trace = null;
        },
      );
    }
    busy = true;
    const latest = trace;
    trace = undefined;
    try {
      if (!session.isAttached()) {
        session.attach();
        previous = undefined;
      }
      const { histograms } = (await session.sendCommand(
        "Browser.getHistograms",
        { query: "WebRTC.DesktopCapture.Win." },
      )) as { histograms: Histogram[] };
      const intervals = previous ? captureIntervals(histograms, previous) : [];
      previous = histograms;
      return { intervals, trace: latest };
    } catch {
      return { intervals: null, trace: latest };
    } finally {
      busy = false;
    }
  }
  return { stop, sample };
}
