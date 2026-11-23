import { describe, expect, test } from "bun:test";
import { parseCookieInput } from "../src/server/auth.ts";

describe("parseCookieInput", () => {
  const cookies = "_dino_session=abc123; remember_user_token=def456; tz=Europe/London";

  test("raw cookie string", () => {
    expect(parseCookieInput(cookies)).toBe(cookies);
  });

  test("a Cookie header line", () => {
    expect(parseCookieInput(`Cookie: ${cookies}`)).toBe(cookies);
  });

  test("a bash Copy as cURL command", () => {
    const curl = `curl 'https://acevo.gg/daily-races' -H 'cookie: ${cookies}' --compressed`;
    expect(parseCookieInput(curl)).toBe(cookies);
  });

  test("a cmd.exe Copy as cURL command (carets)", () => {
    const curl = `curl "https://acevo.gg/daily-races" -H ^"cookie: ${cookies}^" --compressed`;
    expect(parseCookieInput(curl)).toBe(cookies);
  });

  test("a --cookie / -b argument", () => {
    expect(parseCookieInput(`curl -b "${cookies}" https://acevo.gg/daily-races`)).toBe(cookies);
    expect(parseCookieInput(`curl --cookie '${cookies}' https://acevo.gg/daily-races`)).toBe(cookies);
  });

  test("strips surrounding quotes and whitespace", () => {
    expect(parseCookieInput(`  "${cookies}"  `)).toBe(cookies);
  });
});
