import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://salgueirinho.github.io",
  base: "/ace-daily-portal",
  trailingSlash: "always",
  // The default drops line breaks before inline tags, and the space between two words with them.
  compressHTML: true,
  // The screenshots are shared with the README, in ../docs.
  vite: { server: { fs: { allow: [".."] } } },
});
