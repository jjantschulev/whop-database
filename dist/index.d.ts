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
export declare class DatabaseError extends Error {
    readonly status: number;
    readonly type: string;
    /** Set when `type` is "limit_reached": the limit, the plan, and where to upgrade. */
    readonly details: {
        limit?: string;
        plan?: string;
        upgrade_url?: string;
    };
    constructor(status: number, type: string, message: string, 
    /** Set when `type` is "limit_reached": the limit, the plan, and where to upgrade. */
    details?: {
        limit?: string;
        plan?: string;
        upgrade_url?: string;
    });
}
type QueryShape = {
    where: [string, Operator, unknown][];
    order: [string, "asc" | "desc"] | null;
    limit: number | undefined;
};
type Listener<Data> = (documents: Document<Data>[]) => void;
export declare class Database {
    private readonly options;
    private realtime;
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
    dropCollection(name: string): Promise<void>;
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
    subscribe<Data>(collection: string, query: QueryShape, listener: Listener<Data>, onError?: (error: DatabaseError) => void): () => void;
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
    subscribe(listener: Listener<Data>, onError?: (error: DatabaseError) => void): () => void;
    /** A stable text form of the query, for use as a cache key. */
    key(): string;
    private body;
}
export declare class Collection<Data = Record<string, unknown>> extends Query<Data> {
    constructor(database: Database, name: string);
    insert(data: Data, options?: {
        id?: string;
    }): Promise<Document<Data>>;
    /** The document, or null when there is none with this id. */
    get(id: string): Promise<Document<Data> | null>;
    /** Changes the named fields and keeps the rest. A field set to null is removed. */
    update(id: string, changes: {
        [Key in keyof Data]?: Data[Key] | null;
    }): Promise<Document<Data>>;
    /** Replaces the whole document's data. */
    set(id: string, data: Data): Promise<Document<Data>>;
    delete(id: string): Promise<void>;
}
export {};
