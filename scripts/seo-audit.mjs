import { parseArgs } from "node:util";
import { auditSite } from "../src/lib/seo/audit.mjs";
import { scopedPages, SITE_ORIGIN } from "../src/lib/seo/policy.mjs";

try {
  const { values } = parseArgs({
    options: {
      origin: { type: "string", default: SITE_ORIGIN },
      event: { type: "string", default: "all" },
    },
  });
  if (!scopedPages(values.event).length) throw new Error("No public search pages for the requested event");
  const report = await auditSite({ origin: values.origin, scope: values.event });
  console.log(JSON.stringify(report, null, 2));
  if (report.findings.some(({ severity }) => severity === "action")) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Audit failed");
  process.exitCode = 2;
}
