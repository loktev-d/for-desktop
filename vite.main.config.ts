import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { type Plugin, defineConfig } from "vite";

// Copy the Windows badge overlays into the build output.
const copyBadges = (): Plugin => ({
  name: "stoat:copy-badges",
  apply: "build",
  closeBundle() {
    const root = this.environment.config.root;
    const src = path.join(root, "assets", "desktop", "badges");
    if (!existsSync(src)) {
      console.warn(
        `[stoat:copy-badges] ${src} not found (is the assets submodule checked out?) - skipping`,
      );
      return;
    }
    const dest = path.join(root, ".vite", "build", "badges");
    mkdirSync(dest, { recursive: true });
    for (const file of readdirSync(src)) {
      if (file.endsWith(".ico")) {
        cpSync(path.join(src, file), path.join(dest, file), {
          dereference: true,
        });
      }
    }
  },
});

// zz: the game detection addons (Node-API, one per platform) next to the
// main bundle; plugin-auto-unpack-natives keeps *.node out of the asar
const copyGameDetection = (): Plugin => ({
  name: "stoyak:copy-game-detection",
  apply: "build",
  closeBundle() {
    const root = this.environment.config.root;
    const src = path.join(
      root,
      "node_modules",
      "@vencord",
      "game-detection",
      "prebuilds",
    );
    const dest = path.join(root, ".vite", "build", "game-detection");
    mkdirSync(dest, { recursive: true });
    for (const target of readdirSync(src)) {
      cpSync(
        path.join(src, target, "rpc_native.node"),
        path.join(dest, `${target}.node`),
        { dereference: true },
      );
    }
  },
});

// https://vitejs.dev/config
export default defineConfig({
  plugins: [
    copyBadges(),
    copyGameDetection(),
    {
      name: "stoyak:stream-visibility",
      apply: "build",
      buildStart() {
        if (process.platform !== "win32") return;
        execFileSync(
          "go",
          ["build", "-trimpath", "-o", "../../.vite/visibility.exe", "."],
          {
            cwd: path.resolve("native/visibility"),
            stdio: "inherit",
          },
        );
      },
    },
  ],
  // zz: "test" builds Stoyak Test (src/flavor.ts)
  define: {
    __STOYAK_FLAVOR__: JSON.stringify(process.env.STOYAK_FLAVOR ?? ""),
  },
  build: {
    rollupOptions: {
      external: ["node-pipewire"],
    },
  },
});
