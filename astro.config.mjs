import { defineConfig } from "astro/config";
import vercel from "@astrojs/vercel";
import sitemap from "@astrojs/sitemap";

export default defineConfig({
  site: "https://www.timelessconsortium.com",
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
      filter: (page) => !page.includes("/staff") && !page.includes("/tickets/"),
      customPages: ["https://www.timelessconsortium.com/vendor-hub"],
    }),
  ],
  devToolbar: { enabled: false },
});
