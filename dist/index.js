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
const DEFAULT_URL = "https://database.ausjan.com";
export class Database {
    options;
    realtime;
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
    dropCollection(name) {
        return this.request("DELETE", `/collections/${name}`);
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
        const payload = (await response.json());
        if (!response.ok)
            throw new DatabaseError(response.status, payload.error?.type ?? "error", payload.error?.message ?? response.statusText, payload.error);
        return payload;
    }
    /** @internal */
    subscribe(collection, query, listener, onError) {
        this.realtime ??= new Realtime(() => this.socketUrl());
        return this.realtime.subscribe(collection, query, listener, onError);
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
        return this.database.subscribe(this.name, this.shape, listener, onError);
    }
    /** A stable text form of the query, for use as a cache key. */
    key() {
        return JSON.stringify([this.name, this.body()]);
    }
    body() {
        return { where: this.shape.where, order: this.shape.order ?? undefined, limit: this.shape.limit };
    }
}
export class Collection extends Query {
    constructor(database, name) {
        super(database, name);
    }
    insert(data, options = {}) {
        return this.database.request("POST", `/collections/${this.name}/documents`, { id: options.id, data });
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
const RECONNECT_MS = [500, 1000, 2000, 5000, 10000];
/** One WebSocket for all of a database's subscriptions. It reconnects and subscribes again after a drop. */
class Realtime {
    url;
    socket;
    subscriptions = new Map();
    nextId = 0;
    attempts = 0;
    constructor(url) {
        this.url = url;
    }
    subscribe(collection, query, listener, onError) {
        const id = String(++this.nextId);
        this.subscriptions.set(id, { collection, query, listener, onError, documents: new Map() });
        if (this.socket?.readyState === WebSocket.OPEN)
            this.send(id);
        else
            void this.connect();
        return () => {
            this.subscriptions.delete(id);
            if (this.socket?.readyState === WebSocket.OPEN)
                this.socket.send(JSON.stringify({ type: "unsubscribe", id }));
            if (this.subscriptions.size === 0)
                this.socket?.close();
        };
    }
    async connect() {
        if (this.socket && this.socket.readyState <= WebSocket.OPEN)
            return;
        const socket = new WebSocket(await this.url());
        this.socket = socket;
        socket.addEventListener("open", () => {
            this.attempts = 0;
            for (const id of this.subscriptions.keys())
                this.send(id);
        });
        socket.addEventListener("message", (event) => this.receive(JSON.parse(event.data)));
        socket.addEventListener("close", () => {
            if (this.subscriptions.size === 0)
                return;
            setTimeout(() => void this.connect(), RECONNECT_MS[Math.min(this.attempts++, RECONNECT_MS.length - 1)]);
        });
    }
    send(id) {
        const { collection, query } = this.subscriptions.get(id);
        this.socket.send(JSON.stringify({ type: "subscribe", id, collection, where: query.where, order: query.order ?? undefined, limit: query.limit }));
    }
    receive(message) {
        const subscription = message.id === undefined ? undefined : this.subscriptions.get(message.id);
        if (!subscription)
            return;
        if (message.type === "error")
            return subscription.onError?.(new DatabaseError(0, message.error.type, message.error.message, message.error));
        if (message.type === "snapshot")
            subscription.documents = new Map(message.data.map((document) => [document.id, document]));
        else if (message.change === "upsert")
            subscription.documents.set(message.document.id, message.document);
        else
            subscription.documents.delete(message.document.id);
        subscription.listener(sorted([...subscription.documents.values()], subscription.query));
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
