import { existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { $ } from "bun";

const PROJECT_ROOT = join(import.meta.dir, "..");
const EXTRACTED_DIR = join(PROJECT_ROOT, "extracted_ui");
const UI_SOURCE_DIR = join(PROJECT_ROOT, "ui", "app");
const VENDOR_DIR = join(PROJECT_ROOT, "vendor");

// Candidate paths for content.kspkg (Windows and Linux/Proton).
const CONTENT_KSPKG_CANDIDATES = [
  // Windows Steam libraries
  "C:/Program Files (x86)/Steam/steamapps/common/Assetto Corsa EVO/content.kspkg",
  "C:/Program Files/Steam/steamapps/common/Assetto Corsa EVO/content.kspkg",
  // Linux Proton
  `${process.env.HOME}/.steam/steam/steamapps/common/Assetto Corsa EVO/content.kspkg`,
  `${process.env.HOME}/.local/share/Steam/steamapps/common/Assetto Corsa EVO/content.kspkg`,
];

const MODS_DIR_CANDIDATES = [
  // Windows
  `${process.env.USERPROFILE}/Saved Games/ACE/mods`,
  // Proton
  `${process.env.HOME}/.steam/steam/steamapps/compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE/mods`,
  `${process.env.HOME}/.local/share/Steam/steamapps/compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE/mods`,
];

function findExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findTool(name: string): string | null {
  const candidates = [
    join(VENDOR_DIR, "ACEvo.Package", "ACEvo.Package.CLI", "bin", "Release", "net10.0", name),
    join(VENDOR_DIR, "ACEvo.Package", name),
    join(VENDOR_DIR, "ace-kspkg", name),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function printMissingRequirements() {
  console.error("");
  console.error("Cannot build DailyPortal.kspkg yet.");
  console.error("");
  console.error("Missing one or more of:");
  console.error("  1. Assetto Corsa EVO content.kspkg (install the game first)");
  console.error("  2. A .kspkg tool (ACEvo.Package or ace-kspkg)");
  console.error("");
  console.error("Clone tooling:");
  console.error("    git clone https://github.com/Nenkai/ACEvo.Package.git vendor/ACEvo.Package");
  console.error("    git clone https://github.com/ntpopgetdope/ace-kspkg.git vendor/ace-kspkg");
  console.error("");
  console.error("Or install .NET 10 SDK and build ACEvo.Package:");
  console.error("    cd vendor/ACEvo.Package && dotnet build");
  console.error("");
  console.error("Then run this script again.");
}

async function extractContentKspkg(toolPath: string, kspkgPath: string, outputDir: string) {
  console.log(`Extracting ${kspkgPath} → ${outputDir}...`);

  if (toolPath.endsWith(".py")) {
    await $`python3 ${toolPath} unpack -i ${kspkgPath} -o ${outputDir}`;
  } else if (toolPath.includes("ACEvo.Package")) {
    await $`${toolPath} unpack -i ${kspkgPath} -o ${outputDir}`;
  } else {
    throw new Error(`Unknown tool type: ${toolPath}`);
  }
}

async function packKspkg(toolPath: string, inputDir: string, outputKspkg: string) {
  console.log(`Packing ${inputDir} → ${outputKspkg}...`);

  if (toolPath.endsWith(".py")) {
    await $`python3 ${toolPath} pack -i ${inputDir} -o ${outputKspkg}`;
  } else if (toolPath.includes("ACEvo.Package")) {
    await $`${toolPath} pack -i ${inputDir} -o ${outputKspkg}`;
  } else {
    throw new Error(`Unknown tool type: ${toolPath}`);
  }
}

async function main() {
  console.log("ACE Daily Portal — .kspkg builder");
  console.log("");

  const contentKspkg = findExisting(CONTENT_KSPKG_CANDIDATES);
  const modDir = findExisting(MODS_DIR_CANDIDATES) || MODS_DIR_CANDIDATES[0];
  const tool = findTool("ACEvo.Package.CLI.exe") || findTool("main.py") || findTool("ace-kspkg.py");

  if (!contentKspkg || !tool) {
    printMissingRequirements();
    process.exit(1);
  }

  console.log(`Found content.kspkg: ${contentKspkg}`);
  console.log(`Found .kspkg tool:   ${tool}`);
  console.log(`Output mod dir:      ${modDir}`);
  console.log("");

  mkdirSync(EXTRACTED_DIR, { recursive: true });
  mkdirSync(modDir, { recursive: true });

  // Step 1: extract stock UI from the user's local content.kspkg.
  await extractContentKspkg(tool, contentKspkg, EXTRACTED_DIR);

  // Step 2: locate main menu / multiplayer HTML entry points.
  // NOTE: exact paths will be updated once we inspect the real file list.
  const mainMenuCandidates = [
    "ui/main-menu/index.html",
    "ui/mainmenu/index.html",
    "ui/menu/main.html",
    "content/ui/main-menu/index.html",
  ];

  const mainMenuPath = mainMenuCandidates.find((p) => existsSync(join(EXTRACTED_DIR, p)));
  if (!mainMenuPath) {
    console.error("Could not locate the main menu HTML entry point.");
    console.error("Please inspect extracted_ui/ and update scripts/build-kspkg.ts.");
    process.exit(1);
  }

  console.log(`Located main menu entry point: ${mainMenuPath}`);

  // Step 3: inject Daily Portal assets.
  // TODO: copy UI assets into extracted tree and patch the main menu HTML.
  console.log("Injecting Daily Portal assets... (stub — will be implemented after UI inspection)");

  // Step 4: repack into DailyPortal.kspkg.
  const outputKspkg = join(modDir, "DailyPortal.kspkg");
  await packKspkg(tool, EXTRACTED_DIR, outputKspkg);

  console.log("");
  console.log(`✓ Built ${outputKspkg}`);
  console.log("");
  console.log("Next steps:");
  console.log("  1. Launch Assetto Corsa EVO");
  console.log("  2. Look for the DAILY PORTAL tab in the main menu");
  console.log("  3. Check the ACE Logs directory for Chromium console errors");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
