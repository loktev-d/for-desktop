import { join } from "node:path";

import { BrowserWindow, app, globalShortcut, ipcMain, screen } from "electron";

import { gamePids, isGameRunning, onGamesChange } from "../activity";
import { config, onOverlayConfig } from "../config";
import { mainWindow } from "../window";

import { createFocusWatcher } from "./focus";
import { OVERLAY_PAGE } from "./page";

/**
 * zz: in-game overlay, a transparent always-on-top window that lets clicks
 * through to the game. Nothing is injected into the game, so anti-cheats
 * have nothing to object to; it shows over borderless (and most
 * "optimised" fullscreen) games.
 *
 * The page sends who is in the call (window.native.overlay.update), Windows
 * shows it only while a recognised game has focus (unless overridden).
 * The hotkey (Shift+` by default) makes it take the mouse: move it, mute,
 * deafen, leave, change its look.
 */

export interface OverlayMember {
  id: string;
  name: string;
  avatar?: string;
  speaking?: boolean;
  muted?: boolean;
  deafened?: boolean;
  streaming?: boolean;
  self?: boolean;
}

export interface OverlayState {
  channel: string;
  server?: string;
  members: OverlayMember[];
  muted: boolean;
  deafened: boolean;
  labels?: Record<string, string>;
}

const MARGIN = 16;

let state: OverlayState | null = null;
let win: BrowserWindow | undefined;
let ready = false;
let interactive = false;
let hotkey: string | undefined;
let size = { width: 220, height: 40 };
const demo = app.commandLine.hasSwitch("overlay-demo");

const focus = createFocusWatcher(update);
let disposed = false;

/**
 * Saved position, kept on its screen, else the left edge of the primary
 * display, a third of the way down (game HUDs like the top corners)
 */
function position() {
  const saved = config.overlayPosition;
  if (saved) {
    // a card dragged flush to an edge puts the window (and its transparent
    // padding) a few pixels past it: pull it back instead of forgetting it
    const area = screen.getDisplayNearestPoint(saved).bounds;
    const near = 200;
    if (
      saved.x > area.x - near &&
      saved.y > area.y - near &&
      saved.x < area.x + area.width + near &&
      saved.y < area.y + area.height + near
    ) {
      return {
        x: Math.min(
          Math.max(saved.x, area.x - MARGIN),
          area.x + area.width - 60,
        ),
        y: Math.min(
          Math.max(saved.y, area.y - MARGIN),
          area.y + area.height - 60,
        ),
      };
    }
  }
  const bounds = screen.getPrimaryDisplay().bounds;
  return {
    x: bounds.x + MARGIN,
    y: bounds.y + Math.round(bounds.height / 3),
  };
}

function send() {
  if (!win || !ready || !state) return;
  win.webContents.send("overlay:state", {
    ...state,
    interactive,
    hotkey: hotkeyLabel(config.overlayHotkey),
    settings: {
      speakingOnly: config.overlaySpeakingOnly,
      names: config.overlayNames,
      avatarSize: config.overlayAvatarSize,
      opacity: config.overlayOpacity,
    },
  });
}

