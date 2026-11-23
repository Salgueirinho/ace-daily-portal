import { loadSession } from "../server/auth.ts";
import { discoverRaceEndpoints } from "../server/acevo.ts";

async function main() {
  const session = loadSession();
  const eventId = "28543";
  const raceId = "298823";

  const discovery = await discoverRaceEndpoints(session, eventId, raceId);
  console.log("Discovery:", JSON.stringify(discovery, null, 2));

  if (!discovery.registerUrl || !discovery.formDetails) {
    console.error("No registration form");
    process.exit(1);
  }

  const headers: Record<string, string> = {
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Content-Type": "application/x-www-form-urlencoded",
    Cookie: session.cookies ?? "",
    Referer: `https://acevo.gg/user_championships/new?championship_id=${eventId}&offcanvas=true&registerable_id=${raceId}&registerable_type=Race`,
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(discovery.formDetails.fields)) {
    params.append(key, value);
  }

  const res = await fetch(`https://acevo.gg${discovery.registerUrl}`, {
    method: "POST",
    headers,
    body: params.toString(),
    redirect: "follow",
  });

  const body = await res.text();
  await Bun.write("/tmp/acevo-register-response.html", body);

  console.log("\nStatus:", res.status);
  console.log("URL:", res.url);
  console.log("Response length:", body.length);

  // Look for validation errors.
  const errorMatches = body.match(/class="invalid-feedback"[^>]*>([^<]+)/gi);
  console.log("Validation errors:", errorMatches?.slice(0, 5));

  const flashMatches = body.match(/class="alert[^"]*"[^>]*>([^<]+)/gi);
  console.log("Flash messages:", flashMatches?.slice(0, 5));

  console.log("Body preview:", body.slice(0, 800));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
