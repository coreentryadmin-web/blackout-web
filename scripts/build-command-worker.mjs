// Bundles src/worker/command-center.ts into dist/command-worker.mjs.
import { build } from "esbuild";

await build({
  entryPoints: ["src/worker/command-center.ts"],
  outfile: "dist/command-worker.mjs",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  tsconfig: "tsconfig.json",
  sourcemap: "inline",
  // Makes the "server-only" guard an empty module, as it is inside Next.
  conditions: ["react-server"],
  // Optional native add-ons; every one of these packages works without them.
  external: ["pg-native", "bufferutil", "utf-8-validate", "sharp", "@sentry/nextjs"],
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
