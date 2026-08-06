import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4318,
    allowedHosts: ["bjut.localhost", "bjut.com"],
    proxy: {
      "/api": "http://127.0.0.1:4319",
    },
  },
});
