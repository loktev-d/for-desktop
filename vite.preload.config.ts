import { defineConfig } from "vite";

// https://vitejs.dev/config
export default defineConfig({
  define: {
    __STOYAK_FLAVOR__: JSON.stringify(process.env.STOYAK_FLAVOR ?? ""),
  },
});
