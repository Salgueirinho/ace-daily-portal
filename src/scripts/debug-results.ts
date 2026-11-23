import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  const res = await fetch("https://acevo.gg/drivers/11740/results", {
    headers: {
      Accept: "text/html",
      Cookie: session.cookies ?? "",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  const html = await res.text();
  await Bun.write("/tmp/acevo-results.html", html);

  console.log(`Status: ${res.status}`);
  console.log(`Length: ${html.length}`);

  const withdrawMatches = html.match(/<a[^>]*href="([^"]*withdraw[^"]*)"[^>]*>/gi);
  console.log("Withdraw links:", withdrawMatches?.slice(0, 10));

  const raceIdx = html.indexOf("race298823");
  if (raceIdx !== -1) {
    console.log("\nrace298823 context:");
    console.log(html.slice(Math.max(0, raceIdx - 500), raceIdx + 500));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
