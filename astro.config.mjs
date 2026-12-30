import { defineConfig } from "astro/config";
import vercel from "@astrojs/vercel";
import sitemap from "@astrojs/sitemap";
import { isPublicSitemapUrl, PUBLIC_PAGES, SITE_ORIGIN } from "./src/lib/seo/policy.mjs";

export default defineConfig({
  site: SITE_ORIGIN,
  output: "static",
  // Long enough for the daily job to send a reminder to every ticket holder.
  adapter: vercel({ maxDuration: 300 }),
  security: {
    checkOrigin: true,
    allowedDomains: [
      { hostname: "www.timelessconsortium.com", protocol: "https" },
      { hostname: "timelessconsortium.com", protocol: "https" },
      { hostname: "timeconsortium.vercel.app", protocol: "https" },
      ...(process.env.VERCEL_ENV === "preview"
        ? [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]
            .filter(Boolean)
            .map((hostname) => ({ hostname, protocol: "https" }))
        : []),
    ],
  },
  trailingSlash: "never",
  integrations: [
    sitemap({
      filter: isPublicSitemapUrl,
      customPages: PUBLIC_PAGES.map(({ path }) => new URL(path, SITE_ORIGIN).href),
    }),
  ],
  devToolbar: { enabled: false },
});
