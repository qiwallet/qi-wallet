// Builds the extension into dist/. With --zip it also writes the package the web store takes.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { zip } from "./zip.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "..", "web", "public");
const dist = join(root, "dist");
const release = join(root, "release");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const shared = { configFile: false, root, logLevel: "warn", define: { "process.env.NODE_ENV": JSON.stringify("production") } };
const output = { outDir: dist, emptyOutDir: false, target: "chrome116", sourcemap: false, modulePreload: false, reportCompressedSize: false };

/** A classic script in one file: content scripts and the worker cannot load chunks. */
const script = (name, entry) =>
  build({
    ...shared,
    publicDir: false,
    build: { ...output, lib: { entry: join(root, "src", entry), formats: ["iife"], name: "qi", fileName: () => `${name}.js` } },
  });

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
await build({ ...shared, publicDir: join(root, "public"), plugins: [react()], build: output });
await Promise.all([script("background", "background/index.ts"), script("content", "page/content.ts"), script("inpage", "page/inpage.ts")]);

cpSync(join(web, "fonts"), join(dist, "fonts"), { recursive: true });
mkdirSync(join(dist, "brand"), { recursive: true });
cpSync(join(web, "brand", "app-icon-192.png"), join(dist, "brand", "app-icon-192.png"));

const manifest = JSON.parse(readFileSync(join(root, "src", "manifest.json"), "utf8"));
writeFileSync(join(dist, "manifest.json"), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);

if (process.argv.includes("--zip")) {
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .map((path) => ({ name: relative(dist, path).split(sep).join("/"), data: readFileSync(path) }));
  const bytes = zip(files);
  mkdirSync(release, { recursive: true });
  const name = `qi-wallet-extension-${version}.zip`;
  writeFileSync(join(release, name), bytes);
  process.stdout.write(`${name} ${files.length} files ${bytes.length} bytes sha256 ${createHash("sha256").update(bytes).digest("hex")}\n`);
}
