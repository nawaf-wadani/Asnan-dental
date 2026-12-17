import type { Config } from "@netlify/functions";
import { randomBytes } from "node:crypto";
import { jwtVerify } from "jose";
import { env } from "../lib/env";
import { sql } from "../lib/db";
import { createSessionCookie, hashPassword } from "../lib/auth";
import { createUser, getUserRowByEmail } from "../lib/repos";
import { audit } from "../lib/audit";
import { ssoFormSchema } from "../lib/validation";
import { rateLimit, clientIp } from "../lib/ratelimit";

/**
 * POST /api/auth/sso: signs someone in from the front desk app
 * (team.asnandental.ca) without a second password. The front desk app shows
 * "Order & inventory" only to people a manager granted it, and posts a
 * one-minute, single-use pass signed with ORDER_SSO_SECRET (the same value on
 * both sites). This is the one endpoint without requireAuth: the signed pass
 * stands in for it.
 *
 * The pass names an email. If this app has an active account with that email
 * it is used as it is (its role here stays); if there is none, one is made as
 * staff ("assistant") with a random password nobody knows. A switched-off
 * account here is refused.
 */

const ISSUER = "asnan-front-desk";
const AUDIENCE = "asnan-order";

function back(to: string, cookie?: string): Response {
  const headers = new Headers({ location: to, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (cookie) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  try {
    const limited = rateLimit(`sso:${clientIp(req)}`, 20, 5 * 60 * 1000);
    if (!limited.ok) return back("/?sso=busy");
    if (!env.orderSsoSecret) return back("/?sso=off");

    const parsed = ssoFormSchema.safeParse(Object.fromEntries(await req.formData()));
    if (!parsed.success) return back("/?sso=failed");

    let claims: { email?: unknown; name?: unknown; jti?: string; exp?: number };
    try {
      const { payload } = await jwtVerify(parsed.data.token, new TextEncoder().encode(env.orderSsoSecret), {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ["HS256"],
        maxTokenAge: "2m",
      });
      claims = payload;
    } catch {
      return back("/?sso=expired");
    }
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 120) : email;
    if (!email || !claims.jti || !claims.exp) return back("/?sso=failed");

    // Each pass works once.
    await sql`DELETE FROM sso_used_passes WHERE expires_at < now() - interval '1 hour'`;
    const used = await sql`
      INSERT INTO sso_used_passes (jti, expires_at) VALUES (${claims.jti}, to_timestamp(${claims.exp}))
      ON CONFLICT (jti) DO NOTHING RETURNING jti`;
    if (used.length === 0) return back("/?sso=expired");

    let row = await getUserRowByEmail(email);
    if (!row) {
      await createUser({
        email,
        passwordHash: await hashPassword(randomBytes(32).toString("hex")),
        displayName: name,
        role: "assistant",
      });
      row = await getUserRowByEmail(email);
      if (row) await audit({ id: row.id, email: row.email, displayName: row.display_name, role: row.role }, "user.create_sso", "user", row.id);
    }
    if (!row || !row.active) return back("/?sso=off-here");

    const cookie = await createSessionCookie({
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      tokenVersion: row.token_version,
    });
    await audit({ id: row.id, email: row.email, displayName: row.display_name, role: row.role }, "login.sso", "user", row.id);
    return back("/", cookie);
  } catch (e) {
    console.error("sso sign-in failed:", e instanceof Error ? e.message : e);
    return back("/?sso=failed");
  }
};

export const config: Config = {
  path: ["/api/auth/sso"],
};
