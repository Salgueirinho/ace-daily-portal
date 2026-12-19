/**
 * bun run game install     build DailyPortal.kspkg from this PC's game files and put it in mods
 * bun run game uninstall   remove the package and the live state folder
 * bun run game status      what is installed, and whether our override still wins
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildPackage, installPackage, PACKAGE_NAME, uninstallPackage } from "../game/package.ts";
import { aceGameDir, aceSavedGamesDir } from "../server/discovery.ts";

const command = process.argv[2] ?? "status";
const gameDir = aceGameDir();
const saveDir = aceSavedGamesDir();
const modsDir = join(saveDir, "mods");

if (!gameDir || !existsSync(join(gameDir, "content.kspkg"))) {
  console.error("AC EVO's install folder (content.kspkg) was not found.");
  process.exit(1);
}
if (!existsSync(saveDir)) {
  console.error(`${saveDir} does not exist: launch AC EVO once first.`);
  process.exit(1);
}

const gameRunning = () => {
  const out = Bun.spawnSync(["tasklist", "/FI", "IMAGENAME eq AssettoCorsaEVO.exe", "/NH"], { windowsHide: true });
  return out.stdout.toString().includes("AssettoCorsaEVO.exe");
};

if (command === "install") {
  if (process.platform === "win32" && gameRunning()) {
    console.error("Close AC EVO first: it keeps the mod packages open.");
    process.exit(1);
  }
  const started = performance.now();
  const build = buildPackage(gameDir, modsDir);
  const file = installPackage(modsDir, build.bytes);
  console.log(`Installed ${file}`);
  console.log(`  ${(build.bytes.length / 1048576).toFixed(1)} MB, ${build.padding} padding record(s)`);
  console.log(`  other mod packages: ${build.otherMods.length ? build.otherMods.join(", ") : "none"}`);
  console.log(`  built in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  console.log("Rebuild after a game update or after adding/removing another .kspkg mod.");
} else if (command === "uninstall") {
  const removed = uninstallPackage(modsDir);
  rmSync(join(modsDir, "uiresources", "dailyportal-live"), { recursive: true, force: true });
  console.log(removed ? `Removed ${join(modsDir, PACKAGE_NAME)}` : "Nothing to remove.");
} else if (command === "status") {
  const installed = existsSync(join(modsDir, PACKAGE_NAME));
  const mods = existsSync(modsDir) ? readdirSync(modsDir).filter((f) => f.toLowerCase().endsWith(".kspkg")) : [];
  console.log(`game:     ${gameDir}`);
  console.log(`mods:     ${modsDir}`);
  console.log(`packages: ${mods.length ? mods.join(", ") : "none"}`);
  console.log(`portal:   ${installed ? "installed" : "not installed"}`);
} else {
  console.error(`unknown command: ${command} (install | uninstall | status)`);
  process.exit(1);
}
