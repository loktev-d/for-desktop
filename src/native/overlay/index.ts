import { join } from "node:path";

import { BrowserWindow, app, globalShortcut, ipcMain, screen } from "electron";

import { isGameRunning, onGamesChange } from "../activity";
import { config, onOverlayConfig } from "../config";
import { mainWindow } from "../window";

import { OVERLAY_PAGE } from "./page";

/**
 * zz: in-game overlay, a transparent always-on-top window that lets clicks
 * through to the game. Nothing is injected into the game, so anti-cheats
 * have nothing to object to; it shows over borderless (and most
 * "optimised" fullscreen) games.
 *
 * The page sends who is in the call (window.native.overlay.update), the
 * overlay shows it while a game runs and Stoyak is not in front.
 * Shift+` makes it take the mouse: move it, mute, deafen, leave.
 */

export interface OverlayMember {
  id: string;
  name: string;
  avatar?: string;
  speaking?: boolean;
  muted?: boolean;
  deafened?: boolean;
  streaming?: boolean;
}

export interface OverlayState {
  channel: string;
  members: OverlayMember[];
  muted: boolean;
  deafened: boolean;
  labels?: Record<string, string>;
}

const HOTKEY = "Shift+`";
const MARGIN = 16;

let state: OverlayState | null = null;
let win: BrowserWindow | undefined;
let ready = false;
let interactive = false;
let hotkey = false;
let size = { width: 220, height: 40 };
const demo = app.commandLine.hasSwitch("overlay-demo");

function wanted() {
  if (!config.overlay || !state) return false;
  if (!config.overlayWithoutGame && !isGameRunning() && !demo) return false;
  // Stoyak itself in front: the call is on screen already
  if (!interactive && !demo && mainWindow?.isFocused()) return false;
  return true;
}

/**
 * Saved position if it is still on a screen, else the left edge of the
 * primary display, a third of the way down (game HUDs like the top corners)
 */
function position() {
  const saved = config.overlayPosition;
  if (saved) {
    const area = screen.getDisplayNearestPoint(saved).bounds;
    if (
      saved.x >= area.x &&
      saved.y >= area.y &&
      saved.x < area.x + area.width - 40 &&
      saved.y < area.y + area.height - 40
    ) {
      return saved;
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
    speakingOnly: config.overlaySpeakingOnly,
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

function setHotkey(on: boolean) {
  if (on === hotkey) return;
  hotkey = on;
  if (on) {
    const ok = globalShortcut.register(HOTKEY, () => {
      if (win?.isVisible()) setInteractive(!interactive);
    });
    if (!ok) console.warn(`[overlay] ${HOTKEY} is taken by another app`);
  } else {
    globalShortcut.unregister(HOTKEY);
  }
}

/**
 * Show, hide or create the window as things stand
 */
function update() {
  if (!wanted()) {
    setHotkey(false);
    // a closed window costs no memory while no game runs
    win?.destroy();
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

  ipcMain.on("overlay:action", (event, action: string) => {
    if (!win || event.sender !== win.webContents) return;
    if (action === "unlock") {
      setInteractive(false);
    } else if (["mute", "deafen", "leave"].includes(action)) {
      mainWindow?.webContents.send("overlay:action", action);
      if (action === "leave") setInteractive(false);
    }
  });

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
    update();
  });

  // dev: a fake call to look at the overlay without one
  // (electron-forge start -- --overlay-demo)
  if (demo) {
    let tick = 0;
    setInterval(() => {
      tick++;
      state = {
        channel: "Голосовой",
        muted: false,
        deafened: false,
        labels: {
          mute: "Выключить микрофон",
          deafen: "Выключить звук",
          leave: "Отключиться",
          hint: "Shift+` или Esc — назад в игру",
        },
        members: [
          {
            id: "1",
            name: "loktev",
            speaking: tick % 4 < 2,
            avatar:
              "https://stoat.zz.dvp.flant.dev/api/users/01KG000000000000000000000/default_avatar",
          },
          { id: "2", name: "Друг с длинным ником", muted: true },
          { id: "3", name: "kot", speaking: tick % 3 === 0, streaming: true },
          { id: "4", name: "deaf", deafened: true },
        ],
      };
      update();
    }, 700);
  }
}

export function destroyOverlay() {
  setHotkey(false);
  win?.destroy();
}
