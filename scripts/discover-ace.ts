import { discoverGame, discoverSave } from "../server/discovery.ts";
import type { DiscoveryResult } from "../server/discovery.ts";

function printSection(title: string, results: DiscoveryResult[]) {
  console.log(`\n${title}`);
  console.log("-".repeat(title.length));
  const found = results.filter((r) => r.exists);
  if (found.length === 0) {
    console.log("  Not found. Checked:");
    for (const r of results) {
      console.log(`    - ${r.path}`);
    }
  } else {
    for (const r of found) {
      const sizeInfo = r.sizeBytes ? ` (${(r.sizeBytes / 1024 / 1024 / 1024).toFixed(2)} GB)` : "";
      console.log(`  ✓ ${r.path}${sizeInfo}`);
    }
  }
}

console.log("ACE Daily Portal — Assetto Corsa EVO path discovery");

printSection("Game installation (content.kspkg)", discoverGame());
printSection("User save directory", discoverSave());

console.log("\nNext steps:");
console.log("  - If paths are missing, install AC EVO and run this script again.");
console.log("  - Once content.kspkg is found, run 'bun run build:kspkg'.");
