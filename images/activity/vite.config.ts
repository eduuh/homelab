import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // `npm run dev` borrows the cluster's nginx for /api: kubectl -n glance port-forward svc/activity 8080:80
  server: {proxy: Object.fromEntries(["/api", "/apps.json"].map(p => [p, "http://127.0.0.1:8080"]))},
});
