import { fileURLToPath } from "node:url";
import { build, createServer } from "vite";
import { chromium } from "playwright";

const benchmark = process.argv[2];
if (!["graphic", "smart", "update"].includes(benchmark)) throw new Error("Unknown benchmark");

const production = process.argv.includes("--production");
const dense = process.argv.includes("--dense");
const heap = process.argv.includes("--heap");
if ((heap && benchmark !== "update") || (dense && benchmark !== "graphic")) {
  throw new Error("Use --heap with bench:update and --dense with bench:graphic.");
}
const config = {
  configFile: false,
  root: fileURLToPath(new URL("..", import.meta.url)),
  logLevel: "error",
};
const browser = await chromium.launch({ headless: true });
let server;
try {
  const page = await browser.newPage();
  const entry = `benchmarks/${benchmark}.ts`;
  if (production) {
    const output = await build({
      ...config,
      define: { "process.env.NODE_ENV": '"production"' },
      build: {
        write: false,
        lib: { entry, formats: ["iife"], name: "Benchmark" },
      },
    });
    const bundle = Array.isArray(output) ? output[0] : output;
    await page.addScriptTag({ content: bundle.output.find((item) => item.type === "chunk").code });
  } else {
    server = await createServer({
      ...config,
      server: { host: "127.0.0.1", port: 0 },
      plugins: [
        {
          name: "chart-benchmark",
          configureServer(server) {
            server.middlewares.use("/__benchmark__", (_request, response) => {
              response.setHeader("Content-Type", "text/html");
              response.end("<!doctype html><html><body></body></html>");
            });
          },
        },
      ],
    });
    await server.listen();
    await page.goto(`${server.resolvedUrls.local[0]}__benchmark__`);
  }
  if (heap) {
    const session = await page.context().newCDPSession(page);
    await page.exposeFunction("readHeap", async () => {
      await session.send("HeapProfiler.collectGarbage");
      return (await session.send("Runtime.getHeapUsage")).usedSize;
    });
  }
  const results = await page.evaluate(
    async ({ entry, dense }) => {
      const { run } = window.Benchmark ?? (await import(`/${entry}`));
      return run({ dense, readHeap: window.readHeap });
    },
    { entry, dense },
  );
  console.log(JSON.stringify({ chromium: browser.version(), production, ...results }, null, 2));
} finally {
  await browser.close();
  await server?.close();
}
