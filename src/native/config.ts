import { type JSONSchema } from "json-schema-typed";

import { ipcMain } from "electron";
import Store from "electron-store";

import { destroyDiscordRpc } from "./discordRpc";
import { mainWindow } from "./window";

const schema = {
  firstLaunch: {
    type: "boolean",
  } as JSONSchema.Boolean,
  customFrame: {
    type: "boolean",
  } as JSONSchema.Boolean,
  minimiseToTray: {
    type: "boolean",
  } as JSONSchema.Boolean,
  startMinimisedToTray: {
    type: "boolean",
  } as JSONSchema.Boolean,
  spellchecker: {
    type: "boolean",
  } as JSONSchema.Boolean,
  hardwareAcceleration: {
    type: "boolean",
  } as JSONSchema.Boolean,
  discordRpc: {
    type: "boolean",
  } as JSONSchema.Boolean,
  activity: {
    type: "boolean",
  } as JSONSchema.Boolean,
  activityDetails: {
    type: "boolean",
  } as JSONSchema.Boolean,
  activityHidden: {
    type: "array",
    items: { type: "string" },
  } as JSONSchema.Array,
  overlay: {
    type: "boolean",
  } as JSONSchema.Boolean,
  overlayWithoutGame: {
    type: "boolean",
  } as JSONSchema.Boolean,
  overlaySpeakingOnly: {
    type: "boolean",
  } as JSONSchema.Boolean,
  overlayNames: {
    type: "string",
    enum: ["always", "speaking", "never"],
  } as JSONSchema.String,
  overlayAvatarSize: {
    type: "string",
    enum: ["large", "small"],
  } as JSONSchema.String,
  overlayOpacity: {
    type: "number",
    minimum: 20,
    maximum: 100,
  } as JSONSchema.Number,
  overlayHotkey: {
    type: "string",
  } as JSONSchema.String,
  overlayPosition: {
    type: ["object", "null"],
    properties: {
      x: { type: "number" } as JSONSchema.Number,
      y: { type: "number" } as JSONSchema.Number,
    },
  } as unknown as JSONSchema.Object, // object or null
  windowState: {
    type: "object",
    properties: {
      x: {
        type: "number",
      } as JSONSchema.Number,
      y: {
        type: "number",
      } as JSONSchema.Number,
      width: {
        type: "number",
      } as JSONSchema.Number,
      height: {
        type: "number",
      } as JSONSchema.Number,
      isMaximised: {
        type: "boolean",
      } as JSONSchema.Boolean,
    },
  } as JSONSchema.Object,
};

const store = new Store<DesktopConfig>({
  schema,
  defaults: {
    firstLaunch: true,
    customFrame: true,
    minimiseToTray: true,
    startMinimisedToTray: false,
    spellchecker: true,
    hardwareAcceleration: true,
    discordRpc: false,
    activity: true,
    activityDetails: true,
    activityHidden: [],
    overlay: true,
    overlayWithoutGame: false,
    overlaySpeakingOnly: false,
    overlayNames: "always",
    overlayAvatarSize: "large",
    overlayOpacity: 55,
    overlayHotkey: "Shift+`",
    overlayPosition: null,
    windowState: {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      isMaximised: false,
    },
  },
});

// zz: the activity module follows its settings (no import cycle this way)
let activityListener: (() => void) | undefined;
export function onActivityConfig(listener: () => void) {
  activityListener = listener;
}

// zz: and so does the overlay
let overlayListener: (() => void) | undefined;
export function onOverlayConfig(listener: () => void) {
  overlayListener = listener;
}

/**
 * Shim for `electron-store` because typings are broken
 */
class Config {
  get snapshot(): DesktopConfig {
    return {
      firstLaunch: this.firstLaunch,
      customFrame: this.customFrame,
      minimiseToTray: this.minimiseToTray,
      startMinimisedToTray: this.startMinimisedToTray,
      spellchecker: this.spellchecker,
      hardwareAcceleration: this.hardwareAcceleration,
      discordRpc: this.discordRpc,
      activity: this.activity,
      activityDetails: this.activityDetails,
      activityHidden: this.activityHidden,
      overlay: this.overlay,
      overlayWithoutGame: this.overlayWithoutGame,
      overlaySpeakingOnly: this.overlaySpeakingOnly,
      overlayNames: this.overlayNames,
      overlayAvatarSize: this.overlayAvatarSize,
      overlayOpacity: this.overlayOpacity,
      overlayHotkey: this.overlayHotkey,
      overlayPosition: this.overlayPosition,
      windowState: this.windowState,
    };
  }

  sync() {
    mainWindow.webContents.send("config", this.snapshot);
  }

  get firstLaunch() {
    return (store as never as { get(k: string): boolean }).get("firstLaunch");
  }

  set firstLaunch(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "firstLaunch",
      value,
    );

