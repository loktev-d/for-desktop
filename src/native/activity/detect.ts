import { readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import type { DetectableGame, RunningGame } from "@vencord/game-detection";
import { app } from "electron";

/**
 * zz: running games from the process list, matched against Discord's
 * database of games by @vencord/game-detection (native, reads the process
 * list through the OS, no external programs)
 *
 * The database comes from our server: discord.com is blocked for our users.
 */

export const API = "https://stoat.zz.dvp.flant.dev/discord/api/v9";
const DATABASE_URL = `${API}/applications/detectable`;
const DATABASE_MAX_AGE = 24 * 60 * 60 * 1000;
const SCAN_INTERVAL = 15_000;

export type { RunningGame };

type Native = typeof import("@vencord/game-detection");

/**
 * The addon of this platform, copied next to the main bundle by
 * vite.main.config.ts (unpacked from the asar)
 */
function loadNative(): Native | undefined {
  const file = path.join(
    __dirname,
    "game-detection",
    `${process.platform}-${process.arch}.node`,
  );
  try {
    return createRequire(__filename)(file) as Native;
  } catch (e) {
    console.warn("[activity] no game detection on this platform:", e);
  }
}

/**
 * Database from the cache, refreshed once a day
 */
async function loadDatabase(): Promise<
  (DetectableGame & { icon_hash?: string })[]
> {
  const cache = path.join(app.getPath("userData"), "detectable.json");
  const stats = await stat(cache).catch(() => null);

  if (!stats || Date.now() - stats.mtimeMs > DATABASE_MAX_AGE) {
    try {
      const res = await fetch(DATABASE_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await writeFile(cache, await res.text());
    } catch (e) {
      console.warn("[activity] database not updated, using the cache:", e);
    }
  }

  return JSON.parse(await readFile(cache, "utf8"));
}

export interface GameInfo {
  name: string;
  icon?: string;
}

/**
 * Scans every 15 seconds while started; games keep the time they were
 * first seen
 */
export function createGameDetection(
  onChange: (games: (RunningGame & { since: number })[]) => void,
) {
  let native: Native | undefined;
  let timer: NodeJS.Timeout | undefined;
  let wanted = false;
  let running = new Map<number, RunningGame & { since: number }>();
  const info = new Map<string, GameInfo>();

  // loaded on the first start: nothing to do while the feature is off
  let init: Promise<void> | undefined;
  const load = async () => {
    native = loadNative();
    if (!native) return;

    const database = await loadDatabase();
    for (const game of database) {
      info.set(game.id, { name: game.name, icon: game.icon_hash });
    }
    native.setDetectableDatabase(
      database.map(({ id, name, executables, third_party_skus }) => ({
        id,
        name,
        executables,
        third_party_skus,
      })),
    );
  };

  async function scan() {
    if (!native) return;
    try {
      const found = await native.getRunningGames();
      if (!wanted) return;
      const next = new Map<number, RunningGame & { since: number }>();
      for (const game of found) {
        // A game can have multiple instances or restart between scans.
        const old = running.get(game.pid);
        next.set(
          game.pid,
          old?.id === game.id ? old : { ...game, since: Date.now() },
        );
      }

      const changed =
        next.size !== running.size ||
        [...next].some(([pid, game]) => running.get(pid) !== game);
      running = next;
      if (changed) onChange([...running.values()]);
    } catch (e) {
      console.error("[activity] scan failed:", e);
    }
  }

  return {
    /** Name and icon of a game by its Discord application id */
    info: (id: string) => info.get(id),
    async start() {
      wanted = true;
      init ??= load().catch((e) => {
        native = undefined;
        console.error("[activity] game detection failed to start:", e);
      });
      await init;
      if (!wanted || timer || !native) return;
      timer = setInterval(scan, SCAN_INTERVAL);
      void scan();
    },
    stop() {
      wanted = false;
      clearInterval(timer);
      timer = undefined;
      if (running.size) {
        running = new Map();
        onChange([]);
      }
    },
  };
}
