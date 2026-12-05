// Bump the version everywhere, commit, tag and push.
// Usage:  node scripts/release.mjs 1.3.0 "What changed"
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const [version, notes = ""] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version || "")) {
  console.error('Usage: node scripts/release.mjs 1.3.0 "What changed"');
  process.exit(1);
}
const edit = (file, fn) => writeFileSync(file, fn(readFileSync(file, "utf8")));

edit("manifest.json", (s) => s.replace(/"version":\s*"[^"]+"/, `"version": "${version}"`));
edit("version.json", () => JSON.stringify({ version, notes }, null, 2) + "\n");
edit("sw.js", (s) => s.replace(/const CACHE = "[^"]+";/, `const CACHE = "wolfpack-${version}";`));

const run = (c) => execSync(c, { stdio: "inherit" });
run("git add -A");
run(`git commit -m "Release ${version}${notes ? `: ${notes.replace(/"/g, "'")}` : ""}"`);
run(`git tag -a v${version} -m "Wolfpack ${version}"`);
run("git push --follow-tags");
console.log(`\nReleased ${version}. The web app updates in about a minute; extension users get a banner.`);
