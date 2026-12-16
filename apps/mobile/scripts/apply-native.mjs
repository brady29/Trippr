// Applies native/android to the generated android/ project (after `npx cap add android`): the share intent filters
// and permissions in AndroidManifest.xml, and MainActivity.java. Safe to run again: what is there already is kept.
// Usage: node scripts/apply-native.mjs [androidDir]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const native = join(here, "..", "native", "android");
const android = process.argv[2] ?? join(here, "..", "android");
const main = join(android, "app", "src", "main");
const manifestPath = join(main, "AndroidManifest.xml");
if (!existsSync(manifestPath)) {
  console.error(`No ${manifestPath}: run npx cap add android first.`);
  process.exit(1);
}

const share = readFileSync(join(native, "AndroidManifest.share.xml"), "utf8");
const filters = share.slice(share.indexOf("<!-- Links"), share.lastIndexOf("</intent-filter>") + "</intent-filter>".length);
const permissions = [...share.matchAll(/<uses-permission android:name="[^"]+" \/>/g)].map((m) => m[0]);

let manifest = readFileSync(manifestPath, "utf8");
const changes = [];
if (!manifest.includes('android:scheme="ca.gadaboo.app"')) {
  const activity = manifest.indexOf('android:name=".MainActivity"');
  const close = manifest.indexOf("</activity>", activity);
  if (activity < 0 || close < 0) throw new Error("MainActivity isn't in AndroidManifest.xml");
  const indented = filters
    .split("\n")
    .map((line) => (line ? `            ${line}` : line))
    .join("\n");
  manifest = `${manifest.slice(0, close)}${indented.trimStart().replace(/^/, "    ")}\n\n        ${manifest.slice(close)}`;
  changes.push("share intent filters");
}
for (const permission of permissions) {
  if (manifest.includes(permission)) continue;
  manifest = manifest.replace("</manifest>", `    ${permission}\n</manifest>`);
  changes.push(permission.match(/permission\.(\w+)/)[1]);
}
writeFileSync(manifestPath, manifest);

// MainActivity: cap add writes it under the appId's package; the native copy replaces whichever is there.
const javaRoot = join(main, "java");
const found = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name === "MainActivity.java") found.push(path);
  }
};
if (existsSync(javaRoot)) walk(javaRoot);
const target = join(javaRoot, "ca", "gadaboo", "app", "MainActivity.java");
const ours = readFileSync(join(native, "MainActivity.java"), "utf8");
for (const path of found) if (path !== target) rmSync(path);
if (!existsSync(target) || readFileSync(target, "utf8") !== ours) {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, ours);
  changes.push("MainActivity.java");
}
console.log(changes.length ? `Applied: ${changes.join(", ")}` : "Already applied.");
