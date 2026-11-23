import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  if (!session.cookies) {
    console.error("No cookies");
    process.exit(1);
  }

  const res = await fetch("https://acevo.gg/events/29218", {
    headers: {
      Accept: "text/html",
      Cookie: session.cookies,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  const html = await res.text();
  await Bun.write("/tmp/acevo-event-29218.html", html);

  const regMatches = html.match(/<a[^>]*href="([^"]*register[^"]*)"[^>]*>/gi);
  const withMatches = html.match(/<a[^>]*href="([^"]*withdraw[^"]*)"[^>]*>/gi);
  const postLinks = html.match(/data-method="post"[^>]*href="([^"]+)"/gi);

  console.log("Register links:", regMatches?.slice(0, 5));
  console.log("Withdraw links:", withMatches?.slice(0, 5));
  console.log("POST links:", postLinks?.slice(0, 10));

  const raceIdx = html.indexOf("race298486");
  if (raceIdx !== -1) {
    console.log("\nRace298486 context:");
    console.log(html.slice(Math.max(0, raceIdx - 500), raceIdx + 500));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
