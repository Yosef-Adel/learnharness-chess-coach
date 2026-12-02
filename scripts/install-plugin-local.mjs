/**
 * Copy the built dist/ into <plugins-directory>/chess-coach/dist, preserving the sibling data/ folder.
 * Usage: npm run install:local -- "<plugins directory from Settings → Community plugins>"
 */
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");
const target = process.argv[2];
if (!target) {
  console.error('Usage: npm run install:local -- "<plugins directory>"');
  process.exit(1);
}
const pluginsDir = path.resolve(target);
if (!fs.existsSync(pluginsDir) || !fs.statSync(pluginsDir).isDirectory()) {
  console.error(`Plugins directory not found: ${pluginsDir}`);
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8"));
for (const entry of [manifest.main, manifest.backend, manifest.styles].filter(Boolean)) {
  if (!fs.existsSync(path.join(dist, entry))) { console.error(`dist/ is missing ${entry}. Run npm run build.`); process.exit(1); }
}
const pluginDir = path.join(pluginsDir, manifest.id);
const installed = path.join(pluginDir, "dist");
for (const candidate of [pluginDir, installed]) {
  if (fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) { console.error(`Refusing to install through a symlink: ${candidate}`); process.exit(1); }
}
if (path.resolve(installed) === path.resolve(dist)) { console.log("dist/ is already the installed location; nothing to copy."); process.exit(0); }

fs.mkdirSync(pluginDir, { recursive: true });
const staging = path.join(pluginDir, `.dist-staging-${process.pid}`);
const backup = path.join(pluginDir, `.dist-previous-${process.pid}`);
fs.rmSync(staging, { recursive: true, force: true });
fs.cpSync(dist, staging, { recursive: true });
try {
  if (fs.existsSync(installed)) fs.renameSync(installed, backup);
  fs.renameSync(staging, installed);
  fs.rmSync(backup, { recursive: true, force: true });
} catch (error) {
  if (!fs.existsSync(installed) && fs.existsSync(backup)) fs.renameSync(backup, installed);
  fs.rmSync(staging, { recursive: true, force: true });
  throw error;
}
console.log(`Installed ${manifest.name} ${manifest.version} → ${installed}`);
console.log("In LearnHarness: Settings → Community plugins → Refresh, then enable Chess Coach. Restart the app after updating loaded code.");
