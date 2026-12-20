export function installStreamDiagnostics() {
  type Mode = { active: boolean; next: boolean };
  type NativeCapture = {
    intervals: { backend: string; frames: number; meanMs: number }[] | null;
    trace?: unknown;
  };
  const diagnostics = (
    window as unknown as {
      stoyakTestCapture: {
        sample: () => Promise<NativeCapture | undefined>;
        setZeroCopy: (next: boolean) => Promise<Mode>;
      };
    }
  ).stoyakTestCapture;
  const streamState = (
    window as unknown as {
      stoyakTestStream: (active: boolean) => Promise<{
        backgroundThrottling: boolean;
        videoEncode: string;
        acceleration: boolean;
        zeroCopy: Mode;
        gpu?: {
          limits?: { profiles: { description: string; value: string }[] };
        };
      }>;
    }
  ).stoyakTestStream;
  let simulcast = true;
  async function probe(
    width: number,
    height: number,
    framerate: number,
    bitrate: number,
  ) {
    const codecs = RTCRtpSender.getCapabilities("video")?.codecs ?? [];
    return Promise.all(
      ["H264", "AV1"].map(async (name) => {
        const contentType = "video/" + name;
        const profiles = codecs
          .filter((c) => c.mimeType.toLowerCase() === contentType.toLowerCase())
          .map((c) => c.sdpFmtpLine ?? "");
        const video = { width, height, framerate, bitrate };
        let webrtc;
        try {
          const { supported, smooth, powerEfficient } =
            await navigator.mediaCapabilities.encodingInfo({
              type: "webrtc",
              video: { ...video, contentType },
            });
          webrtc = { supported, smooth, powerEfficient };
        } catch {
          webrtc = null;
        }
        const variants =
          name === "H264"
            ? [
                ["Baseline", "avc1.420034"],
                ["Constrained Baseline", "avc1.42E034"],
                ["Main", "avc1.4D0034"],
                ["High", "avc1.640034"],
              ]
            : [["Main", "av01.0.13M.08"]];
        const webCodecs = await Promise.all(
          variants.map(async ([profile, codec]) => {
            try {
              const result = await VideoEncoder.isConfigSupported({
                ...video,
                codec,
                hardwareAcceleration: "prefer-hardware",
                latencyMode: "realtime",
              });
              return { profile, codec, preferHardware: result.supported };
            } catch {
              return { profile, codec, preferHardware: null };
            }
          }),
        );
        return { name, profiles, ...video, webrtc, webCodecs };
      }),
    );
  }
  async function probeSizes(
    width: number,
    height: number,
    framerate: number,
    bitrate: number,
  ) {
    const rows = await probe(width, height, framerate, bitrate);
    for (const [w, h] of [
      [1280, 720],
      [1720, 720],
      [1920, 1080],
      [2560, 1440],
      [2580, 1080],
      [3440, 1440],
      [3840, 2160],
    ]) {
      for (const fps of [30, 60]) {
        if (w === width && h === height && fps === framerate) continue;
        rows.push(...(await probe(w, h, fps, bitrate)));
      }
    }
    return rows;
  }
  function constraints(video?: MediaTrackConstraints | boolean) {
    if (!video || typeof video === "boolean") return;
    return {
      width: video.width,
      height: video.height,
      frameRate: video.frameRate,
    };
  }
  const sources = new WeakMap<
    MediaStreamTrack,
    ReturnType<typeof constraints>
  >();
  const devices = navigator.mediaDevices;
  if (!devices?.getDisplayMedia) return;
  const capture = devices.getDisplayMedia;
  devices.getDisplayMedia = async function (options) {
    const stream = await capture.call(this, options);
    for (const track of stream.getVideoTracks())
      sources.set(track, constraints(options?.video));
    return stream;
  };

  function round(value: number, precision = 1) {
    return Number.isFinite(value) ? Number(value.toFixed(precision)) : null;
  }

  function sample(
    sender: RTCRtpSender,
    track: MediaStreamTrack,
    stats: RTCStatsReport,
    previous?: RTCStatsReport,
  ) {
    const settings = track.getSettings();
    const params = sender.getParameters();
    const encodings = params.encodings;
    const reports = Array.from(stats.values());
    const source = reports.find(
      (s) => s.type === "media-source" && s.kind === "video",
    );
    const layers = reports
      .filter(
        (s) =>
          s.type === "outbound-rtp" &&
          s.kind === "video" &&
          !/\/(rtx|red|ulpfec)$/i.test(stats.get(s.codecId)?.mimeType ?? ""),
      )
      .map((s) => {
        const before = previous?.get(s.id);
        const seconds = (s.timestamp - before?.timestamp) / 1000;
        const rate = (diff: number) =>
          seconds > 0 && diff >= 0 ? diff / seconds : NaN;
        const frames = s.framesEncoded - before?.framesEncoded;
        const remote = stats.get(s.remoteId);
        const encoding =
          encodings.find((e) => e.rid === s.rid) ??
          (encodings.length === 1 ? encodings[0] : undefined);
        const pair = stats.get(
          stats.get(s.transportId)?.selectedCandidatePairId,
        );
        return {
          rid: s.rid ?? "video",
          active: encoding?.active ?? s.active,
          width: s.frameWidth,
          height: s.frameHeight,
          encodedFps: round(
            rate(frames) || (frames === 0 ? 0 : s.framesPerSecond),
          ),
          sentFps: round(rate(s.framesSent - before?.framesSent)),
          maxFps: encoding?.maxFramerate,
          mbps: round((rate(s.bytesSent - before?.bytesSent) * 8) / 1e6, 2),
          targetMbps: round(s.targetBitrate / 1e6, 2),
          maxMbps: round((encoding?.maxBitrate ?? NaN) / 1e6, 2),
          encodeMs: round(
            frames > 0
              ? ((s.totalEncodeTime - before.totalEncodeTime) * 1000) / frames
              : NaN,
          ),
          codec: stats.get(s.codecId)?.mimeType,
          fmtp: stats.get(s.codecId)?.sdpFmtpLine,
          limitationDurations: s.qualityLimitationDurations,
          resolutionChanges: s.qualityLimitationResolutionChanges,
          encoder: s.encoderImplementation,
          powerEfficient: s.powerEfficientEncoder,
          limitation: s.qualityLimitationReason,
          lossPercent: round(remote?.fractionLost * 100),
          rttMs: round(
            (remote?.roundTripTime ?? pair?.currentRoundTripTime) * 1000,
          ),
          availableMbps: round(pair?.availableOutgoingBitrate / 1e6, 2),
        };
      });
    const prevSource = source && previous?.get(source.id);
    const dt = (source?.timestamp - prevSource?.timestamp) / 1000;
    return {
      time: new Date().toISOString(),
      intervalMs: round(dt * 1000),
      degradationPreference: params.degradationPreference,
      constraints: constraints(track.getConstraints()),
      focused: document.hasFocus(),
      visibility: document.visibilityState,
      surface: settings.displaySurface,
      capture: {
        width: settings.width,
        height: settings.height,
        frameRate: settings.frameRate,
      },
      source: {
        width: source?.width,
        height: source?.height,
        fps: round(
          dt > 0 && source.frames >= prevSource.frames
            ? (source.frames - prevSource.frames) / dt
            : source?.framesPerSecond,
        ),
      },
      layers,
    };
  }

  type Sample = ReturnType<typeof sample> & { nativeCapture?: NativeCapture };
  let current: RTCRtpSender | undefined;
  let stop: (() => void) | undefined;

  function monitor(
    sender: RTCRtpSender,
    pc: RTCPeerConnection,
    requested: boolean,
  ) {
    const track = sender.track;
    if (
      !track ||
      track.kind !== "video" ||
      (!sources.has(track) && !track.getSettings().displaySurface) ||
      current === sender
    )
      return;
    stop?.();
    document.getElementById("stoyak-stream-diagnostics")?.remove();
    current = sender;
    const runtime = streamState(true).catch(() => null);
    const settings = track.getSettings();
    const timeout = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), 8000),
    );
    const probes = Promise.race([
      timeout,
      probeSizes(
        settings.width ?? 3440,
        settings.height ?? 1440,
        settings.frameRate ?? 60,
        Math.max(
          ...sender.getParameters().encodings.map((e) => e.maxBitrate ?? 0),
        ) || 12000000,
      ),
    ]).catch(() => null);
    const host = document.createElement("div");
    host.id = "stoyak-stream-diagnostics";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host{position:fixed;right:14px;top:52px;z-index:10000;font:13px/1.45 var(--fonts-primary,Onest),sans-serif;color:var(--md-sys-color-on-surface,#ecedef);font-variant-numeric:tabular-nums}
        details{background:var(--md-sys-color-surface-container,#202125);border:1px solid var(--md-sys-color-outline-variant,#37383e);border-radius:var(--borderRadius-md,12px);box-shadow:var(--md-sys-elevation-2);max-height:calc(100vh - 74px);overflow:auto}
        details[open]{width:min(380px,calc(100vw - 32px))}
        summary,button{cursor:pointer;color:var(--md-sys-color-primary,#f2b94f);font:inherit;font-weight:600}
        summary{padding:9px 13px}
        section,footer{border-top:1px solid var(--md-sys-color-outline-variant,#37383e);padding:10px 13px}
        section{white-space:pre-line;overflow-wrap:anywhere;user-select:text}
        section::first-line{font-weight:600}
        label{display:flex;align-items:center;gap:7px;cursor:pointer;padding:0 13px 10px}
        input{accent-color:var(--md-sys-color-primary,#f2b94f)}
        footer{display:flex;align-items:center;justify-content:space-between}
        button{background:transparent;border:0;padding:4px}
        button:hover{background:color-mix(in srgb,currentColor 10%, transparent);border-radius:6px}
        small{display:block;color:var(--md-sys-color-on-surface-variant,#b4b6bf);font-size:12px;padding:0 13px 10px}
      </style>
      <details>
        <summary>Диагностика стрима</summary>
        <div></div>
        <label><input type="checkbox">Simulcast со следующего стрима</label>
        <label><input type="checkbox" disabled>Zero Copy после перезапуска</label>
        <small id="capture-mode">Проверка режима захвата…</small>
        <small>Последние 3 минуты · без видео и звука</small>
        <footer><button>Скопировать отчёт</button><button>Закрыть</button></footer>
      </details>`;
    document.body.append(host);
    const summary = root.querySelector("summary")!;
    const content = root.querySelector("div")!;
    const [copy, close] = root.querySelectorAll("button");
    const toggle = root.querySelector("input")!;
    toggle.checked = simulcast;
    toggle.onchange = () => {
      simulcast = toggle.checked;
    };
    const zero = root.querySelectorAll("input")[1];
    const hint = root.querySelector("#capture-mode")!;
    function showMode(mode: Mode) {
      zero.checked = mode.next;
      zero.disabled = false;
      hint.textContent =
        "Сейчас Zero Copy " +
        (mode.active ? "включён" : "выключен") +
        (mode.active !== mode.next
          ? ". Перезапусти Stoyak Test через трей."
          : "");
    }
    void runtime.then((app) => {
      if (app?.zeroCopy) showMode(app.zeroCopy);
      else hint.textContent = "Режим захвата недоступен";
    });
    zero.onchange = async () => {
      zero.disabled = true;
      try {
        showMode(await diagnostics.setZeroCopy(zero.checked));
      } catch {
        zero.checked = !zero.checked;
        zero.disabled = false;
        hint.textContent = "Не удалось сохранить режим";
      }
    };
    copy.disabled = true;
    copy.textContent = "Идёт проверка…";
    let status = "Проверка ускорения…";
    void Promise.all([runtime, probes]).then(([app, results]) => {
      copy.disabled = false;
      copy.textContent = "Скопировать отчёт";
      status = [
        "Electron · видеокодирование " + (app?.videoEncode ?? "—"),
        "Фоновое ограничение · " +
          (app ? (app.backgroundThrottling ? "вкл" : "выкл") : "—"),
        "Профили GPU · " + (app?.gpu?.limits?.profiles.length ?? "нет данных"),
        ...(results ?? [])
          .slice(0, 2)
          .map(
            (r) =>
              r.name +
              " · WebRTC " +
              (!r.webrtc
                ? "нет данных"
                : !r.webrtc.supported
                  ? "недоступен"
                  : r.webrtc.powerEfficient
                    ? "энергоэффективный"
                    : "без признака энергоэффективности"),
          ),
      ].join("\n");
    });
    const capabilities = track.getCapabilities();
    const captureInfo = {
      simulcastRequested: requested,
      requested: sources.get(track),
      maxWidth: capabilities.width?.max,
      maxHeight: capabilities.height?.max,
      maxFps: capabilities.frameRate?.max,
    };
    const history: Sample[] = [];
    const display = (v?: number | null) => v ?? "—";
    const size = (s: { width?: number; height?: number }) =>
      s.width && s.height ? s.width + "×" + s.height : "—";
    const fps = (v?: number | null) => display(v) + " FPS";
    function draw(s: Sample) {
      const lines = [
        (s.surface === "monitor"
          ? "Экран"
          : s.surface === "window"
            ? "Окно"
            : "Захват") +
          " · " +
          (s.focused ? "в фокусе" : "в фоне") +
          " · " +
          s.visibility,
        "Захват  " +
          size(s.capture) +
          " · настройка " +
          fps(s.capture.frameRate),
        "Источник WebRTC  " + size(s.source) + " · " + fps(s.source.fps),
      ];
      const blocks = [
        lines.join("\n"),
        status + "\nВидеослоёв WebRTC · " + s.layers.length,
      ];
      for (const entry of s.nativeCapture?.intervals ?? []) {
        blocks.push(
          entry.backend +
            " · " +
            entry.meanMs +
            " мс/кадр · " +
            entry.frames +
            " кадров за интервал",
        );
      }
      for (const l of s.layers) {
        const title =
          (l.rid === "q"
            ? "Нижний слой"
            : l.rid === "h"
              ? "Верхний слой"
              : "Видео") +
          " · " +
          size(l) +
          " · " +
          (l.active === false ? "пауза" : fps(l.sentFps));
        blocks.push(
          [
            title,
            "Кодирование  " +
              fps(l.encodedFps) +
              " · " +
              display(l.encodeMs) +
              " мс/кадр",
            (l.codec?.split("/")[1] ?? "—") +
              " · " +
              (l.encoder ?? "Кодировщик неизвестен"),
            "Поток / цель  " +
              display(l.mbps) +
              " / " +
              display(l.targetMbps) +
              " Мбит/с",
            "Ограничение  " + (l.limitation ?? "—"),
            "RTT  " +
              display(l.rttMs) +
              " мс · Потери  " +
              display(l.lossPercent) +
              " %",
          ].join("\n"),
        );
      }
      const bg = history.findLast((row) => !row.focused && row.layers.length);
      if (bg && s.focused)
        blocks.push(
          "Последний замер в фоне\nИсточник " +
            fps(bg.source.fps) +
            " · " +
            bg.layers.map((l) => l.rid + " " + fps(l.sentFps)).join(" · "),
        );
      content.replaceChildren(
        ...blocks.map((text) => {
          const el = document.createElement("section");
          el.textContent = text;
          return el;
        }),
      );
    }

    let previous: RTCStatsReport | undefined;
    let pending = false;
    const finish = () => {
      clearInterval(timer);
      track.removeEventListener("ended", finish);
      if (current === sender) {
        void streamState(false).catch(() => null);
        current = undefined;
        stop = undefined;
      }
      summary.textContent = "Стрим завершён · Отчёт";
    };
    const tick = async () => {
      if (
        pc.signalingState === "closed" ||
        sender.track !== track ||
        track.readyState === "ended"
      )
        return finish();
      if (pending) return;
      pending = true;
      try {
        const [stats, nativeCapture] = await Promise.all([
          sender.getStats(),
          diagnostics.sample().catch(() => undefined),
        ]);
        if (current !== sender) return;
        const row: Sample = {
          ...sample(sender, track, stats, previous),
          nativeCapture,
        };
        previous = stats;
        history.push(row);
        while (
          history.length > 180 ||
          (history.length > 1 &&
            Date.now() - Date.parse(history[0].time) > 180000)
        )
          history.shift();
        summary.textContent = "Диагностика · " + fps(row.source.fps);
        draw(row);
      } catch {
        summary.textContent = "Диагностика · нет данных";
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(tick, 1000);
    stop = finish;
    track.addEventListener("ended", finish, { once: true });
    close.onclick = () => {
      host.remove();
    };
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(
          JSON.stringify({
            version: 4,
            runtime: await runtime,
            probes: await probes,
            captureInfo,
            samples: history,
          }),
        );
        copy.textContent = "Скопировано";
      } catch {
        copy.textContent = "Не удалось скопировать";
      }
      setTimeout(() => (copy.textContent = "Скопировать отчёт"), 2000);
    };
    void tick();
  }

  const proto = RTCPeerConnection.prototype;
  proto.addTransceiver = new Proxy(proto.addTransceiver, {
    apply(target, pc, args) {
      const requested = simulcast;
      const [track, init] = args as [
        MediaStreamTrack | string,
        RTCRtpTransceiverInit | undefined,
      ];
      const layers = init?.sendEncodings;
      if (
        !requested &&
        typeof track !== "string" &&
        track.kind === "video" &&
        (sources.has(track) || track.getSettings().displaySurface) &&
        layers &&
        layers.length > 1
      ) {
        const top = {
          ...layers.reduce((a, b) =>
            (a.scaleResolutionDownBy ?? 1) <= (b.scaleResolutionDownBy ?? 1)
              ? a
              : b,
          ),
        };
        delete top.rid;
        args[1] = { ...init, sendEncodings: [{ ...top, active: true }] };
      }
      const result = Reflect.apply(target, pc, args);
      queueMicrotask(() => monitor(result.sender, pc, requested));
      return result;
    },
  });
  proto.addTrack = new Proxy(proto.addTrack, {
    apply(target, pc, args) {
      const requested = simulcast;
      const sender = Reflect.apply(target, pc, args);
      queueMicrotask(() => monitor(sender, pc, requested));
      return sender;
    },
  });
}
