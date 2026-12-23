// @ts-check
import { defineConfig } from "astro/config";

// `npm run dev` talks to the Rust server for the API; production is served by Rust itself.
export default defineConfig({
  vite: {
    server: {
      proxy: {
        "/v1": "http://127.0.0.1:8020",
        "/health": "http://127.0.0.1:8020",
      },
    },
  },
});
