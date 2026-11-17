import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";

const apiProxy: ProxyOptions = {
  target: "http://127.0.0.1:8787",
  changeOrigin: true,
  // SSE / long-lived event streams drop when the gateway restarts; don't kill Vite.
  configure: (proxy) => {
    proxy.on("error", (err, _req, res) => {
      console.warn(`[vite] api proxy error: ${err.message}`);
      if (res && "writeHead" in res && !res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.end("Bad gateway");
      }
    });
  },
};

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": apiProxy,
    },
  },
});
