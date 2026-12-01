export type Call = { id: string; name: string; kind: "job" | "timer"; attempt: number };
export type Handlers = Record<string, (data: any, call: Call) => unknown>;
type Jwk = { kid?: string } & JsonWebKey;

const KEYS_TTL_MS = 3_600_000;
const keysByUrl = new Map<string, { keys: Jwk[]; fetchedAt: number }>();

const decode = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (character) => character.charCodeAt(0));
const encode = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function keysOf(url: string): Promise<Jwk[]> {
  const cached = keysByUrl.get(url);
  if (cached && Date.now() - cached.fetchedAt < KEYS_TTL_MS) return cached.keys;
  const { keys } = (await (await fetch(`${url}/.well-known/jwks.json`)).json()) as { keys: Jwk[] };
  keysByUrl.set(url, { keys, fetchedAt: Date.now() });
  return keys;
}

/** Whether the database service signed this exact call for this app. A token that cannot be read counts as not signed. */
const signedByDatabase = (url: string, appId: string, token: string, body: string): Promise<boolean> => verify(url, appId, token, body).catch(() => false);

async function verify(url: string, appId: string, token: string, body: string): Promise<boolean> {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return false;
  const { kid, alg } = JSON.parse(new TextDecoder().decode(decode(header))) as { kid?: string; alg?: string };
  const jwk = (await keysOf(url)).find((key) => key.kid === kid);
  if (alg !== "ES256" || !jwk) return false;

  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, decode(signature), new TextEncoder().encode(`${header}.${payload}`));
  const claims = JSON.parse(new TextDecoder().decode(decode(payload))) as { aud?: string; exp?: number; body_sha256?: string };
  const bodyHash = encode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  return valid && claims.aud === appId && (claims.exp ?? 0) * 1000 > Date.now() && claims.body_sha256 === bodyHash;
}

/**
 * Takes the calls for this app's jobs and timers. `appId` is the app's Whop ID, and `url` the database service.
 * A handler that throws makes the call fail, and the job runs again later. A call can arrive more than once,
 * so a handler must be safe to repeat: `call.id` is the same each time.
 */
export function createHandler(handlers: Handlers, appId: string | undefined, url: string): (input: Request | { request: Request }) => Promise<Response> {
  return async (input) => {
    const request = input instanceof Request ? input : input.request;
    const body = await request.text();
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!appId) return Response.json({ error: "The handler does not know this app's ID. Pass `appId` to `database()`." }, { status: 500 });
    if (!(await signedByDatabase(url, appId, token, body))) return Response.json({ error: "This call is not signed by the database service for this app." }, { status: 401 });

    const { data, ...call } = JSON.parse(body) as Call & { data: unknown };
    const handle = handlers[call.name];
    if (!handle) return Response.json({ error: `This app has no handler named "${call.name}".` }, { status: 404 });
    try {
      await handle(data, call);
      return Response.json({ ok: true });
    } catch (error) {
      console.error(`[whop-database] the handler "${call.name}" failed`, error);
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  };
}
