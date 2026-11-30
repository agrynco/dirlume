import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: [
    { find: /^buffer$/, replacement: "buffer/" },
    { find: /^string_decoder$/, replacement: "string_decoder/" },
  ] },
  clearScreen: false,
  build: { sourcemap: "hidden" },
  server: {
    host: "127.0.0.1",
    port: 1421,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});
