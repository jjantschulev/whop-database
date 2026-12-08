export type Operator = "==" | "!=" | "<" | "<=" | ">" | ">=" | "in";
export type Access = "server" | "public-read" | "signed-in" | "owner";

export type Document<Data = Record<string, unknown>> = {
  id: string;
  /** Goes up by one with each change. */
  version: number;
  /** The Whop user who created the document from a browser, or null when the app's server created it. */
  owner: string | null;
  data: Data;
  created_at: string;
  updated_at: string;
};

export type Job = {
  id: string;
  name: string;
  data: unknown;
  status: "pending" | "succeeded" | "failed" | "canceled";
  attempts: number;
  last_error: string | null;
  run_at: string;
  created_at: string;
  updated_at: string;
};

export type Group = { group: string | number | null; value: number | null };
export type Member<State = unknown> = { user_id: string | null; state: State };
export type Room<State = unknown> = { count: number; members: Member<State>[] };
export type Token = string | null | (() => string | null | Promise<string | null>);
/** A length of time: milliseconds as a number, or text such as "20s", "5m", "2h" or "1d". */
export type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`;

export type DatabaseOptions = {
  /** The app whose database this is. Leave it out on the app's own server, where the token names the app. */
  appId?: string;
  token?: Token;
  url?: string;
  fetch?: typeof fetch;
};

export class DatabaseError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    message: string,
    /** Set when `type` is "limit_reached": the limit, the plan, and where to upgrade. */
    readonly details: { limit?: string; plan?: string; upgrade_url?: string; retry?: boolean } = {},
  ) {
    super(message);
  }
}

/** In an update, adds `amount` to the number in a field: `players.update(id, { points: increment(100) })`. */
export const increment = (amount: number) => ({ $increment: amount }) as unknown as number;

type ErrorBody = { type: string; message: string; limit?: string; plan?: string; upgrade_url?: string; retry?: boolean };
type QueryShape = { where: [string, Operator, unknown][]; order: [string, "asc" | "desc"] | null; limit: number | undefined };
type AggregateShape = { op: "count" | "sum" | "avg" | "min" | "max"; field?: string; group_by?: string };
type Changes<Data> = { [Key in keyof Data]?: Data[Key] | null };
type Write = { type: "insert" | "update" | "set" | "delete"; collection: string; id?: string; owner?: string; data?: unknown };
type OnError = (error: DatabaseError) => void;

const DEFAULT_URL = "https://database.ausjan.com";
const TRANSACTION_ATTEMPTS = 5;
const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

function milliseconds(duration: Duration): number {
  if (typeof duration === "number") return duration;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration);
  if (!match) throw new Error(`"${duration}" is not a duration. Use a number of milliseconds, or text such as "20s" or "5m".`);
  return Number(match[1]) * UNITS[match[2] as keyof typeof UNITS];
}

export class Database {
  private realtime: Realtime | undefined;

  /** The jobs this app has asked for: the newest 100, and a way to stop one that has not run yet. */
  readonly jobs = {
    list: (filter: { status?: Job["status"] } = {}): Promise<Job[]> => this.request<{ data: Job[] }>("GET", `/jobs${filter.status ? `?status=${filter.status}` : ""}`).then((result) => result.data),
    cancel: (id: string): Promise<void> => this.request("DELETE", `/jobs/${id}`),
  };

  constructor(readonly options: DatabaseOptions = {}) {}

  collection<Data = Record<string, unknown>>(name: string): Collection<Data> {
    return new Collection<Data>(this, name);
  }

  /** Sets who can use a collection besides the app's server, and which fields have an index. Creates the collection when it is new. */
  configure(name: string, settings: { access?: Access; indexes?: string[] }): Promise<{ name: string; access: Access; indexes: string[] }> {
    return this.request("PUT", `/collections/${name}`, settings);
  }

  collections(): Promise<{ name: string; access: Access; indexes: string[]; documents: number }[]> {
    return this.request<{ data: never }>("GET", "/collections").then((result) => result.data);
  }

  /** Deletes a collection and all its documents. */
  dropCollection(name: string): Promise<void> {
    return this.request("DELETE", `/collections/${name}`);
  }

  /** Deletes the whole database: every collection, document and job. The next write starts a new, empty database. */
  dropDatabase(): Promise<void> {
    return this.request("DELETE", "");
  }

  /**
   * Runs `run` and applies its writes together: all of them, or none. When a document that `run` read has changed
   * in the meantime, nothing is written and `run` starts again, so it can run more than once.
   */
  async transaction<Result>(run: (transaction: Transaction) => Promise<Result>): Promise<Result> {
    for (let attempt = 1; ; attempt++) {
      const transaction = new Transaction(this);
      const result = await run(transaction);
      try {
        await this.request("POST", "/transactions", { reads: transaction.reads, writes: transaction.writes });
        return result;
      } catch (error) {
        if (!(error instanceof DatabaseError && error.details.retry) || attempt === TRANSACTION_ATTEMPTS) throw error;
      }
    }
  }

  /**
   * Asks for a call to this app's `handler`: now, or later with `in` or `at`. It is retried until the handler succeeds.
   * An `id` succeeds once: asking again after it has succeeded does nothing. Asking again while it waits, or after it
   * failed or was canceled, starts it afresh with the new data and time.
   */
  job(name: string, data?: unknown, options: { id?: string; in?: Duration; at?: Date } = {}): Promise<Job> {
    return this.request("POST", "/jobs", {
      name,
      data,
      id: options.id,
      run_at: options.at?.toISOString(),
      delay_ms: options.in === undefined ? undefined : milliseconds(options.in),
    });
  }

  /** Who is in a room right now. */
  presence<State = unknown>(room: string): Presence<State> {
    return new Presence<State>(this, room);
  }

  /** The plan, this month's usage, and any limit this database's account has reached. */
  overview(): Promise<Record<string, unknown>> {
    return this.request("GET", "");
  }

  /** The query shapes this database has run, with the fields that an index would help. */
  insights(): Promise<{ collection: string; fields: string[]; suggested_indexes: string[]; count: number; average_ms: number; last_at: string }[]> {
    return this.request<{ data: never }>("GET", "/insights").then((result) => result.data);
  }

  /** On the app's server: a token that lets one signed-in user's browser use the database for an hour. */
  userToken(userId: string): Promise<{ token: string; expires_at: string }> {
    return this.request("POST", "/user_tokens", { user_id: userId });
  }

  /** @internal */
  async request<Result>(method: string, path: string, body?: unknown): Promise<Result> {
    const token = await this.token();
    const response = await (this.options.fetch ?? fetch)(`${this.base()}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) return undefined as Result;
    const text = await response.text();
    let payload: { error?: ErrorBody };
    try {
      payload = JSON.parse(text) as { error?: ErrorBody };
    } catch {
      // A body that is not JSON comes from in front of the database, such as a proxy or a crash.
      throw new DatabaseError(response.status, "error", text.trim().slice(0, 500) || response.statusText || `The database answered ${response.status}.`);
    }
    if (!response.ok) throw new DatabaseError(response.status, payload.error?.type ?? "error", payload.error?.message ?? response.statusText, payload.error);
    return payload as Result;
  }

  /** @internal */
  listen(message: Record<string, unknown>, receive: (message: ServerMessage) => void, onError?: OnError): () => void {
    this.realtime ??= new Realtime(() => this.socketUrl());
    return this.realtime.listen(message, receive, onError);
  }

  private base(): string {
    return `${this.options.url ?? DEFAULT_URL}/v1/apps/${this.options.appId ?? "self"}`;
  }

  private async token(): Promise<string | null> {
    const { token } = this.options;
    return typeof token === "function" ? token() : (token ?? null);
  }

  private async socketUrl(): Promise<string> {
    const token = await this.token();
    return `${this.base().replace(/^http/, "ws")}/realtime${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  }
}

export class Query<Data = Record<string, unknown>> {
  constructor(
    protected readonly database: Database,
    protected readonly name: string,
    protected readonly shape: QueryShape = { where: [], order: null, limit: undefined },
  ) {}

  where(field: string, operator: Operator, value: unknown): Query<Data> {
    return new Query(this.database, this.name, { ...this.shape, where: [...this.shape.where, [field, operator, value]] });
  }

  orderBy(field: string, direction: "asc" | "desc" = "asc"): Query<Data> {
    return new Query(this.database, this.name, { ...this.shape, order: [field, direction] });
  }

  limit(count: number): Query<Data> {
    return new Query(this.database, this.name, { ...this.shape, limit: count });
  }

  list(): Promise<Document<Data>[]> {
    return this.database.request<{ data: Document<Data>[] }>("POST", `/collections/${this.name}/query`, this.body()).then((result) => result.data);
  }

  /** Calls `listener` with the current result, then again after each change. Returns a function that stops it. */
  subscribe(listener: (documents: Document<Data>[]) => void, onError?: OnError): () => void {
    const documents = new Map<string, Document<Data>>();
    return this.database.listen(
      { type: "subscribe", collection: this.name, ...this.body() },
      (message) => {
        if (message.type === "snapshot") {
          documents.clear();
          for (const document of message.data as Document<Data>[]) documents.set(document.id, document);
        } else if (message.type === "change" && message.change === "upsert") documents.set(message.document.id, message.document as Document<Data>);
        else if (message.type === "change") documents.delete(message.document.id);
        else return;
        listener(sorted([...documents.values()], this.shape));
      },
      onError,
    );
  }

  /** How many documents match. */
  count(): Promise<number> {
    return this.total({ op: "count" });
  }

  /** The sum of a number field over the documents that match. */
  sum(field: string): Promise<number> {
    return this.total({ op: "sum", field });
  }

  avg(field: string): Promise<number | null> {
    return this.total({ op: "avg", field });
  }

  min(field: string): Promise<number | null> {
    return this.total({ op: "min", field });
  }

  max(field: string): Promise<number | null> {
    return this.total({ op: "max", field });
  }

  /** Counts or sums for each value of a field: `answers.groupBy("choice").count()` gives `[{ group: "A", value: 12 }, …]`. */
  groupBy(field: string): Grouped {
    return new Grouped((aggregate) => this.aggregate({ ...aggregate, group_by: field }), (aggregate, listener, onError) => this.subscribeAggregate({ ...aggregate, group_by: field }, listener, onError));
  }

  /** Calls `listener` with the count, then again each time it changes. Returns a function that stops it. */
  subscribeCount(listener: (count: number) => void, onError?: OnError): () => void {
    return this.subscribeAggregate({ op: "count" }, (groups) => listener(groups[0]?.value ?? 0), onError);
  }

  /** @internal */
  aggregate(aggregate: AggregateShape): Promise<Group[]> {
    return this.database.request<{ data: Group[] }>("POST", `/collections/${this.name}/aggregate`, { where: this.shape.where, ...aggregate }).then((result) => result.data);
  }

  /** @internal */
  subscribeAggregate(aggregate: AggregateShape, listener: (groups: Group[]) => void, onError?: OnError): () => void {
    return this.database.listen({ type: "subscribe", collection: this.name, where: this.shape.where, aggregate }, (message) => message.type === "aggregate" && listener(message.data), onError);
  }

  /** A stable text form of the query, for use as a cache key. */
  key(): string {
    return JSON.stringify([this.name, this.body()]);
  }

  private total(aggregate: AggregateShape): Promise<number> {
    return this.aggregate(aggregate).then((groups) => groups[0]?.value as number);
  }

  private body() {
    return { where: this.shape.where, order: this.shape.order ?? undefined, limit: this.shape.limit };
  }
}

export class Grouped {
  constructor(
    private readonly run: (aggregate: AggregateShape) => Promise<Group[]>,
    private readonly live: (aggregate: AggregateShape, listener: (groups: Group[]) => void, onError?: OnError) => () => void,
  ) {}

  count(): Promise<Group[]> {
    return this.run({ op: "count" });
  }

  sum(field: string): Promise<Group[]> {
    return this.run({ op: "sum", field });
  }

  avg(field: string): Promise<Group[]> {
    return this.run({ op: "avg", field });
  }

  min(field: string): Promise<Group[]> {
    return this.run({ op: "min", field });
  }

  max(field: string): Promise<Group[]> {
    return this.run({ op: "max", field });
  }

  /** Calls `listener` with the count for each group, then again each time one changes. Returns a function that stops it. */
  subscribeCount(listener: (groups: Group[]) => void, onError?: OnError): () => void {
    return this.live({ op: "count" }, listener, onError);
  }
}

export class Collection<Data = Record<string, unknown>> extends Query<Data> {
  constructor(database: Database, name: string) {
    super(database, name);
  }

  /**
   * Adds a document. With an `id` that the collection already has, it fails with a `conflict` error and changes nothing.
   * On the app's server, `owner` is the Whop user who owns the document. In a browser the owner is always the signed-in user.
   */
  insert(data: Data, options: { id?: string; owner?: string } = {}): Promise<Document<Data>> {
    return this.database.request("POST", `/collections/${this.name}/documents`, { id: options.id, owner: options.owner, data });
  }

  /** The document, or null when there is none with this id. */
  async get(id: string): Promise<Document<Data> | null> {
    try {
      return await this.database.request<Document<Data>>("GET", `/collections/${this.name}/documents/${id}`);
    } catch (error) {
      if (error instanceof DatabaseError && error.status === 404) return null;
      throw error;
    }
  }

  /** Changes the named fields and keeps the rest. A field set to null is removed. */
  update(id: string, changes: Changes<Data>): Promise<Document<Data>> {
    return this.database.request("PATCH", `/collections/${this.name}/documents/${id}`, { data: changes });
  }

  /** Replaces the whole document's data. */
  set(id: string, data: Data): Promise<Document<Data>> {
    return this.database.request("PUT", `/collections/${this.name}/documents/${id}`, { data });
  }

  delete(id: string): Promise<void> {
    return this.database.request("DELETE", `/collections/${this.name}/documents/${id}`);
  }
}

/** The reads and writes of one run of a transaction's function. Reads happen at once. Writes wait for the end. */
export class Transaction {
  /** @internal */
  readonly reads: { collection: string; id: string; version: number | null }[] = [];
  /** @internal */
  readonly writes: Write[] = [];

  constructor(private readonly database: Database) {}

  collection<Data = Record<string, unknown>>(name: string) {
    return {
      get: async (id: string): Promise<Document<Data> | null> => {
        const document = await this.database.collection<Data>(name).get(id);
        this.reads.push({ collection: name, id, version: document?.version ?? null });
        return document;
      },
      insert: (data: Data, options: { id?: string; owner?: string } = {}): void => void this.writes.push({ type: "insert", collection: name, id: options.id, owner: options.owner, data }),
      update: (id: string, changes: Changes<Data>): void => void this.writes.push({ type: "update", collection: name, id, data: changes }),
      set: (id: string, data: Data): void => void this.writes.push({ type: "set", collection: name, id, data }),
      delete: (id: string): void => void this.writes.push({ type: "delete", collection: name, id }),
    };
  }
}

export class Presence<State = unknown> {
  constructor(
    private readonly database: Database,
    readonly room: string,
  ) {}

  /** Who is in the room now. */
  get(): Promise<Room<State>> {
    return this.database.request("GET", `/presence/${this.room}`);
  }

  count(): Promise<number> {
    return this.get().then((room) => room.count);
  }

  /**
   * Calls `listener` with who is in the room, then again when someone joins or leaves. With a `state`, this connection
   * is in the room too, until the returned function is called or the page closes.
   */
  subscribe(listener: (room: Room<State>) => void, state?: State, onError?: OnError): () => void {
    return this.database.listen({ type: "presence", room: this.room, state }, (message) => message.type === "presence" && listener({ count: message.count, members: message.members as Member<State>[] }), onError);
  }
}

type ServerMessage =
  | { type: "snapshot"; id: string; data: Document<unknown>[] }
  | { type: "change"; id: string; change: "upsert" | "remove"; document: Document<unknown> }
  | { type: "aggregate"; id: string; data: Group[] }
  | { type: "presence"; id: string; count: number; members: Member[] }
  | { type: "error"; id?: string; error: ErrorBody };
type Listener = { message: Record<string, unknown>; receive: (message: ServerMessage) => void; onError?: OnError };

const RECONNECT_MS = [500, 1000, 2000, 5000, 10000];

/** One WebSocket for everything a database listens to. It reconnects and asks for everything again after a drop. */
class Realtime {
  private socket: WebSocket | undefined;
  private listeners = new Map<string, Listener>();
  private nextId = 0;
  private attempts = 0;
  private connecting = false;

  constructor(private readonly url: () => Promise<string>) {}

  listen(message: Record<string, unknown>, receive: (message: ServerMessage) => void, onError?: OnError): () => void {
    const id = String(++this.nextId);
    this.listeners.set(id, { message, receive, onError });
    if (this.socket?.readyState === WebSocket.OPEN) this.send(id);
    else void this.connect();
    return () => {
      this.listeners.delete(id);
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "unsubscribe", id }));
      if (this.listeners.size === 0) this.socket?.close();
    };
  }

  /** Two listeners that start together share one connection: the second waits for the socket that the first is opening. */
  private async connect(): Promise<void> {
    if (this.connecting || (this.socket && this.socket.readyState <= WebSocket.OPEN)) return;
    this.connecting = true;
    const socket = new WebSocket(await this.url().finally(() => (this.connecting = false)));
    this.socket = socket;
    socket.addEventListener("open", () => {
      this.attempts = 0;
      for (const id of this.listeners.keys()) this.send(id);
    });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data as string) as ServerMessage;
      const listener = message.id === undefined ? undefined : this.listeners.get(message.id);
      if (!listener) return;
      if (message.type === "error") listener.onError?.(new DatabaseError(0, message.error.type, message.error.message, message.error));
      else listener.receive(message);
    });
    socket.addEventListener("close", () => {
      if (this.listeners.size === 0) return;
      setTimeout(() => void this.connect(), RECONNECT_MS[Math.min(this.attempts++, RECONNECT_MS.length - 1)]);
    });
  }

  private send(id: string): void {
    this.socket!.send(JSON.stringify({ ...this.listeners.get(id)!.message, id }));
  }
}

function fieldOf(document: Document<unknown>, field: string): unknown {
  if (field === "id" || field === "owner" || field === "created_at" || field === "updated_at") return document[field];
  return field.split(".").reduce<unknown>((value, key) => (value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined), document.data);
}

/** Keeps a live result in the same order, and within the same limit, as the query that the server ran. */
function sorted<Data>(documents: Document<Data>[], query: QueryShape): Document<Data>[] {
  const [field, direction] = query.order ?? ["created_at", "asc"];
  const sign = direction === "asc" ? 1 : -1;
  const compare = (left: unknown, right: unknown) => (left === right ? 0 : left === undefined || left === null ? -1 : right === undefined || right === null ? 1 : (left as number) < (right as number) ? -1 : 1);
  documents.sort((left, right) => sign * (compare(fieldOf(left, field), fieldOf(right, field)) || compare(left.id, right.id)));
  return query.limit === undefined ? documents : documents.slice(0, query.limit);
}
