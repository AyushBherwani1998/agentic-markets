import "server-only";
import { PrivyClient } from "@privy-io/node";
import { publicEnv } from "./env";
import { getServerEnv } from "./server-env";

let client: PrivyClient | undefined;

/**
 * Checks the request's Privy access token (`Authorization: Bearer …`).
 * Returns an error Response to send back, or null when the caller is signed in.
 * Without PRIVY_APP_SECRET it allows the request outside production (local dev).
 */
export async function requirePrivyUser(request: Request): Promise<Response | null> {
  const secret = getServerEnv().privyAppSecret;
  if (!secret) {
    return process.env.NODE_ENV === "production"
      ? Response.json({ error: "PRIVY_APP_SECRET is not set on the server" }, { status: 503 })
      : null;
  }
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return Response.json({ error: "Sign in first" }, { status: 401 });
  try {
    client ??= new PrivyClient({ appId: publicEnv.privyAppId, appSecret: secret });
    await client.utils().auth().verifyAccessToken(token);
    return null;
  } catch {
    return Response.json({ error: "Your session expired: sign in again" }, { status: 401 });
  }
}
