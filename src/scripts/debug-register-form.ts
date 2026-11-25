import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  if (!session.cookies) {
    console.error("No cookies");
    process.exit(1);
  }

  const url =
    "https://acevo.gg/user_championships/new?championship_id=29218&offcanvas=true&registerable_id=298488&registerable_type=Race";
  const res = await fetch(url, {
    headers: {
      Accept: "text/html",
      Cookie: session.cookies,
      "X-Requested-With": "XMLHttpRequest",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  const html = await res.text();
  await Bun.write("/tmp/acevo-register-form.html", html);

  console.log(`Status: ${res.status}`);
  console.log(`Content-Type: ${res.headers.get("content-type")}`);
  console.log(`Length: ${html.length}`);

  const formMatches = html.match(/<form[^>]*action="([^"]+)"[^>]*>/gi);
  console.log("Forms:", formMatches?.slice(0, 5));

  const tokenMatch = html.match(/<meta name="csrf-token" content="([^"]+)"/);
  console.log("CSRF token found:", !!tokenMatch);

  // Print a snippet around the form
  const formIdx = html.indexOf("<form");
  if (formIdx !== -1) {
    console.log("\nForm snippet:");
    console.log(html.slice(formIdx, formIdx + 1200));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