function create() {
  const { x, y } = position();
  win = new BrowserWindow({
    x,
    y,
    width: size.width,
    height: size.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    title: "Stoyak overlay",
    webPreferences: {
      // relative to `.vite/build`
      preload: join(__dirname, "overlayPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  // above fullscreen windows, on every desktop
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true);
  win.setMenu(null);

  win.on("moved", () => {
    if (!win || !interactive) return;
    const [x, y] = win.getPosition();
    config.overlayPosition = { x, y };
  });
  win.on("blur", () => {
    if (interactive) setInteractive(false);
  });
  win.on("closed", () => {
    win = undefined;
    ready = false;
    interactive = false;
  });

  ready = false;
  void win.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_PAGE)}`,
  );
}

function setInteractive(value: boolean) {
  if (!win) return;
  interactive = value;
  win.setIgnoreMouseEvents(!value);
  win.setFocusable(value);
  if (value) {
    win.focus();
  } else if (win.isFocused()) {
    win.blur();
  }
  send();
  if (!value) update();
}

/**
 * "CommandOrControl+Shift+`" as people read it: "Ctrl + Shift + `"
 */
export function hotkeyLabel(accelerator: string) {
  return accelerator
    .split(/\+(?!$)/)
    .map((key) => key.replace(/^(CommandOrControl|CmdOrCtrl|Control)$/, "Ctrl"))
    .join(" + ");
}

/**
 * Hold the hotkey only while the overlay is up: it is global and would
 * take the keys from every other app
 */
function setHotkey(on: boolean) {
  const wantedKey = on ? config.overlayHotkey : undefined;
  if (wantedKey === hotkey) return;
  if (hotkey) globalShortcut.unregister(hotkey);
  hotkey = undefined;
  if (!wantedKey) return;
  try {
    if (
      globalShortcut.register(wantedKey, () => {
        if (win?.isVisible()) setInteractive(!interactive);
      })
    ) {
      hotkey = wantedKey;
    } else {
      console.warn(`[overlay] ${wantedKey} is taken by another app`);
    }
  } catch (e) {
    console.warn(`[overlay] ${wantedKey} is not a valid hotkey:`, e);
  }
}

/**
 * Show, hide or create the window as things stand
 */
function update() {
  if (disposed) return;
  const gameOnly = !config.overlayWithoutGame && !demo;
  if (!config.overlay || !state || (gameOnly && !isGameRunning())) {
    focus.stop();
    setHotkey(false);
    win?.destroy();
    return;
  }

  const checkFocus = gameOnly && process.platform === "win32";
  if (checkFocus) focus.watch(gamePids());
  else focus.stop();

  // In edit mode the overlay itself takes focus until its blur handler runs.
  if (
    !interactive &&
    !demo &&
    (mainWindow?.isFocused() || (checkFocus && !focus.active()))
  ) {
    setHotkey(false);
    win?.hide();
    return;
  }

  if (!win) create();
  setHotkey(true);
  send();
  if (ready && !win!.isVisible()) win!.showInactive();
}

export function initOverlay() {
  ipcMain.on("overlay:update", (event, next: OverlayState | null) => {
    if (event.sender !== mainWindow?.webContents) return;
    state = next && Array.isArray(next.members) ? next : null;
    update();
  });

  ipcMain.on("overlay:ready", (event) => {
    if (!win || event.sender !== win.webContents) return;
    ready = true;
    update();
  });

  ipcMain.on("overlay:size", (event, width: number, height: number) => {
    if (!win || event.sender !== win.webContents) return;
    size = {
      width: Math.max(40, Math.min(600, Math.round(width))),
      height: Math.max(20, Math.min(900, Math.round(height))),
    };
    win.setContentSize(size.width, size.height);
  });

  ipcMain.on(
    "overlay:action",
    (event, action: string, value?: Record<string, unknown>) => {
      if (!win || event.sender !== win.webContents) return;
      if (action === "unlock") {
        setInteractive(false);
      } else if (["mute", "deafen", "leave"].includes(action)) {
        mainWindow?.webContents.send("overlay:action", action);
        if (action === "leave") setInteractive(false);
      } else if (action === "settings") {
        // the overlay page of Stoyak's settings
        setInteractive(false);
        mainWindow?.show();
        mainWindow?.focus();
        mainWindow?.webContents.send("overlay:action", "settings");
      } else if (action === "config" && value && typeof value === "object") {
        // the look, from the settings next to the card
        if ("overlayPeople" in value) {
          config.overlaySpeakingOnly = value.overlayPeople === "speaking";
        }
        if ("overlayNames" in value) {
          config.overlayNames = value.overlayNames as never;
        }
        if ("overlayAvatarSize" in value) {
          config.overlayAvatarSize = value.overlayAvatarSize as never;
        }
        if ("overlayOpacity" in value) {
          config.overlayOpacity = Number(value.overlayOpacity);
        }
      }
    },
  );

  // a reloaded page tells again once it is in a call
  mainWindow?.webContents.on("did-navigate", () => {
    state = null;
    update();
  });
  mainWindow?.on("focus", update);
  mainWindow?.on("blur", update);
  onGamesChange(update);
  onOverlayConfig(() => {
    send();
    // a new hotkey: let the old one go
    if (hotkey && hotkey !== config.overlayHotkey) setHotkey(false);
    update();
  });

  // dev: a fake call to look at the overlay without one
  // (electron-forge start -- --overlay-demo)
  if (demo) {
    let tick = 0;
    setInterval(() => {
      tick++;
      state = {
        channel: "Общий",
        server: "Наш сервер",
        muted: tick % 20 > 14,
        deafened: false,
        labels: DEMO_LABELS,
        members: [
          {
            id: "1",
            name: "RedIvan",
            speaking: tick % 4 < 2,
            streaming: true,
            avatar:
              "https://stoat.zz.dvp.flant.dev/api/users/01KG000000000000000000000/default_avatar",
          },
          { id: "2", name: "Feodoriter", muted: true },
          { id: "3", name: "kotik", speaking: tick % 3 === 0 },
          { id: "4", name: "dloktev", self: true, deafened: tick % 20 > 17 },
        ],
      };
      update();
    }, 700);
  }
}

// dev only: what the page sends, in Russian
const DEMO_LABELS: Record<string, string> = {
  mute: "Выключить микрофон",
  unmute: "Включить микрофон",
  deafen: "Выключить звук",
  undeafen: "Включить звук",
  leave: "Отключиться",
  settings: "Настройки оверлея",
  you: "ты",
  or: "или",
  back: "— назад в игру",
  mutedSelf: "Твой микрофон выключен",
  deafenedSelf: "Твой звук выключен",
  look: "Вид оверлея",
  people: "Участники",
  peopleAll: "Все",
  peopleSpeaking: "Только говорящие",
  names: "Ники",
  namesAlways: "Всегда",
  namesSpeaking: "У говорящих",
  namesNever: "Никогда",
  avatars: "Аватарки",
  sizeLarge: "Крупные",
  sizeSmall: "Мелкие",
  opacity: "Прозрачность",
  allSettings: "Все настройки оверлея",
};

export function destroyOverlay() {
  disposed = true;
  focus.stop();
  setHotkey(false);
  win?.destroy();
}
