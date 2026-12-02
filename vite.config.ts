import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  optimizeDeps: { entries: ["index.html"] },
  server: { port: 1421, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: { target: "es2021", minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild", sourcemap: !!process.env.TAURI_ENV_DEBUG }
});

