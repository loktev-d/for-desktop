import { ipcMain } from "electron";

import { config, onActivityConfig } from "../config";
import { mainWindow } from "../window";

import { API, RunningGame, createGameDetection } from "./detect";
import { RpcActivity, createRpcServer } from "./rpc";

/**
 * zz: what the user is playing, for the page to send to our server
 * (PUT /users/@me/zz_activity, same shape as status.activity there)
 *
 * Rich Presence from a game wins over a game found in the process list.
 */
export interface Activity {
  name: string;
  details?: string;
  state?: string;
  started_at?: string;
  application_id?: string;
  icon?: string;
  large_image?: string;
  large_text?: string;
  small_image?: string;
  small_text?: string;
}

const rpcActivities = new Map<
  number,
  { clientId: string; activity: RpcActivity; at: number; pid?: number }
>();
let games: (RunningGame & { since: number })[] = [];
let current: Activity | null = null;
let sent = "null";

const detection = createGameDetection((found) => {
  games = found;
  update();
  gamesListener?.();
});

// zz: the overlay shows up while a game runs
let gamesListener: (() => void) | undefined;
export function onGamesChange(listener: () => void) {
  gamesListener = listener;
}

/**
 * A game in the process list or talking Rich Presence to us, hidden from
 * the activity or not
 */
export function isGameRunning() {
  return games.length > 0 || rpcActivities.size > 0;
}

// Keep PIDs in the main process. They are never part of public activity.
export function gamePids() {
  const ids = new Set(games.map((game) => game.pid));
  for (const { pid } of rpcActivities.values()) {
    if (pid) ids.add(pid);
  }
  return [...ids]
    .filter((pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff)
    .sort((a, b) => a - b);
}

let rpcServer: ReturnType<typeof createRpcServer> | undefined;

// application name / icon and Rich Presence asset ids, from our proxy
const apps = new Map<string, { name?: string; icon?: string } | null>();
const assets = new Map<string, Map<string, string> | null>();

function fetchJson<T>(url: string): Promise<T | null> {
  return fetch(url)
    .then((res) => (res.ok ? (res.json() as Promise<T>) : null))
    .catch(() => null);
}

/**
 * Name and icon of a Rich Presence application, asked once
 */
function appInfo(id: string) {
  const known = detection.info(id);
  if (known) return known;
  if (!apps.has(id)) {
    apps.set(id, null);
    fetchJson<{ name?: string; icon?: string }>(
      `${API}/applications/${id}/rpc`,
    ).then((app) => {
      apps.set(id, app && { name: app.name, icon: app.icon });
      update();
    });
  }
  return apps.get(id) ?? undefined;
}

/**
 * A Rich Presence image key as our server stores it: an asset id, or an
 * "mp:" media key; image names are looked up in the app's asset list
 */
function assetKey(appId: string, key?: string) {
  if (!key) return;
  if (/^[0-9]+$/.test(key) || key.startsWith("mp:external/")) return key;
  if (/^https?:/.test(key)) return; // turning URLs into media keys needs a Discord token

  if (!assets.has(appId)) {
    assets.set(appId, null);
    fetchJson<{ id: string; name: string }[]>(
      `${API}/oauth2/applications/${appId}/assets`,
    ).then((list) => {
      assets.set(
        appId,
        new Map((list ?? []).map((asset) => [asset.name, asset.id])),
      );
      update();
    });
  }
  return assets.get(appId)?.get(key);
}

const cut = (text?: string, max = 128) =>
  text?.trim() ? text.trim().slice(0, max) : undefined;

const iso = (ms: number) => new Date(ms).toISOString();

function compute(): Activity | null {
  if (!config.activity) return null;

  let activity: Activity | undefined;

  const latest = [...rpcActivities.values()].sort((a, b) => b.at - a.at)[0];
  if (latest) {
    const app = appInfo(latest.clientId);
    const rpc = latest.activity;
    if (app?.name) {
      // some SDKs send seconds
      let start = rpc.timestamps?.start;
      if (start && start < 1e12) start *= 1000;
      start ??= games.find((game) => game.id === latest.clientId)?.since;

      activity = {
        name: app.name,
        details: cut(rpc.details),
        state: cut(rpc.state),
        started_at: start ? iso(start) : undefined,
        application_id: latest.clientId,
        icon: app.icon,
        large_image: assetKey(latest.clientId, rpc.assets?.large_image),
        large_text: cut(rpc.assets?.large_text),
        small_image: assetKey(latest.clientId, rpc.assets?.small_image),
        small_text: cut(rpc.assets?.small_text),
      };
    }
  }

  if (!activity) {
    const game = games.find(
      (game) => !config.activityHidden.includes(game.name),
    );
    if (!game) return null;
    activity = {
      name: game.name,
      started_at: iso(game.since),
      application_id: game.id,
      icon: detection.info(game.id)?.icon,
    };
  }

  if (config.activityHidden.includes(activity.name)) return null;

  if (!config.activityDetails) {
    activity = {
      name: activity.name,
      started_at: activity.started_at,
      application_id: activity.application_id,
      icon: activity.icon,
    };
  }

  activity.name = cut(activity.name)!;
  // the server takes no empty strings and no nulls
  return Object.fromEntries(
    Object.entries(activity).filter(([, value]) => value),
  ) as unknown as Activity;
}

function update() {
  current = compute();
  const json = JSON.stringify(current);
  if (json === sent) return;
  sent = json;
  mainWindow?.webContents.send("activity", current);
}

/**
 * Start or stop listening as the setting says
 */
function apply() {
  if (config.activity) {
    rpcServer ??= createRpcServer({
      onActivity(socketId, clientId, activity, pid) {
        if (activity) {
          rpcActivities.set(socketId, {
            clientId,
            activity,
            at: Date.now(),
            pid,
          });
        } else {
          rpcActivities.delete(socketId);
        }
        update();
        gamesListener?.();
      },
      onClose(socketId) {
        if (rpcActivities.delete(socketId)) {
          update();
          gamesListener?.();
        }
      },
    });
  } else {
    rpcServer?.close();
    rpcServer = undefined;
    rpcActivities.clear();
  }

  // the overlay needs the process list too
  if (config.activity || config.overlay) {
    void detection.start();
  } else {
    detection.stop();
    games = [];
  }
  update();
  gamesListener?.();
}

export function initActivity() {
  ipcMain.handle("activity:get", () => current);
  onActivityConfig(apply);
  apply();
}

export function destroyActivity() {
  rpcServer?.close();
  detection.stop();
}
