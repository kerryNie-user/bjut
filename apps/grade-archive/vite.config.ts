import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "backend/target/ui-input",
    sourcemap: false,
    license: { fileName: "THIRD-PARTY.txt" },
  },
  server: {
    host: "127.0.0.1",
    port: 4318,
    allowedHosts: ["bjut.localhost", "bjut.com"],
    proxy: {
      "/api": "http://127.0.0.1:4319",
    },
  },
});
