import { describe, expect, test } from "bun:test";
import { redactDiagnostics } from "../src/server/diagnostics.ts";

const ENV = { HOME: "/home/goncalo", USERPROFILE: "C:\\Users\\goncalo" };

describe("redactDiagnostics", () => {
  test("removes cookies, tokens and bearer headers", () => {
    const raw = [
      "Cookie: _dino_session=COOKIESECRET; remember_user_token=REMEMBERSECRET",
      "Set-Cookie: _dino_session=OTHERSECRET; path=/",
      "GET /daily-races?authenticity_token=CSRFSECRET",
      "Authorization: Bearer BEARERSECRET",
    ].join("\n");

    const clean = redactDiagnostics(raw, ENV);

    for (const secret of ["COOKIESECRET", "REMEMBERSECRET", "OTHERSECRET", "CSRFSECRET", "BEARERSECRET"]) {
      expect(clean).not.toContain(secret);
    }
    expect(clean).toContain("<redacted>");
  });

  test("removes join strings, server addresses and passwords", () => {
    const raw = [
      "[DailyPortal] joining 31.44.44.14:9623|901757",
      "server = join:example.host:9623|PASSWORDSECRET",
      'password: "HUNTER2"',
      '{"server":{"password":"LOBBYSECRET"}}',
    ].join("\n");

    const clean = redactDiagnostics(raw, ENV);

    for (const secret of ["31.44.44.14", "901757", "PASSWORDSECRET", "HUNTER2", "LOBBYSECRET"]) {
      expect(clean).not.toContain(secret);
    }
    expect(clean).toContain("<server>");
    expect(clean).toContain("<redacted>");
  });

  test("removes account e-mails and user names in paths", () => {
    const raw = [
      "Signed in as goncalo@example.com",
      "ACE_SAVED_GAMES_DIR=/home/goncalo/Saved Games/ACE",
      "C:\\Users\\goncalo\\Saved Games\\ACE",
    ].join("\n");

    const clean = redactDiagnostics(raw, ENV);

    expect(clean).not.toContain("goncalo@example.com");
    expect(clean).not.toContain("/home/goncalo");
    expect(clean).not.toContain("C:\\Users\\goncalo");
    expect(clean).toContain("<email>");
    expect(clean).toContain("~/Saved Games/ACE");
    expect(clean).toContain("C:\\Users\\<user>\\Saved Games\\ACE");
  });

  test("finds the Windows user name in every path style", () => {
    const raw = [
      "C:/Users/someone/Saved Games/ACE",
      "c:\\users\\someone\\Downloads",
      '{"file":"C:\\\\Users\\\\someone\\\\x.json","n":1}',
      "file:///C:/Users/someone/portal.js",
    ].join("\n");

    const clean = redactDiagnostics(raw, {});

    expect(clean).not.toContain("someone");
    expect(clean).toContain("Saved Games/ACE");
    expect(clean).toContain('"n":1');
  });

  test("leaves ordinary diagnostics untouched", () => {
    const raw = "Version: 0.8.0\nPlatform: win32 x64\nGame build: 0.9.1\nBridge: fresh (0.4s, seq 12)";
    expect(redactDiagnostics(raw, ENV)).toBe(raw);
  });
});
