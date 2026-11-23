import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  const res = await fetch("https://acevo.gg/events/28543", {
    headers: {
      Accept: "text/html",
      Cookie: session.cookies ?? "",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  const html = await res.text();
  await Bun.write("/tmp/acevo-event-28543.html", html);

  const idx = html.indexOf("race298823");
  if (idx !== -1) {
    console.log(html.slice(Math.max(0, idx - 600), idx + 800));
  } else {
    console.log("race298823 not found");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
