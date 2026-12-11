#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { Database, DatabaseError, type Access, type Duration, type Operator, type Query } from "./index.js";
import { APP_ACCESS, AUDIENCE } from "./proof.js";
import { identityToken } from "./server.js";
import { SITE_ORIGINS } from "./site.js";

type Flags = { [name: string]: string | boolean | string[] | undefined };
type Input = { args: string[]; flags: Flags };
type Command = { usage: string; about: string; run: (input: Input) => Promise<unknown> };
type Session = { access_token: string; refresh_token: string };
type Usage = { writes: number; reads: number; active_ms: number; storage_bytes: number };
type Owner = { id: string; name: string | null; username: string };
type Account = {
  account_id: string;
  title: string;
  owner: Owner | null;
  owner_user_id: string | null;
  plan: string;
  period: string;
  usage: Usage;
  limits: Usage & { connections: number };
  blocked: string[];
  billing: unknown;
  invoices: unknown[];
  databases: { app_id: string; storage_bytes: number; created_at: string; last_used_at: string }[];
  apps: Record<string, { name: string; host: string | null; owner: Owner | null }>;
};

const SITE = process.env.WHOP_DATABASE_SITE ?? SITE_ORIGINS[0];
const ENGINE = process.env.WHOP_DATABASE_URL;
const SESSION_FILE = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "whop-database", "session.json");
const LOGIN_WAIT_MS = 5 * 60_000;

class CliError extends Error {
  constructor(
    readonly type: string,
    message: string,
  ) {
    super(message);
  }
}

const fail = (type: string, message: string): never => {
  throw new CliError(type, message);
};

function readSession(): Session {
  try {
    return JSON.parse(readFileSync(SESSION_FILE, "utf8")) as Session;
  } catch {
    return fail("signed_out", "Nobody is signed in. Run: whop-database login");
  }
}

function saveSession(session: Session): void {
  mkdirSync(dirname(SESSION_FILE), { recursive: true });
  writeFileSync(SESSION_FILE, JSON.stringify(session));
  chmodSync(SESSION_FILE, 0o600);
}

function sessionFromCode(code: string): Session {
  const session = JSON.parse(Buffer.from(code, "base64url").toString("utf8")) as Partial<Session>;
  if (!session.access_token || !session.refresh_token) fail("bad_code", "This is not a sign-in code. Open the sign-in page again and copy the whole command.");
  return { access_token: session.access_token!, refresh_token: session.refresh_token! };
}

/** A request to the site that follows a redirect to another of the site's addresses itself, because fetch drops the sign-in on that redirect. */
async function siteFetch(path: string, init: RequestInit): Promise<Response> {
  const response = await fetch(`${SITE}${path}`, { ...init, redirect: "manual" });
  const moved = response.headers.get("location");
  if (response.status < 300 || response.status > 399 || !moved) return response;
  const target = new URL(moved, SITE);
  if (!SITE_ORIGINS.includes(target.origin)) fail("moved", `The site sent this request to ${target.origin}, which is not one of its addresses.`);
  return fetch(target, init);
}

async function refreshed(session: Session): Promise<Session> {
  const response = await siteFetch("/api/cli/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refresh_token: session.refresh_token }) });
  if (!response.ok) fail("signed_out", "The session has ended. Run: whop-database login");
  const tokens = (await response.json()) as Session;
  saveSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token });
  return tokens;
}

