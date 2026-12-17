import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { darkTwin } from "./src/dark.js";

// The built app goes to ui/dist; the hq server serves index.html and /assets/* from there.
// In development `npm run dev -w ui` passes the API to an hq server on AVS_HQ (default http://127.0.0.1:8790).
const api = process.env.AVS_HQ ?? "http://127.0.0.1:8790";
const routes = ["/situation", "/files", "/file", "/thread", "/project", "/probes", "/probe", "/runs", "/folders", "/push", "/postimage", "/images", "/icon.jpg", "/manifest.json", "/sw.js", "/signin",
  "/pause", "/resume", "/message", "/done", "/setting", "/limit", "/deadline", "/text"];

export default defineConfig({
  plugins: [react(),
    // the dark appearance is made from the light rules of styles.css on every build (src/dark.ts)
    { name: "dark-appearance", enforce: "pre", transform: (code, id) => (/\/src\/styles\.css$/.test(id) ? code + darkTwin(code) : undefined) }],
  build: { outDir: "dist", emptyOutDir: true, assetsDir: "assets" },
  server: { proxy: Object.fromEntries(routes.map((r) => [r, api])) },
});
