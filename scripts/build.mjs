/** Build dist/ for LearnHarness: main.js (browser ESM), backend.cjs (Node CJS), styles.css, board assets, licenses. */
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
const cm = path.join(root, "node_modules", "cm-chessboard");

// Never build into a symlink or over plugin data (dist/ and data/ are siblings in an installed plugin).
try {
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a linked dist/.");
  if (fs.existsSync(path.join(output, "data"))) throw new Error("Refusing to build over dist/data/. Move it out of dist/ first.");
} catch (error) { if (error.code !== "ENOENT") throw error; }
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = { bundle: true, target: "es2022", minify: true, legalComments: "eof", logLevel: "warning", absWorkingDir: root };
const frontend = await build({ ...common, entryPoints: { main: "src/frontend/main.ts" }, outdir: output, format: "esm", platform: "browser", metafile: true });
const backend = await build({ ...common, entryPoints: ["src/backend/backend.ts"], outfile: path.join(output, "backend.cjs"), format: "cjs", platform: "node", target: "node20", metafile: true });

// One stylesheet: cm-chessboard base + extensions, then ours (ours wins).
const css = [
  "assets/chessboard.css",
  "assets/extensions/arrows/arrows.css",
  "assets/extensions/markers/markers.css",
  "assets/extensions/promotion-dialog/promotion-dialog.css",
].map(file => fs.readFileSync(path.join(cm, file), "utf8").replace(/\/\*# sourceMappingURL=.*?\*\//g, ""));
css.push(fs.readFileSync(path.join(root, "src/frontend/styles.css"), "utf8"));
fs.writeFileSync(path.join(output, "styles.css"), css.join("\n"));

// Board sprites, resolved at runtime relative to main.js. Only the standard (Cburnett) piece set ships.
for (const file of ["pieces/standard.svg", "extensions/arrows/arrows.svg", "extensions/markers/markers.svg"]) {
  const target = path.join(output, "assets", file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(cm, "assets", file), target);
}

for (const file of ["manifest.json", "README.md", "LICENSE", "THIRD-PARTY.md"]) {
  if (fs.existsSync(path.join(root, file))) fs.copyFileSync(path.join(root, file), path.join(output, file));
}

// Full license text of every npm package actually bundled.
const packages = new Map();
for (const metafile of [frontend.metafile, backend.metafile]) {
  for (const input of Object.keys(metafile.inputs)) {
    if (!input.includes("node_modules/")) continue;
    let directory = path.dirname(path.resolve(root, input));
    while (directory !== path.dirname(directory)) {
      const manifest = path.join(directory, "package.json");
      if (fs.existsSync(manifest)) {
        const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
        if (pkg.name && pkg.version) {
          const licenses = fs.readdirSync(directory).filter(name => /^(licen[sc]e|copying)(\.|$)/i.test(name));
          packages.set(`${pkg.name}@${pkg.version}`, `${pkg.name}@${pkg.version} (${pkg.license ?? "see license"})\n\n${licenses.map(name => fs.readFileSync(path.join(directory, name), "utf8")).join("\n")}`);
          break;
        }
      }
      directory = path.dirname(directory);
    }
  }
}
fs.writeFileSync(path.join(output, "THIRD-PARTY-LICENSES.txt"), [...packages.values()].join("\n\n----------------------------------------\n\n") + "\n");

const size = file => fs.statSync(path.join(output, file)).size;
console.log(`Built ${output}`);
console.log(`main.js ${size("main.js")} B · backend.cjs ${size("backend.cjs")} B · styles.css ${size("styles.css")} B · bundled packages: ${[...packages.keys()].join(", ")}`);
