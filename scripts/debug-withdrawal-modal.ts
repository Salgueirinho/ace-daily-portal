import { loadSession } from "../server/auth.ts";

async function main() {
  const session = loadSession();
  const url = "https://acevo.gg/user_championships/1642283/confirm_withdrawal";
  const res = await fetch(url, {
    headers: {
      Accept: "text/html",
      Cookie: session.cookies ?? "",
      "X-Requested-With": "XMLHttpRequest",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  const html = await res.text();
  await Bun.write("/tmp/acevo-withdrawal-modal.html", html);

  console.log(`Status: ${res.status}`);
  console.log(`Length: ${html.length}`);

  const formMatches = html.match(/<form[^>]*action="([^"]+)"[^>]*>/gi);
  console.log("Forms:", formMatches?.slice(0, 5));

  const tokenMatch = html.match(/<input[^>]*name="authenticity_token"[^>]*value="([^"]+)"/);
  console.log("CSRF:", tokenMatch?.[1]?.slice(0, 30) + "...");

  const formIdx = html.indexOf("<form");
  if (formIdx !== -1) {
    console.log("\nForm snippet:");
    console.log(html.slice(formIdx, formIdx + 1000));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
