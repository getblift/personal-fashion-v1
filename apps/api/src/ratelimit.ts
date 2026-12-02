// A small per-address limit for the routes anyone can call without signing in (shopping links,
// link previews, the model try-on). Kept in memory: with several API replicas each counts on its
// own, which still bounds abuse. req.ip is the client address as seen by Container Apps' ingress
// (only the ingress hop is trusted, so a client can't pick its own address with X-Forwarded-For).
export interface IpLimiter { take(ip: string): boolean }

export function ipLimiter(max: number, windowMs: number, now: () => number = Date.now): IpLimiter {
  const seen = new Map<string, number[]>();
  return {
    take(ip) {
      const t = now();
      const recent = (seen.get(ip) ?? []).filter((x) => t - x < windowMs);
      if (recent.length >= max) { seen.set(ip, recent); return false; }
      recent.push(t);
      seen.delete(ip);
      seen.set(ip, recent);
      if (seen.size > 10_000) seen.delete(seen.keys().next().value!);
      return true;
    },
  };
}
