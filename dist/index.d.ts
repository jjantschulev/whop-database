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
export type Group = {
    group: string | number | null;
    value: number | null;
};
export type Member<State = unknown> = {
    user_id: string | null;
    state: State;
};
export type Room<State = unknown> = {
    count: number;
    members: Member<State>[];
};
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
export declare class DatabaseError extends Error {
    readonly status: number;
    readonly type: string;
    /** Set when `type` is "limit_reached": the limit, the plan, and where to upgrade. */
    readonly details: {
        limit?: string;
        plan?: string;
        upgrade_url?: string;
        retry?: boolean;
    };
    constructor(status: number, type: string, message: string, 
    /** Set when `type` is "limit_reached": the limit, the plan, and where to upgrade. */
    details?: {
        limit?: string;
        plan?: string;
        upgrade_url?: string;
        retry?: boolean;
    });
}
/** In an update, adds `amount` to the number in a field: `players.update(id, { points: increment(100) })`. */
export declare const increment: (amount: number) => number;
type ErrorBody = {
    type: string;
    message: string;
    limit?: string;
    plan?: string;
    upgrade_url?: string;
    retry?: boolean;
};
type QueryShape = {
    where: [string, Operator, unknown][];
    order: [string, "asc" | "desc"] | null;
    limit: number | undefined;
};
type AggregateShape = {
    op: "count" | "sum" | "avg" | "min" | "max";
    field?: string;
    group_by?: string;
};
type Changes<Data> = {
    [Key in keyof Data]?: Data[Key] | null;
};
type Write = {
    type: "insert" | "update" | "set" | "delete";
    collection: string;
    id?: string;
    owner?: string;
    data?: unknown;
};
type OnError = (error: DatabaseError) => void;
export declare class Database {
    readonly options: DatabaseOptions;
    private realtime;
    /** The jobs this app has asked for: the newest 100, and a way to stop one that has not run yet. */
    readonly jobs: {
        list: (filter?: {
            status?: Job["status"];
        }) => Promise<Job[]>;
        cancel: (id: string) => Promise<void>;
    };
    constructor(options?: DatabaseOptions);
    collection<Data = Record<string, unknown>>(name: string): Collection<Data>;
    /** Sets who can use a collection besides the app's server, and which fields have an index. Creates the collection when it is new. */
    configure(name: string, settings: {
        access?: Access;
        indexes?: string[];
    }): Promise<{
        name: string;
        access: Access;
        indexes: string[];
    }>;
    collections(): Promise<{
        name: string;
        access: Access;
        indexes: string[];
        documents: number;
    }[]>;
    /** Deletes a collection and all its documents. */
    dropCollection(name: string): Promise<void>;
    /** Deletes the whole database: every collection, document and job. The next write starts a new, empty database. */
    dropDatabase(): Promise<void>;
    /**
     * Runs `run` and applies its writes together: all of them, or none. When a document that `run` read has changed
     * in the meantime, nothing is written and `run` starts again, so it can run more than once.
     */
    transaction<Result>(run: (transaction: Transaction) => Promise<Result>): Promise<Result>;
    /**
     * Asks for a call to this app's `handler`: now, or later with `in` or `at`. It is retried until the handler succeeds.
     * An `id` succeeds once: asking again after it has succeeded does nothing. Asking again while it waits, or after it
     * failed or was canceled, starts it afresh with the new data and time.
     */
    job(name: string, data?: unknown, options?: {
        id?: string;
        in?: Duration;
        at?: Date;
    }): Promise<Job>;
    /** Who is in a room right now. */
    presence<State = unknown>(room: string): Presence<State>;
    /** The plan, this month's usage, and any limit this database's account has reached. */
    overview(): Promise<Record<string, unknown>>;
    /** The query shapes this database has run, with the fields that an index would help. */
    insights(): Promise<{
        collection: string;
        fields: string[];
        suggested_indexes: string[];
        count: number;
        average_ms: number;
        last_at: string;
    }[]>;
    /** On the app's server: a token that lets one signed-in user's browser use the database for an hour. */
    userToken(userId: string): Promise<{
        token: string;
        expires_at: string;
    }>;
    /** @internal */
    request<Result>(method: string, path: string, body?: unknown): Promise<Result>;
    /** @internal */
    listen(message: Record<string, unknown>, receive: (message: ServerMessage) => void, onError?: OnError): () => void;
    private base;
    private token;
    private socketUrl;
}
export declare class Query<Data = Record<string, unknown>> {
    protected readonly database: Database;
    protected readonly name: string;
    protected readonly shape: QueryShape;
    constructor(database: Database, name: string, shape?: QueryShape);
    where(field: string, operator: Operator, value: unknown): Query<Data>;
    orderBy(field: string, direction?: "asc" | "desc"): Query<Data>;
    limit(count: number): Query<Data>;
    list(): Promise<Document<Data>[]>;
    /** Calls `listener` with the current result, then again after each change. Returns a function that stops it. */
    subscribe(listener: (documents: Document<Data>[]) => void, onError?: OnError): () => void;
    /** How many documents match. */
    count(): Promise<number>;
    /** The sum of a number field over the documents that match. */
    sum(field: string): Promise<number>;
    avg(field: string): Promise<number | null>;
    min(field: string): Promise<number | null>;
    max(field: string): Promise<number | null>;
    /** Counts or sums for each value of a field: `answers.groupBy("choice").count()` gives `[{ group: "A", value: 12 }, …]`. */
    groupBy(field: string): Grouped;
    /** Calls `listener` with the count, then again each time it changes. Returns a function that stops it. */
    subscribeCount(listener: (count: number) => void, onError?: OnError): () => void;
    /** @internal */
    aggregate(aggregate: AggregateShape): Promise<Group[]>;
    /** @internal */
    subscribeAggregate(aggregate: AggregateShape, listener: (groups: Group[]) => void, onError?: OnError): () => void;
    /** A stable text form of the query, for use as a cache key. */
    key(): string;
    private total;
    private body;
}
export declare class Grouped {
    private readonly run;
    private readonly live;
    constructor(run: (aggregate: AggregateShape) => Promise<Group[]>, live: (aggregate: AggregateShape, listener: (groups: Group[]) => void, onError?: OnError) => () => void);
    count(): Promise<Group[]>;
    sum(field: string): Promise<Group[]>;
    avg(field: string): Promise<Group[]>;
    min(field: string): Promise<Group[]>;
    max(field: string): Promise<Group[]>;
    /** Calls `listener` with the count for each group, then again each time one changes. Returns a function that stops it. */
    subscribeCount(listener: (groups: Group[]) => void, onError?: OnError): () => void;
}
export declare class Collection<Data = Record<string, unknown>> extends Query<Data> {
    constructor(database: Database, name: string);
    /**
     * Adds a document. With an `id` that the collection already has, it fails with a `conflict` error and changes nothing.
     * On the app's server, `owner` is the Whop user who owns the document. In a browser the owner is always the signed-in user.
     */
    insert(data: Data, options?: {
        id?: string;
        owner?: string;
    }): Promise<Document<Data>>;
    /** The document, or null when there is none with this id. */
    get(id: string): Promise<Document<Data> | null>;
    /** Changes the named fields and keeps the rest. A field set to null is removed. */
    update(id: string, changes: Changes<Data>): Promise<Document<Data>>;
    /** Replaces the whole document's data. */
    set(id: string, data: Data): Promise<Document<Data>>;
    delete(id: string): Promise<void>;
}
/** The reads and writes of one run of a transaction's function. Reads happen at once. Writes wait for the end. */
export declare class Transaction {
    private readonly database;
    /** @internal */
    readonly reads: {
        collection: string;
        id: string;
        version: number | null;
    }[];
    /** @internal */
    readonly writes: Write[];
    constructor(database: Database);
    collection<Data = Record<string, unknown>>(name: string): {
        get: (id: string) => Promise<Document<Data> | null>;
        insert: (data: Data, options?: {
            id?: string;
            owner?: string;
        }) => void;
        update: (id: string, changes: Changes<Data>) => void;
        set: (id: string, data: Data) => void;
        delete: (id: string) => void;
    };
}
export declare class Presence<State = unknown> {
    private readonly database;
    readonly room: string;
    constructor(database: Database, room: string);
    /** Who is in the room now. */
    get(): Promise<Room<State>>;
    count(): Promise<number>;
    /**
     * Calls `listener` with who is in the room, then again when someone joins or leaves. With a `state`, this connection
     * is in the room too, until the returned function is called or the page closes.
     */
    subscribe(listener: (room: Room<State>) => void, state?: State, onError?: OnError): () => void;
}
type ServerMessage = {
    type: "snapshot";
    id: string;
    data: Document<unknown>[];
} | {
    type: "change";
    id: string;
    change: "upsert" | "remove";
    document: Document<unknown>;
} | {
    type: "aggregate";
    id: string;
    data: Group[];
} | {
    type: "presence";
    id: string;
    count: number;
    members: Member[];
} | {
    type: "error";
    id?: string;
    error: ErrorBody;
};
export {};
