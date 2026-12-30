import { readFileSync } from "node:fs";
import { join } from "node:path";

let loaded = false;

function loadEnvFile() {
  if (loaded) return;
  loaded = true;
  if (process.env.VERCEL) return;
  try {
    const file = readFileSync(join(process.cwd(), ".env"), "utf8");
    for (const line of file.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = trimmed.match(/^([A-Z0-9_]+)=(.*)$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[match[1]] = value;
    }
  } catch {
    // The host can provide these values directly.
  }
}

export function env(name: string) {
  loadEnvFile();
  if (process.env.VERCEL_ENV === "preview") {
    // Older Preview settings may point at the live database, where the legacy
    // event, staff and waitlist tables do not have a sandbox column.
    const isolatedNames: Record<string, string> = {
      SUPABASE_URL: "HQ_PREVIEW_SUPABASE_URL",
      SUPABASE_SECRET_KEY: "HQ_PREVIEW_SUPABASE_SECRET_KEY",
      SUPABASE_SERVICE_ROLE_KEY: "HQ_PREVIEW_SUPABASE_SERVICE_ROLE_KEY",
    };
    if (Object.hasOwn(isolatedNames, name)) {
      const url = process.env.HQ_PREVIEW_SUPABASE_URL?.trim() ?? "";
      const ref = url.match(/^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/i)?.[1]?.toLowerCase();
      if (!ref || ref === "jonienhhofjzhzkpujyb") return "";
      return process.env[isolatedNames[name]]?.trim() ?? "";
    }
    // Preview must never inherit transactional email credentials or a live
    // Square account. Local regressions exercise providers with stand-ins.
    if (name === "RESEND_API_KEY") return "";
    if (/^(?:PUBLIC_)?SQUARE_/.test(name) && process.env.SQUARE_ENVIRONMENT !== "sandbox") return "";
  }
  return process.env[name]?.trim() ?? "";
}
