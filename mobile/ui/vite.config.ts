import { defineConfig, transformWithEsbuild } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

const webViewTarget = "chrome58";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [react(), {
    name: "android-classic-entry",
    async generateBundle() {
      for (const fileName of ["media-probe.js", "web-download-links.js"]) {
        const path = fileURLToPath(new URL("./" + fileName, import.meta.url));
        const source = await readFile(path, "utf8");
        const compiled = await transformWithEsbuild(source, path, { target: webViewTarget });
        this.emitFile({ type: "asset", fileName, source: compiled.code });
      }
    },
    transformIndexHtml: {
      order: "post",
      handler: html => html.replace(/<script type="module" crossorigin src=/g, "<script defer src=")
    }
  }],
  build: {
    target: webViewTarget,
    modulePreload: false,
    rollupOptions: { output: { format: "iife", inlineDynamicImports: true } },
    outDir: fileURLToPath(new URL("../app/build/generated/webAssets/", import.meta.url)),
    emptyOutDir: true,
    assetsInlineLimit: 0
  }
});
