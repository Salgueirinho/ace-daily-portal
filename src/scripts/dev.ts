import { existsSync } from "node:fs";
import { join } from "node:path";

// Importing the server module starts the Bun server (defined in src/server/index.ts).
import "../server/index.ts";
import { SELF } from "../server/config.ts";

const VENDOR_DIR = join(import.meta.dir, "..", "..", "vendor");

const REPOS = [
  {
    name: "ACEvo.Package",
    url: "https://github.com/Nenkai/ACEvo.Package.git",
    dir: join(VENDOR_DIR, "ACEvo.Package"),
  },
  {
    name: "ACEUIAppLoader",
    url: "https://github.com/dreasgrech/ACEUIAppLoader.git",
    dir: join(VENDOR_DIR, "ACEUIAppLoader"),
  },
  {
    name: "ace-kspkg",
    url: "https://github.com/ntpopgetdope/ace-kspkg.git",
    dir: join(VENDOR_DIR, "ace-kspkg"),
  },
];

function printBanner() {
  console.log("");
  console.log("╔══════════════════════════════════════════════════════════╗");
  console.log("║          ACE Daily Portal — Development Runner           ║");
  console.log("╚══════════════════════════════════════════════════════════╝");
  console.log("");
}

// The vendor repos are git submodules: a clone without --recursive leaves their folders
// empty, so look for a file inside rather than the folder.
function ensureVendorRepos() {
  let missing = false;
  for (const repo of REPOS) {
    if (existsSync(join(repo.dir, "README.md"))) {
      console.log(`✓ ${repo.name}`);
      continue;
    }
    missing = true;
    console.log(`✗ ${repo.name} not checked out (${repo.url})`);
  }
  if (missing) {
    console.log("  Fetch them with: git submodule update --init");
  }
}

function printVerificationSteps() {
  console.log("");
  console.log("Verification steps:");
  console.log("  1. Open " + SELF + " in your browser");
  console.log("  2. Confirm acevo.gg races load with driver counts");
  console.log("  3. Test auth status at " + SELF + "/auth/status");
  console.log("  4. Test MCP: bun run src/scripts/test-mcp.ts");
  console.log("  5. Try the CLI: bun run cli races list");
  console.log("  6. Run 'bun run discover' tomorrow after AC EVO is installed");
  console.log("  7. Run 'bun run build:kspkg' once content.kspkg is found");
  console.log("");
  console.log("Embedded Chromium console logs will appear in:");
  console.log("  Windows: %USERPROFILE%\\Saved Games\\ACE\\Logs");
  console.log("  Linux/Proton: ~/.steam/steam/steamapps/compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE/Logs");
  console.log("");
}

printBanner();
ensureVendorRepos();
printVerificationSteps();
