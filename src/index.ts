export type Operator = "==" | "!=" | "<" | "<=" | ">" | ">=" | "in";
export type Access = "server" | "public-read" | "signed-in" | "owner";

export type Document<Data = Record<string, unknown>> = {
  id: string;
  /** The Whop user who created the document from a browser, or null when the app's server created it. */
  owner: string | null;
  data: Data;
  created_at: string;
  updated_at: string;
};

export type Token = string | null | (() => string | null | Promise<string | null>);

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
    readonly details: { limit?: string; plan?: string; upgrade_url?: string } = {},
  ) {
    super(message);
  }
}

type ErrorBody = { type: string; message: string; limit?: string; plan?: string; upgrade_url?: string };
type QueryShape = { where: [string, Operator, unknown][]; order: [string, "asc" | "desc"] | null; limit: number | undefined };
type Listener<Data> = (documents: Document<Data>[]) => void;

const DEFAULT_URL = "https://database.ausjan.com";

export class Database {
  private realtime: Realtime | undefined;

  constructor(private readonly options: DatabaseOptions = {}) {}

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

  dropCollection(name: string): Promise<void> {
    return this.request("DELETE", `/collections/${name}`);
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
    const payload = (await response.json()) as { error?: ErrorBody };
    if (!response.ok) throw new DatabaseError(response.status, payload.error?.type ?? "error", payload.error?.message ?? response.statusText, payload.error);
    return payload as Result;
  }

  /** @internal */
  subscribe<Data>(collection: string, query: QueryShape, listener: Listener<Data>, onError?: (error: DatabaseError) => void): () => void {
    this.realtime ??= new Realtime(() => this.socketUrl());
    return this.realtime.subscribe(collection, query, listener as Listener<unknown>, onError);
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
  subscribe(listener: Listener<Data>, onError?: (error: DatabaseError) => void): () => void {
    return this.database.subscribe(this.name, this.shape, listener, onError);
  }

  /** A stable text form of the query, for use as a cache key. */
  key(): string {
    return JSON.stringify([this.name, this.body()]);
  }

  private body() {
    return { where: this.shape.where, order: this.shape.order ?? undefined, limit: this.shape.limit };
  }
}

export class Collection<Data = Record<string, unknown>> extends Query<Data> {
  constructor(database: Database, name: string) {
    super(database, name);
  }

  insert(data: Data, options: { id?: string } = {}): Promise<Document<Data>> {
    return this.database.request("POST", `/collections/${this.name}/documents`, { id: options.id, data });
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
  update(id: string, changes: { [Key in keyof Data]?: Data[Key] | null }): Promise<Document<Data>> {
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

type Subscription = { collection: string; query: QueryShape; listener: Listener<unknown>; onError?: (error: DatabaseError) => void; documents: Map<string, Document<unknown>> };
type ServerMessage =
  | { type: "snapshot"; id: string; data: Document<unknown>[] }
  | { type: "change"; id: string; change: "upsert" | "remove"; document: Document<unknown> }
  | { type: "error"; id?: string; error: ErrorBody };

const RECONNECT_MS = [500, 1000, 2000, 5000, 10000];

/** One WebSocket for all of a database's subscriptions. It reconnects and subscribes again after a drop. */
class Realtime {
  private socket: WebSocket | undefined;
  private subscriptions = new Map<string, Subscription>();
  private nextId = 0;
  private attempts = 0;

  constructor(private readonly url: () => Promise<string>) {}

  subscribe(collection: string, query: QueryShape, listener: Listener<unknown>, onError?: (error: DatabaseError) => void): () => void {
    const id = String(++this.nextId);
    this.subscriptions.set(id, { collection, query, listener, onError, documents: new Map() });
    if (this.socket?.readyState === WebSocket.OPEN) this.send(id);
    else void this.connect();
    return () => {
      this.subscriptions.delete(id);
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "unsubscribe", id }));
      if (this.subscriptions.size === 0) this.socket?.close();
    };
  }

  private async connect(): Promise<void> {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    const socket = new WebSocket(await this.url());
    this.socket = socket;
    socket.addEventListener("open", () => {
      this.attempts = 0;
      for (const id of this.subscriptions.keys()) this.send(id);
    });
    socket.addEventListener("message", (event) => this.receive(JSON.parse(event.data as string) as ServerMessage));
    socket.addEventListener("close", () => {
      if (this.subscriptions.size === 0) return;
      setTimeout(() => void this.connect(), RECONNECT_MS[Math.min(this.attempts++, RECONNECT_MS.length - 1)]);
    });
  }

  private send(id: string): void {
    const { collection, query } = this.subscriptions.get(id)!;
    this.socket!.send(JSON.stringify({ type: "subscribe", id, collection, where: query.where, order: query.order ?? undefined, limit: query.limit }));
  }

  private receive(message: ServerMessage): void {
    const subscription = message.id === undefined ? undefined : this.subscriptions.get(message.id);
    if (!subscription) return;
    if (message.type === "error") return subscription.onError?.(new DatabaseError(0, message.error.type, message.error.message, message.error));

    if (message.type === "snapshot") subscription.documents = new Map(message.data.map((document) => [document.id, document]));
    else if (message.change === "upsert") subscription.documents.set(message.document.id, message.document);
    else subscription.documents.delete(message.document.id);
    subscription.listener(sorted([...subscription.documents.values()], subscription.query));
  }
}

function fieldOf(document: Document<unknown>, field: string): unknown {
  if (field === "id" || field === "owner" || field === "created_at" || field === "updated_at") return document[field];
  return field.split(".").reduce<unknown>((value, key) => (value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined), document.data);
}

/** Keeps a live result in the same order, and within the same limit, as the query that the server ran. */
function sorted(documents: Document<unknown>[], query: QueryShape): Document<unknown>[] {
  const [field, direction] = query.order ?? ["created_at", "asc"];
  const sign = direction === "asc" ? 1 : -1;
  const compare = (left: unknown, right: unknown) => (left === right ? 0 : left === undefined || left === null ? -1 : right === undefined || right === null ? 1 : (left as number) < (right as number) ? -1 : 1);
  documents.sort((left, right) => sign * (compare(fieldOf(left, field), fieldOf(right, field)) || compare(left.id, right.id)));
  return query.limit === undefined ? documents : documents.slice(0, query.limit);
}
