// Bundles the API and the workspace packages into one ESM file. sharp stays outside the bundle:
// it loads a native library, so the runtime image installs it on its own.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [join(here, "src/main.ts")],
  outfile: join(here, "dist/server.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
  external: ["sharp"],
  // CommonJS dependencies call require(); an ESM bundle has to provide it.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
});