    this.sync();
  }

  get customFrame() {
    return (store as never as { get(k: string): boolean }).get("customFrame");
  }

  set customFrame(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "customFrame",
      value,
    );

    this.sync();
  }

  get minimiseToTray() {
    return (store as never as { get(k: string): boolean }).get(
      "minimiseToTray",
    );
  }

  set minimiseToTray(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "minimiseToTray",
      value,
    );

    this.sync();
  }

  get startMinimisedToTray() {
    return (store as never as { get(k: string): boolean }).get(
      "startMinimisedToTray",
    );
  }

  set startMinimisedToTray(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "startMinimisedToTray",
      value,
    );

    this.sync();
  }

  get spellchecker() {
    return (store as never as { get(k: string): boolean }).get("spellchecker");
  }

  set spellchecker(value: boolean) {
    mainWindow.webContents.session.setSpellCheckerEnabled(value);

    (store as never as { set(k: string, value: boolean): void }).set(
      "spellchecker",
      value,
    );

    this.sync();
  }

  get hardwareAcceleration() {
    return (store as never as { get(k: string): boolean }).get(
      "hardwareAcceleration",
    );
  }

  set hardwareAcceleration(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "hardwareAcceleration",
      value,
    );

    this.sync();
  }

  get discordRpc() {
    return (store as never as { get(k: string): boolean }).get("discordRpc");
  }

  set discordRpc(value: boolean) {
    // Discord Rich Presence is disabled in this build: only ever tear it down
    if (!value) {
      destroyDiscordRpc();
    }

    (store as never as { set(k: string, value: boolean): void }).set(
      "discordRpc",
      value,
    );

    this.sync();
  }

  get activity() {
    return (store as never as { get(k: string): boolean }).get("activity");
  }

  set activity(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "activity",
      value,
    );

    this.sync();
    activityListener?.();
  }

  get activityDetails() {
    return (store as never as { get(k: string): boolean }).get(
      "activityDetails",
    );
  }

  set activityDetails(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "activityDetails",
      value,
    );

    this.sync();
    activityListener?.();
  }

  get activityHidden() {
    return (store as never as { get(k: string): string[] }).get(
      "activityHidden",
    );
  }

  set activityHidden(value: string[]) {
    (store as never as { set(k: string, value: string[]): void }).set(
      "activityHidden",
      value.filter((name) => typeof name === "string").slice(0, 200),
    );

    this.sync();
    activityListener?.();
  }

  get overlay() {
    return (store as never as { get(k: string): boolean }).get("overlay");
  }

  set overlay(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "overlay",
      value,
    );

    this.sync();
    activityListener?.();
    overlayListener?.();
  }

  get overlayWithoutGame() {
    return (store as never as { get(k: string): boolean }).get(
      "overlayWithoutGame",
    );
  }

  set overlayWithoutGame(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "overlayWithoutGame",
      value,
    );

    this.sync();
    activityListener?.();
    overlayListener?.();
  }

  get overlaySpeakingOnly() {
    return (store as never as { get(k: string): boolean }).get(
      "overlaySpeakingOnly",
    );
  }

  set overlaySpeakingOnly(value: boolean) {
    (store as never as { set(k: string, value: boolean): void }).set(
      "overlaySpeakingOnly",
      value,
    );

    this.sync();
    activityListener?.();
    overlayListener?.();
  }

  get overlayNames() {
    return (
      store as never as { get(k: string): DesktopConfig["overlayNames"] }
    ).get("overlayNames");
  }

  set overlayNames(value: DesktopConfig["overlayNames"]) {
    const clean = (["always", "speaking", "never"] as const).find(
      (v) => v === value,
    );
    if (clean === undefined) return;
    (
      store as never as {
        set(k: string, value: DesktopConfig["overlayNames"]): void;
      }
    ).set("overlayNames", clean);

    this.sync();
    overlayListener?.();
  }

  get overlayAvatarSize() {
    return (
      store as never as { get(k: string): DesktopConfig["overlayAvatarSize"] }
    ).get("overlayAvatarSize");
  }

  set overlayAvatarSize(value: DesktopConfig["overlayAvatarSize"]) {
    const clean = (["large", "small"] as const).find((v) => v === value);
    if (clean === undefined) return;
    (
      store as never as {
        set(k: string, value: DesktopConfig["overlayAvatarSize"]): void;
      }
    ).set("overlayAvatarSize", clean);

    this.sync();
    overlayListener?.();
  }

  get overlayOpacity() {
    return (store as never as { get(k: string): number }).get("overlayOpacity");
  }

  set overlayOpacity(value: number) {
    const clean = Number.isFinite(value)
      ? Math.round(Math.min(100, Math.max(20, value)))
      : undefined;
    if (clean === undefined) return;
    (store as never as { set(k: string, value: number): void }).set(
      "overlayOpacity",
      clean,
    );

    this.sync();
    overlayListener?.();
  }

  get overlayHotkey() {
    return (store as never as { get(k: string): string }).get("overlayHotkey");
  }

  set overlayHotkey(value: string) {
    const clean =
      typeof value === "string" && value.length <= 64 ? value : undefined;
    if (clean === undefined) return;
    (store as never as { set(k: string, value: string): void }).set(
      "overlayHotkey",
      clean,
    );

    this.sync();
    overlayListener?.();
  }

  get overlayPosition() {
    return (
      store as never as { get(k: string): DesktopConfig["overlayPosition"] }
    ).get("overlayPosition");
  }

  set overlayPosition(value: DesktopConfig["overlayPosition"]) {
    (
      store as never as {
        set(k: string, value: DesktopConfig["overlayPosition"]): void;
      }
    ).set(
      "overlayPosition",
      value && Number.isFinite(value.x) && Number.isFinite(value.y)
        ? { x: Math.round(value.x), y: Math.round(value.y) }
        : null,
    );

    this.sync();
    overlayListener?.();
  }

  get windowState() {
    return (
      store as never as { get(k: string): DesktopConfig["windowState"] }
    ).get("windowState");
  }

  set windowState(value: DesktopConfig["windowState"]) {
    (
      store as never as {
        set(k: string, value: DesktopConfig["windowState"]): void;
      }
    ).set("windowState", value);

    this.sync();
  }
}

export const config = new Config();

ipcMain.on("config", (_, newConfig: Partial<DesktopConfig>) => {
  console.info("Received new configuration", newConfig);
  Object.entries(newConfig).forEach(
    ([key, value]) => (config[key as keyof DesktopConfig] = value as never),
  );
});

ipcMain.on("config:sync", (event) => {
  event.returnValue = config.snapshot;
});
