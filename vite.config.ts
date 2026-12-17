import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    watch: {
      // Saving clips, focus metadata, rotoscope cache, or snapshot PNGs must never trigger Vite full-page reloads.
      ignored: ["**/clips/**", "**/projects/**", "**/snapshots/**", "**/dist/**"],
    },
    proxy: {
      "/api": "http://127.0.0.1:4177",
      "/ws": {
        target: "ws://127.0.0.1:4177",
        ws: true,
      },
    },
  },
});