/** A call to the dashboard site as the signed-in user. An expired access token is renewed once. */
async function site<Result>(method: string, path: string, body?: unknown): Promise<Result> {
  const send = (session: Session) =>
    siteFetch(path, {
      method,
      headers: { authorization: `Bearer ${session.access_token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const session = readSession();
  const first = await send(session);
  const response = first.status === 401 ? await send(await refreshed(session)) : first;
  const payload = (await response.json()) as { error?: { type: string; message: string } };
  if (!response.ok) fail(payload.error?.type ?? "error", payload.error?.message ?? `The site answered ${response.status}.`);
  return payload as Result;
}

const appOf = (flags: Flags): string | undefined => (flags.app as string | undefined) ?? process.env.WHOP_DATABASE_APP;

/** A token for one database from the dashboard site, asked for again a minute before it expires. */
function siteToken(appId: string): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
    const access = await site<{ token: string; expiresAt: string }>("POST", "/api/cli/token", { app_id: appId });
    cached = { token: access.token, expiresAt: Date.parse(access.expiresAt) };
    return cached.token;
  };
}

/** The Whop CLI prints an error as JSON with a message. */
function whopMessage(printed: string): string {
  const error = jsonOrText(printed.trim());
  return typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);
}

/** A token from the sign-in of the Whop CLI. Whop puts in it the proof that the person can deploy the app's builds, or refuses. */
function whopLoginToken(appId: string): () => Promise<string> {
  return async () => {
    const asked = await promisify(execFile)("whop", ["identity-tokens", "identity", "--audience", AUDIENCE, "--resource_id", appId, "--permissions", JSON.stringify(APP_ACCESS), "--format", "json"]).catch((error: { code?: string; stdout?: string; stderr?: string }) =>
      error.code === "ENOENT" ? fail("signed_out", "Nobody is signed in. Run: whop-database login") : fail("whop_refused", whopMessage(error.stderr || error.stdout || "The Whop CLI did not give a token.")),
    );
    return (JSON.parse(asked.stdout) as { token: string }).token;
  };
}

/** The database a command works on. A token or a Whop credential in the environment comes first, then this tool's own sign-in, then the Whop CLI's. */
function databaseOf(flags: Flags): Database {
  if (process.env.WHOP_DATABASE_TOKEN) return new Database({ url: ENGINE, appId: appOf(flags), token: process.env.WHOP_DATABASE_TOKEN });
  if (process.env.WHOP_API_KEY) return new Database({ url: ENGINE, appId: appOf(flags), token: identityToken(process.env.WHOP_API_KEY, appOf(flags)) });
  const appId = appOf(flags) ?? fail("no_database", "Name the database: --app app_xxx, or set WHOP_DATABASE_APP. List them with: whop-database databases");
  return new Database({ url: ENGINE, appId, token: existsSync(SESSION_FILE) ? siteToken(appId) : whopLoginToken(appId) });
}

function readJson(source: string | undefined, what: string): unknown {
  if (source === undefined) fail("missing_argument", `Give ${what} as JSON, as - to read standard input, or as @file.json.`);
  const text = source === "-" ? readFileSync(0, "utf8") : source!.startsWith("@") ? readFileSync(source!.slice(1), "utf8") : source!;
  try {
    return JSON.parse(text);
  } catch {
    return fail("bad_json", `${what} is not valid JSON: ${text.slice(0, 120)}`);
  }
}

const jsonOrText = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const CONDITION = /^\s*([\w.$-]+)\s*(==|!=|<=|>=|<|>|\s+in\s+)\s*(.+?)\s*$/;

function filtered<Data>(query: Query<Data>, flags: Flags): Query<Data> {
  const conditions = (flags.where as string[] | undefined) ?? [];
  const narrowed = conditions.reduce((current, condition) => {
    const match = CONDITION.exec(condition) ?? fail("bad_where", `"${condition}" is not a condition. Write it as field==value, field>=3 or 'field in ["a","b"]'.`);
    return current.where(match[1], match[2].trim() as Operator, jsonOrText(match[3]));
  }, query);
  const [field, direction] = ((flags.order as string | undefined) ?? "").split(":");
  const ordered = field ? narrowed.orderBy(field, direction === "desc" ? "desc" : "asc") : narrowed;
  return flags.limit === undefined ? ordered : ordered.limit(Number(flags.limit));
}

const need = (value: string | undefined, name: string): string => value ?? fail("missing_argument", `Give ${name}.`);
const confirmed = (flags: Flags, what: string) => flags.yes === true || fail("needs_yes", `This deletes ${what} for good. Add --yes to confirm.`);
const accounts = async (flags: Flags) => (await site<{ accounts: Account[] }>("GET", `/api/cli/accounts${flags.all ? "?all" : ""}`)).accounts;

function openInBrowser(url: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(command, args, { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

/** Signs in through the browser. The site sends the session to a port on this machine that only this run listens on. */
function browserLogin(flags: Flags): Promise<Session> {
  const state = randomBytes(16).toString("base64url");
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const code = url.searchParams.get("code");
      const accepted = url.searchParams.get("state") === state && code !== null;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(accepted ? "<p>Signed in. You can close this tab.</p>" : "<p>This sign-in did not start here. Run the login command again.</p>");
      if (!accepted) return;
      server.close();
      resolve(sessionFromCode(code!));
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      const url = `${SITE}/api/cli/done?port=${port}&state=${state}`;
      process.stderr.write(`Sign in with Whop:\n  ${url}\n\nOn a machine with no browser, open ${SITE}/api/cli/done on another device and run the command it shows.\n`);
      if (!flags["no-browser"]) openInBrowser(url);
    });
    setTimeout(() => {
      server.close();
      reject(new CliError("login_timeout", "Nobody signed in within 5 minutes. Run the login command again."));
    }, LOGIN_WAIT_MS).unref();
  });
}

const commands: Record<string, Command> = {
  login: {
    usage: "login [--code <code>] [--no-browser]",
    about: "Sign in with Whop. Opens the browser, or takes the code that the sign-in page shows.",
    run: async ({ flags }) => {
      saveSession(typeof flags.code === "string" ? sessionFromCode(flags.code) : await browserLogin(flags));
      return { signed_in: true, session_file: SESSION_FILE };
    },
  },
  logout: {
    usage: "logout",
    about: "Forget the saved session.",
    run: async () => rmSync(SESSION_FILE, { force: true }),
  },
  whoami: {
    usage: "whoami",
    about: "Who is signed in, and whether they see every database.",
    run: async () => {
      const dashboard = await site<{ accounts: Account[]; seesEveryDatabase: boolean }>("GET", "/api/cli/accounts");
      const response = await fetch("https://api.whop.com/oauth/userinfo", { headers: { authorization: `Bearer ${readSession().access_token}` } });
      const user = response.ok ? ((await response.json()) as { sub: string; name?: string; preferred_username?: string }) : null;
      return { user_id: user?.sub, username: user?.preferred_username, name: user?.name, businesses_with_a_database: dashboard.accounts.length, sees_every_database: dashboard.seesEveryDatabase };
    },
  },
  databases: {
    usage: "databases [--all]",
    about: "The databases you can open, with the business and its owner. --all lists every database (service team only).",
    run: async ({ flags }) =>
      (await accounts(flags)).flatMap((account) =>
        account.databases.map((database) => ({ app_id: database.app_id, name: account.apps[database.app_id]?.name, host: account.apps[database.app_id]?.host, business: account.title, account_id: account.account_id, owner: account.owner, plan: account.plan, storage_bytes: database.storage_bytes, created_at: database.created_at, last_used_at: database.last_used_at })),
      ),
  },
  usage: {
    usage: "usage [--all]",
    about: "Plan, this month's usage, limits, billing and invoices for each business.",
    run: async ({ flags }) => (await accounts(flags)).map(({ apps: _apps, owner_user_id: _billedOwner, databases, title, ...account }) => ({ business: title, ...account, databases: databases.length })),
  },
  overview: {
    usage: "overview",
    about: "One database: its plan, usage this month, connections and any limit reached.",
    run: ({ flags }) => databaseOf(flags).overview(),
  },
  collections: {
    usage: "collections",
    about: "Collections with their access rule, indexes and document count.",
    run: ({ flags }) => databaseOf(flags).collections(),
  },
  query: {
    usage: "query <collection> [--where <condition>]... [--order <field>[:desc]] [--limit <n>]",
    about: "Documents that match. A condition is field==value, field>=3 or 'field in [\"a\",\"b\"]'.",
    run: ({ args, flags }) => filtered(databaseOf(flags).collection(need(args[0], "a collection")), flags).list(),
  },
  get: {
    usage: "get <collection> <id>",
    about: "One document.",
    run: async ({ args, flags }) => (await databaseOf(flags).collection(need(args[0], "a collection")).get(need(args[1], "a document id"))) ?? fail("not_found", `"${args[0]}" has no document with the id "${args[1]}".`),
  },
  insert: {
    usage: "insert <collection> <json> [--id <id>] [--owner <user_id>]",
    about: "Add a document. Fails with a conflict when the id exists.",
    run: ({ args, flags }) => databaseOf(flags).collection(need(args[0], "a collection")).insert(readJson(args[1], "the document") as Record<string, unknown>, { id: flags.id as string | undefined, owner: flags.owner as string | undefined }),
  },
  update: {
    usage: "update <collection> <id> <json>",
    about: "Change the named fields and keep the rest. A field set to null is removed.",
    run: ({ args, flags }) => databaseOf(flags).collection(need(args[0], "a collection")).update(need(args[1], "a document id"), readJson(args[2], "the changes") as Record<string, unknown>),
  },
  set: {
    usage: "set <collection> <id> <json>",
    about: "Replace all the data of a document that exists.",
    run: ({ args, flags }) => databaseOf(flags).collection(need(args[0], "a collection")).set(need(args[1], "a document id"), readJson(args[2], "the document") as Record<string, unknown>),
  },
  upsert: {
    usage: "upsert <collection> <id> <json>",
    about: "Create the document, or replace its data when it exists.",
    run: async ({ args, flags }) => {
      const [name, id] = [need(args[0], "a collection"), need(args[1], "a document id")];
      const data = readJson(args[2], "the document") as Record<string, unknown>;
      const db = databaseOf(flags);
      await db.transaction(async (transaction) => {
        const documents = transaction.collection(name);
        if (await documents.get(id)) documents.set(id, data);
        else documents.insert(data, { id });
      });
      return db.collection(name).get(id);
    },
  },
  delete: {
    usage: "delete <collection> <id>",
    about: "Delete one document.",
    run: ({ args, flags }) => databaseOf(flags).collection(need(args[0], "a collection")).delete(need(args[1], "a document id")),
  },
  count: {
    usage: "count <collection> [--where <condition>]... [--by <field>]",
    about: "How many documents match, in total or for each value of a field.",
    run: async ({ args, flags }) => {
      const query = filtered(databaseOf(flags).collection(need(args[0], "a collection")), flags);
      return typeof flags.by === "string" ? query.groupBy(flags.by).count() : { count: await query.count() };
    },
  },
  ...Object.fromEntries(
    (["sum", "avg", "min", "max"] as const).map((operation) => [
      operation,
      {
        usage: `${operation} <collection> <field> [--where <condition>]... [--by <field>]`,
        about: `The ${operation} of a number field, in total or for each value of another field.`,
        run: async ({ args, flags }: Input) => {
          const query = filtered(databaseOf(flags).collection(need(args[0], "a collection")), flags);
          const field = need(args[1], "a field");
          return typeof flags.by === "string" ? query.groupBy(flags.by)[operation](field) : { [operation]: await query[operation](field) };
        },
      },
    ]),
  ),
  access: {
    usage: "access <collection> <server|public-read|signed-in|owner>",
    about: "Set who can use a collection besides the app's server.",
    run: ({ args, flags }) => databaseOf(flags).configure(need(args[0], "a collection"), { access: need(args[1], "an access rule") as Access }),
  },
  index: {
    usage: "index <add|remove> <collection> <field>",
    about: "Add or remove the index on a field.",
    run: async ({ args, flags }) => {
      const [action, name, field] = [need(args[0], "add or remove"), need(args[1], "a collection"), need(args[2], "a field")];
      const db = databaseOf(flags);
      const current = (await db.collections()).find((collection) => collection.name === name)?.indexes ?? [];
      const without = current.filter((indexed) => indexed !== field);
      return db.configure(name, { indexes: action === "remove" ? without : [...without, field] });
    },
  },
  insights: {
    usage: "insights",
    about: "The query shapes this database has run, with the indexes that would help.",
    run: ({ flags }) => databaseOf(flags).insights(),
  },
  jobs: {
    usage: "jobs [--status <pending|succeeded|failed|canceled>]",
    about: "List jobs.",
    run: ({ flags }) => databaseOf(flags).jobs.list(typeof flags.status === "string" ? { status: flags.status as "pending" } : {}),
  },
  job: {
    usage: "job <name> [json] [--id <id>] [--in <20s|5m|2h|1d>] [--at <time>]",
    about: "Ask for a job: now, after a delay, or at a time.",
    run: ({ args, flags }) =>
      databaseOf(flags).job(need(args[0], "a job name"), args[1] === undefined ? undefined : readJson(args[1], "the job's data"), {
        id: flags.id as string | undefined,
        in: flags.in as Duration | undefined,
        at: typeof flags.at === "string" ? new Date(flags.at) : undefined,
      }),
  },
  "cancel-job": {
    usage: "cancel-job <id>",
    about: "Stop a job that has not run yet.",
    run: ({ args, flags }) => databaseOf(flags).jobs.cancel(need(args[0], "a job id")),
  },
  presence: {
    usage: "presence <room>",
    about: "Who is in a presence room now.",
    run: ({ args, flags }) => databaseOf(flags).presence(need(args[0], "a room")).get(),
  },
  "drop-collection": {
    usage: "drop-collection <collection> --yes",
    about: "Delete a collection and all its documents.",
    run: async ({ args, flags }) => {
      const name = need(args[0], "a collection");
      confirmed(flags, `the collection "${name}" and all its documents`);
      return databaseOf(flags).dropCollection(name);
    },
  },
  "drop-database": {
    usage: "drop-database --yes",
    about: "Delete the whole database: every collection, document and job.",
    run: async ({ flags }) => {
      confirmed(flags, "the whole database");
      return databaseOf(flags).dropDatabase();
    },
  },
  token: {
    usage: "token",
    about: "Print a short-lived token for one database, for curl or another tool.",
    run: async ({ flags }) => {
      const appId = appOf(flags) ?? fail("no_database", "Name the database: --app app_xxx, or set WHOP_DATABASE_APP.");
      return site("POST", "/api/cli/token", { app_id: appId });
    },
  },
  api: {
    usage: "api <METHOD> <path> [json]",
    about: "Any call to this database's HTTP API. The path starts after /v1/apps/<app>, such as /collections.",
    run: ({ args, flags }) => databaseOf(flags).request(need(args[0], "an HTTP method").toUpperCase(), need(args[1], "a path"), args[2] === undefined ? undefined : readJson(args[2], "the request body")),
  },
};

const HELP = `whop-database: read and change a database on database.whop.site from the terminal.

Usage: whop-database <command> [--app <app_id>]

Every command prints JSON on standard output. An error prints {"error": {"type", "message"}} on standard error and exits with 1.
JSON arguments also take - (read standard input) and @file.json.

Which database:
  --app app_xxx, or the WHOP_DATABASE_APP variable.

Who you are, first match wins:
  WHOP_DATABASE_TOKEN   a token from "whop-database token", or one your app's server made
  WHOP_API_KEY          a Whop API key. Your app's own key works on that app's database. Any other key needs --app, and the permission to deploy that app's builds
  whop-database login   sign in with Whop: every database you can open in the dashboard
  whop login            the sign-in of the Whop CLI: the database of each app whose builds you can deploy

Commands:
${Object.values(commands)
  .map((command) => `  ${command.usage}\n      ${command.about}`)
  .join("\n")}

Examples:
  whop-database login
  whop-database databases
  whop-database query games --app app_xxx --where state==lobby --order created_at:desc --limit 20
  whop-database upsert settings theme '{"mode":"dark"}' --app app_xxx
  echo '{"score":{"$increment":5}}' | whop-database update players user_123 - --app app_xxx
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      app: { type: "string", short: "a" },
      where: { type: "string", short: "w", multiple: true },
      order: { type: "string" },
      limit: { type: "string" },
      by: { type: "string" },
      id: { type: "string" },
      owner: { type: "string" },
      status: { type: "string" },
      in: { type: "string" },
      at: { type: "string" },
      code: { type: "string" },
      all: { type: "boolean" },
      yes: { type: "boolean" },
      "no-browser": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [name, ...args] = positionals;
  if (!name || values.help) return void process.stdout.write(name && commands[name] ? `whop-database ${commands[name].usage}\n    ${commands[name].about}\n` : HELP);
  const command = commands[name] ?? fail("unknown_command", `There is no "${name}" command. Run whop-database --help for the list.`);
  const result = await command.run({ args, flags: values });
  process.stdout.write(`${JSON.stringify(result === undefined ? { ok: true } : result, null, 2)}\n`);
}

main().catch((error: unknown) => {
  const known = error instanceof DatabaseError ? { type: error.type, message: error.message, status: error.status, ...error.details } : error instanceof CliError ? { type: error.type, message: error.message } : { type: "error", message: error instanceof Error ? error.message : String(error) };
  process.stderr.write(`${JSON.stringify({ error: known }, null, 2)}\n`);
  process.exitCode = 1;
});
