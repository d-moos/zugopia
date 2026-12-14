import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { zugopiaStudioPlugin } from "./vite-plugin-zugopia-studio";

const contentRoot = path.resolve(__dirname, "../content");

export default defineConfig({
  plugins: [react(), zugopiaStudioPlugin(contentRoot)],
  server: {
    port: 5173,
    host: true,
    fs: {
      allow: [path.resolve(__dirname, "..")],
    },
  },
});
