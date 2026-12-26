import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // The cluster's nginx answers /api; `npm run dev` borrows it.
  server: {proxy: {"/api": {target: "https://activity.eduuh.com", changeOrigin: true}, "/apps.json": {target: "https://activity.eduuh.com", changeOrigin: true}}},
});
