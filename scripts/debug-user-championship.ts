import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  const url = "https://acevo.gg/user_championships/1642283";
  const res = await fetch(url, {
    headers: {
      Accept: "text/html",
      Cookie: session.cookies ?? "",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  const html = await res.text();
  await Bun.write("/tmp/acevo-user-championship.html", html);

  console.log(`Status: ${res.status}`);
  console.log(`URL: ${res.url}`);
  console.log(`Length: ${html.length}`);

  // Find withdraw/delete links
  const deleteLinks = html.match(/data-method="delete"[^>]*href="([^"]+)"/gi);
  console.log("DELETE links:", deleteLinks?.slice(0, 10));

  const withdrawLinks = html.match(/<a[^>]*href="([^"]*withdraw[^"]*)"[^>]*>/gi);
  console.log("Withdraw links:", withdrawLinks?.slice(0, 10));

  // Look for user_championship id
  const idMatches = html.match(/user_championships\/(\d+)/g);
  console.log("user_championships IDs:", [...new Set(idMatches)].slice(0, 10));

  // Print a snippet around any form/action
  const formIdx = html.indexOf("<form");
  if (formIdx !== -1) {
    console.log("\nFirst form snippet:");
    console.log(html.slice(formIdx, formIdx + 800));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
