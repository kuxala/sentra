import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const DEFAULT_FE_PORT = 5180;
const DEFAULT_API_PORT = 5181;

function portFromEnv({ name, fallback }: { name: string; fallback: number }): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be a port number, got ${process.env[name]}`);
  return value;
}

const frontendPort = portFromEnv({ name: "FE_PORT", fallback: DEFAULT_FE_PORT });
const apiPort = portFromEnv({ name: "API_PORT", fallback: DEFAULT_API_PORT });

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: frontendPort,
    strictPort: true,
    // The dashboard reads runs only through the API. `/api/runs` -> `http://127.0.0.1:<API_PORT>/runs`.
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
