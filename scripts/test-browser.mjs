import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Each run uses its own loopback listener, even if a developer has Vite open.
const root = fileURLToPath(new URL("../", import.meta.url));
const server = await createServer({
  root,
  logLevel: "warn",
  cacheDir: "node_modules/.vite-browser-tests",
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
});

try {
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const child = spawn(process.env.PYTHON || "python", ["-u", "tests/run-browser.py", ...process.argv.slice(2)], {
    cwd: root,
    env: { ...process.env, QUILLA_TEST_URL: url.replace(/\/$/, ""), PYTHONUTF8: "1" },
    stdio: "inherit",
  });
  const [status] = await once(child, "close");
  process.exitCode = status ?? 1;
} finally {
  await server.close();
}
