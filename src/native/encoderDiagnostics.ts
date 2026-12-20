import { WebContentsView, app } from "electron";

async function bounded<T>(task: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 4000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readEncoderLimits() {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const page = view.webContents;
  try {
    return await bounded(
      (async () => {
        await page.loadURL("chrome://gpu");
        return await page.executeJavaScript(`
      new Promise(resolve => {
        function read() {
          const info = window.browserBridge?.gpuInfo;
          if (!info?.videoAcceleratorsInfo) {
            setTimeout(read, 100);
            return;
          }
          resolve({
            profiles: info.videoAcceleratorsInfo
              .filter(row => /^Encode (h264|av1) /i.test(row.description))
              .map(({description, value}) => ({description, value})),
            workarounds: (info.featureStatus?.workarounds ?? []).filter(name => /encod/i.test(name)),
          });
        }
        read();
      })
    `);
      })(),
    );
  } finally {
    if (!page.isDestroyed()) page.close();
  }
}

async function readAdapters() {
  const info = (await app.getGPUInfo("basic")) as {
    gpuDevice?: Array<{
      active: boolean;
      vendorId: number;
      deviceId: number;
      driverVersion: string;
      driverVendor: string;
    }>;
  };
  return (
    info.gpuDevice?.map(
      ({ active, vendorId, deviceId, driverVersion, driverVendor }) => ({
        active,
        vendorId,
        deviceId,
        driverVersion,
        driverVendor,
      }),
    ) ?? []
  );
}

let pending: Promise<unknown> | undefined;
export function encoderDiagnostics() {
  return (pending ??= Promise.all([
    bounded(readAdapters()).catch(() => null),
    readEncoderLimits().catch(() => null),
  ]).then(([adapters, limits]) => ({
    systemVersion: process.getSystemVersion(),
    adapters,
    limits,
  })));
}
