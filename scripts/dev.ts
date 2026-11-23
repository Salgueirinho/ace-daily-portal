import { existsSync } from "node:fs";
import { join } from "node:path";

// Importing the server module starts the Bun server (defined in server/index.ts).
import "../server/index.ts";

const VENDOR_DIR = join(import.meta.dir, "..", "vendor");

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

function ensureVendorRepos() {
  for (const repo of REPOS) {
    if (existsSync(repo.dir)) {
      console.log(`✓ ${repo.name} already cloned`);
      continue;
    }
    console.log(`✗ ${repo.name} missing — clone with:`);
    console.log(`    git clone ${repo.url} ${repo.dir}`);
  }
}

function printVerificationSteps() {
  console.log("");
  console.log("Verification steps:");
  console.log("  1. Open http://127.0.0.1:41920 in your browser");
  console.log("  2. Confirm acevo.gg races load with driver counts");
  console.log("  3. Test auth status at http://127.0.0.1:41920/auth/status");
  console.log("  4. Test MCP: bun run scripts/test-mcp.ts");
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
