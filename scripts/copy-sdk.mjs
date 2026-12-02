/**
 * Copy the LearnHarness plugin SDK types into .sdk/ (type-only; never bundled).
 * Get them from LearnHarness: Settings → Community plugins → Download authoring skill, extract it,
 * then: npm run sdk -- "/path/to/learnharness-plugins"
 */
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = process.argv[2];
if (!source) {
  console.error('Usage: npm run sdk -- "/path/to/extracted/learnharness-plugins"');
  process.exit(1);
}
const types = [path.join(source, "types"), source].find(candidate => fs.existsSync(path.join(candidate, "index.d.ts")));
if (!types) {
  console.error(`No index.d.ts found in ${source} or ${path.join(source, "types")}.`);
  process.exit(1);
}
const target = path.join(root, ".sdk");
fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(types, target, { recursive: true });
console.log(`SDK types copied to ${target}. Now run: npm install`);
