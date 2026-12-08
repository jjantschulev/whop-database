export class DatabaseError extends Error {
    status;
    type;
    details;
    constructor(status, type, message, 
    /** Set when `type` is "limit_reached": the limit, the plan, and where to upgrade. */
    details = {}) {
        super(message);
        this.status = status;
        this.type = type;
        this.details = details;
    }
}
/** In an update, adds `amount` to the number in a field: `players.update(id, { points: increment(100) })`. */
export const increment = (amount) => ({ $increment: amount });
const DEFAULT_URL = "https://database.ausjan.com";
const TRANSACTION_ATTEMPTS = 5;
const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
function milliseconds(duration) {
    if (typeof duration === "number")
        return duration;
    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration);
    if (!match)
        throw new Error(`"${duration}" is not a duration. Use a number of milliseconds, or text such as "20s" or "5m".`);
    return Number(match[1]) * UNITS[match[2]];
}
export class Database {
    options;
    realtime;
    /** The jobs this app has asked for: the newest 100, and a way to stop one that has not run yet. */
    jobs = {
        list: (filter = {}) => this.request("GET", `/jobs${filter.status ? `?status=${filter.status}` : ""}`).then((result) => result.data),
        cancel: (id) => this.request("DELETE", `/jobs/${id}`),
    };
    constructor(options = {}) {
        this.options = options;
    }
    collection(name) {
        return new Collection(this, name);
    }
    /** Sets who can use a collection besides the app's server, and which fields have an index. Creates the collection when it is new. */
    configure(name, settings) {
        return this.request("PUT", `/collections/${name}`, settings);
    }
    collections() {
        return this.request("GET", "/collections").then((result) => result.data);
    }
    /** Deletes a collection and all its documents. */
    dropCollection(name) {
        return this.request("DELETE", `/collections/${name}`);
    }
    /** Deletes the whole database: every collection, document and job. The next write starts a new, empty database. */
    dropDatabase() {
        return this.request("DELETE", "");
    }
    /**
     * Runs `run` and applies its writes together: all of them, or none. When a document that `run` read has changed
     * in the meantime, nothing is written and `run` starts again, so it can run more than once.
     */
    async transaction(run) {
        for (let attempt = 1;; attempt++) {
            const transaction = new Transaction(this);
            const result = await run(transaction);
            try {
                await this.request("POST", "/transactions", { reads: transaction.reads, writes: transaction.writes });
                return result;
            }
            catch (error) {
                if (!(error instanceof DatabaseError && error.details.retry) || attempt === TRANSACTION_ATTEMPTS)
                    throw error;
            }
        }
    }
    /**
     * Asks for a call to this app's `handler`: now, or later with `in` or `at`. It is retried until the handler succeeds.
     * An `id` succeeds once: asking again after it has succeeded does nothing. Asking again while it waits, or after it
     * failed or was canceled, starts it afresh with the new data and time.
     */
    job(name, data, options = {}) {
        return this.request("POST", "/jobs", {
            name,
            data,
            id: options.id,
            run_at: options.at?.toISOString(),
            delay_ms: options.in === undefined ? undefined : milliseconds(options.in),
        });
    }
    /** Who is in a room right now. */
    presence(room) {
        return new Presence(this, room);
    }
    /** The plan, this month's usage, and any limit this database's account has reached. */
    overview() {
        return this.request("GET", "");
    }
    /** The query shapes this database has run, with the fields that an index would help. */
    insights() {
        return this.request("GET", "/insights").then((result) => result.data);
    }
    /** On the app's server: a token that lets one signed-in user's browser use the database for an hour. */
    userToken(userId) {
        return this.request("POST", "/user_tokens", { user_id: userId });
    }
    /** @internal */
    async request(method, path, body) {
        const token = await this.token();
        const response = await (this.options.fetch ?? fetch)(`${this.base()}${path}`, {
            method,
            headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (response.status === 204)
            return undefined;
        const text = await response.text();
        let payload;
        try {
            payload = JSON.parse(text);
        }
        catch {
            // A body that is not JSON comes from in front of the database, such as a proxy or a crash.
            throw new DatabaseError(response.status, "error", text.trim().slice(0, 500) || response.statusText || `The database answered ${response.status}.`);
        }
        if (!response.ok)
            throw new DatabaseError(response.status, payload.error?.type ?? "error", payload.error?.message ?? response.statusText, payload.error);
        return payload;
    }
    /** @internal */
    listen(message, receive, onError) {
        this.realtime ??= new Realtime(() => this.socketUrl());
        return this.realtime.listen(message, receive, onError);
    }
    base() {
        return `${this.options.url ?? DEFAULT_URL}/v1/apps/${this.options.appId ?? "self"}`;
    }
    async token() {
        const { token } = this.options;
        return typeof token === "function" ? token() : (token ?? null);
    }
    async socketUrl() {
        const token = await this.token();
        return `${this.base().replace(/^http/, "ws")}/realtime${token ? `?token=${encodeURIComponent(token)}` : ""}`;
    }
}
export class Query {
    database;
    name;
    shape;
    constructor(database, name, shape = { where: [], order: null, limit: undefined }) {
        this.database = database;
        this.name = name;
        this.shape = shape;
    }
    where(field, operator, value) {
        return new Query(this.database, this.name, { ...this.shape, where: [...this.shape.where, [field, operator, value]] });
    }
    orderBy(field, direction = "asc") {
        return new Query(this.database, this.name, { ...this.shape, order: [field, direction] });
    }
    limit(count) {
        return new Query(this.database, this.name, { ...this.shape, limit: count });
    }
    list() {
        return this.database.request("POST", `/collections/${this.name}/query`, this.body()).then((result) => result.data);
    }
    /** Calls `listener` with the current result, then again after each change. Returns a function that stops it. */
    subscribe(listener, onError) {
        const documents = new Map();
        return this.database.listen({ type: "subscribe", collection: this.name, ...this.body() }, (message) => {
            if (message.type === "snapshot") {
                documents.clear();
                for (const document of message.data)
                    documents.set(document.id, document);
            }
            else if (message.type === "change" && message.change === "upsert")
                documents.set(message.document.id, message.document);
            else if (message.type === "change")
                documents.delete(message.document.id);
            else
                return;
            listener(sorted([...documents.values()], this.shape));
        }, onError);
    }
    /** How many documents match. */
    count() {
        return this.total({ op: "count" });
    }
    /** The sum of a number field over the documents that match. */
    sum(field) {
        return this.total({ op: "sum", field });
    }
    avg(field) {
        return this.total({ op: "avg", field });
    }
    min(field) {
        return this.total({ op: "min", field });
    }
    max(field) {
        return this.total({ op: "max", field });
    }
    /** Counts or sums for each value of a field: `answers.groupBy("choice").count()` gives `[{ group: "A", value: 12 }, …]`. */
    groupBy(field) {
        return new Grouped((aggregate) => this.aggregate({ ...aggregate, group_by: field }), (aggregate, listener, onError) => this.subscribeAggregate({ ...aggregate, group_by: field }, listener, onError));
    }
    /** Calls `listener` with the count, then again each time it changes. Returns a function that stops it. */
    subscribeCount(listener, onError) {
        return this.subscribeAggregate({ op: "count" }, (groups) => listener(groups[0]?.value ?? 0), onError);
    }
    /** @internal */
    aggregate(aggregate) {
        return this.database.request("POST", `/collections/${this.name}/aggregate`, { where: this.shape.where, ...aggregate }).then((result) => result.data);
    }
    /** @internal */
    subscribeAggregate(aggregate, listener, onError) {
        return this.database.listen({ type: "subscribe", collection: this.name, where: this.shape.where, aggregate }, (message) => message.type === "aggregate" && listener(message.data), onError);
    }
    /** A stable text form of the query, for use as a cache key. */
    key() {
        return JSON.stringify([this.name, this.body()]);
    }
    total(aggregate) {
        return this.aggregate(aggregate).then((groups) => groups[0]?.value);
    }
    body() {
        return { where: this.shape.where, order: this.shape.order ?? undefined, limit: this.shape.limit };
    }
}
export class Grouped {
    run;
    live;
    constructor(run, live) {
        this.run = run;
        this.live = live;
    }
    count() {
        return this.run({ op: "count" });
    }
    sum(field) {
        return this.run({ op: "sum", field });
    }
    avg(field) {
        return this.run({ op: "avg", field });
    }
    min(field) {
        return this.run({ op: "min", field });
    }
    max(field) {
        return this.run({ op: "max", field });
    }
    /** Calls `listener` with the count for each group, then again each time one changes. Returns a function that stops it. */
    subscribeCount(listener, onError) {
        return this.live({ op: "count" }, listener, onError);
    }
}
export class Collection extends Query {
    constructor(database, name) {
        super(database, name);
    }
    /**
     * Adds a document. With an `id` that the collection already has, it fails with a `conflict` error and changes nothing.
     * On the app's server, `owner` is the Whop user who owns the document. In a browser the owner is always the signed-in user.
     */
    insert(data, options = {}) {
        return this.database.request("POST", `/collections/${this.name}/documents`, { id: options.id, owner: options.owner, data });
    }
    /** The document, or null when there is none with this id. */
    async get(id) {
        try {
            return await this.database.request("GET", `/collections/${this.name}/documents/${id}`);
        }
        catch (error) {
            if (error instanceof DatabaseError && error.status === 404)
                return null;
            throw error;
        }
    }
    /** Changes the named fields and keeps the rest. A field set to null is removed. */
    update(id, changes) {
        return this.database.request("PATCH", `/collections/${this.name}/documents/${id}`, { data: changes });
    }
    /** Replaces the whole document's data. */
    set(id, data) {
        return this.database.request("PUT", `/collections/${this.name}/documents/${id}`, { data });
    }
    delete(id) {
        return this.database.request("DELETE", `/collections/${this.name}/documents/${id}`);
    }
}
/** The reads and writes of one run of a transaction's function. Reads happen at once. Writes wait for the end. */
export class Transaction {
    database;
    /** @internal */
    reads = [];
    /** @internal */
    writes = [];
    constructor(database) {
        this.database = database;
    }
    collection(name) {
        return {
            get: async (id) => {
                const document = await this.database.collection(name).get(id);
                this.reads.push({ collection: name, id, version: document?.version ?? null });
                return document;
            },
            insert: (data, options = {}) => void this.writes.push({ type: "insert", collection: name, id: options.id, owner: options.owner, data }),
            update: (id, changes) => void this.writes.push({ type: "update", collection: name, id, data: changes }),
            set: (id, data) => void this.writes.push({ type: "set", collection: name, id, data }),
            delete: (id) => void this.writes.push({ type: "delete", collection: name, id }),
        };
    }
}
export class Presence {
    database;
    room;
    constructor(database, room) {
        this.database = database;
        this.room = room;
    }
    /** Who is in the room now. */
    get() {
        return this.database.request("GET", `/presence/${this.room}`);
    }
    count() {
        return this.get().then((room) => room.count);
    }
    /**
     * Calls `listener` with who is in the room, then again when someone joins or leaves. With a `state`, this connection
     * is in the room too, until the returned function is called or the page closes.
     */
    subscribe(listener, state, onError) {
        return this.database.listen({ type: "presence", room: this.room, state }, (message) => message.type === "presence" && listener({ count: message.count, members: message.members }), onError);
    }
}
const RECONNECT_MS = [500, 1000, 2000, 5000, 10000];
/** One WebSocket for everything a database listens to. It reconnects and asks for everything again after a drop. */
class Realtime {
    url;
    socket;
    listeners = new Map();
    nextId = 0;
    attempts = 0;
    connecting = false;
    constructor(url) {
        this.url = url;
    }
    listen(message, receive, onError) {
        const id = String(++this.nextId);
        this.listeners.set(id, { message, receive, onError });
        if (this.socket?.readyState === WebSocket.OPEN)
            this.send(id);
        else
            void this.connect();
        return () => {
            this.listeners.delete(id);
            if (this.socket?.readyState === WebSocket.OPEN)
                this.socket.send(JSON.stringify({ type: "unsubscribe", id }));
            if (this.listeners.size === 0)
                this.socket?.close();
        };
    }
    /** Two listeners that start together share one connection: the second waits for the socket that the first is opening. */
    async connect() {
        if (this.connecting || (this.socket && this.socket.readyState <= WebSocket.OPEN))
            return;
        this.connecting = true;
        const socket = new WebSocket(await this.url().finally(() => (this.connecting = false)));
        this.socket = socket;
        socket.addEventListener("open", () => {
            this.attempts = 0;
            for (const id of this.listeners.keys())
                this.send(id);
        });
        socket.addEventListener("message", (event) => {
            const message = JSON.parse(event.data);
            const listener = message.id === undefined ? undefined : this.listeners.get(message.id);
            if (!listener)
                return;
            if (message.type === "error")
                listener.onError?.(new DatabaseError(0, message.error.type, message.error.message, message.error));
            else
                listener.receive(message);
        });
        socket.addEventListener("close", () => {
            if (this.listeners.size === 0)
                return;
            setTimeout(() => void this.connect(), RECONNECT_MS[Math.min(this.attempts++, RECONNECT_MS.length - 1)]);
        });
    }
    send(id) {
        this.socket.send(JSON.stringify({ ...this.listeners.get(id).message, id }));
    }
}
function fieldOf(document, field) {
    if (field === "id" || field === "owner" || field === "created_at" || field === "updated_at")
        return document[field];
    return field.split(".").reduce((value, key) => (value !== null && typeof value === "object" ? value[key] : undefined), document.data);
}
/** Keeps a live result in the same order, and within the same limit, as the query that the server ran. */
function sorted(documents, query) {
    const [field, direction] = query.order ?? ["created_at", "asc"];
    const sign = direction === "asc" ? 1 : -1;
    const compare = (left, right) => (left === right ? 0 : left === undefined || left === null ? -1 : right === undefined || right === null ? 1 : left < right ? -1 : 1);
    documents.sort((left, right) => sign * (compare(fieldOf(left, field), fieldOf(right, field)) || compare(left.id, right.id)));
    return query.limit === undefined ? documents : documents.slice(0, query.limit);
}
