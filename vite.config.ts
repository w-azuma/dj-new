import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 開発中は /api を Node サーバー(8787)に転送する。APIキーはサーバー側だけで使う。
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://localhost:8787" } },
});
