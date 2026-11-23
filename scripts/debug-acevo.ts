import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  if (!session.cookies) {
    console.error("No cookies stored");
    process.exit(1);
  }

  const res = await fetch("https://acevo.gg/daily-races", {
    headers: {
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      Cookie: session.cookies,
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    },
  });

  const html = await res.text();
  console.log(`Status: ${res.status}`);
  console.log(`URL: ${res.url}`);
  console.log(`Content-Length: ${html.length}`);

  // Save to file for inspection.
  await Bun.write("/tmp/acevo-daily-races.html", html);
  console.log("Saved to /tmp/acevo-daily-races.html");

  // Look for event cards.
  const cardCount = (html.match(/class="event-card/g) || []).length;
  console.log(`Event cards found: ${cardCount}`);

  // Look for race rows.
  const raceCount = (html.match(/id="race\d+/g) || []).length;
  console.log(`Race rows found: ${raceCount}`);

  // Check if logged in.
  console.log("Contains 'Login':", html.includes('href="/users/auth/steam"'));
  console.log("Contains 'Logout':", html.toLowerCase().includes("logout"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
