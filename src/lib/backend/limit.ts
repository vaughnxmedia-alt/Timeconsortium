const windowMs = 10 * 60 * 1000;
const max = 8;
const hits = new Map<string, number[]>();

function kept(key: string, now: number) {
  const recent = (hits.get(key) ?? []).filter((time) => now - time < windowMs);
  hits.set(key, recent);
  return recent;
}

export const waitMessage = "Please wait a few minutes and try again.";

export function tooFast(route: string, ip: string) {
  return kept(`${route}:${ip || "local"}`, Date.now()).length >= max;
}

export function note(route: string, ip: string) {
  const key = `${route}:${ip || "local"}`;
  const recent = kept(key, Date.now());
  recent.push(Date.now());
  hits.set(key, recent);
}

export function caller(request: Request, readAddress: () => string) {
  try {
    const value = readAddress().trim();
    if (value) return value;
  } catch {
    /* The preview server has no client address. */
  }
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "local";
}
