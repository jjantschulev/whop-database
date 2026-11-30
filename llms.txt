# whop-database

A realtime database for apps and websites on whop.site.

Your app proves who it is with its Whop identity. You do not create an account, copy an API key, or run a migration. The first write creates the database and the collection.

## Install

```sh
npm install github:jjantschulev/whop-database
```

`bun add github:jjantschulev/whop-database` and `pnpm add github:jjantschulev/whop-database` work the same way.

## Use it on your server

Server code is code that runs in a TanStack Start `createServerFn` handler or a server route. It has full access to your app's database.

```ts
import { database } from "whop-database/server";

type Game = { title: string; state: "lobby" | "live" | "done"; round: number };

const db = database();
const games = db.collection<Game>("games");

const game = await games.insert({ title: "Friday trivia", state: "lobby", round: 1 });
await games.update(game.id, { state: "live" });

const open = await games.where("state", "==", "lobby").orderBy("round", "desc").limit(20).list();
const one = await games.get(game.id); // null when there is no such document
await games.delete(game.id);
```

A document is `{ id, owner, data, created_at, updated_at }`. Your fields are in `data`.

`database()` takes no options on Whop hosting. Hosting adds your app's Whop identity to each request. There is nothing to configure and no secret to set.

## Let browsers read and write

A new collection is for your server only. Choose who else can use it, once, from server code:

```ts
await db.configure("games", { access: "public-read", indexes: ["state"] });
await db.configure("answers", { access: "owner" });
```

| `access` | A visitor who is not signed in | A signed-in user |
|---|---|---|
| `server` (default) | Nothing | Nothing |
| `public-read` | Reads everything | Reads everything |
| `signed-in` | Nothing | Reads everything. Creates documents, and changes and deletes their own. |
| `owner` | Nothing | Reads, creates, changes and deletes only their own documents |

The database sets a document's `owner` to the signed-in user who created it. A browser cannot set or change it.

### Give a signed-in user a token

The browser needs a token that says which Whop user it is. Your server makes one for the user it has already signed in with Whop:

```ts
import { createServerFn } from "@tanstack/react-start";
import { database } from "whop-database/server";
import { currentUser } from "./lib/session"; // your Whop sign-in helper

export const databaseToken = createServerFn({ method: "GET" }).handler(async () => {
  const user = await currentUser();
  if (!user) return null;
  return (await database().userToken(user.sub)).token;
});
```

Never take the user ID from the request. Read it from the session, as above. The token is valid for one hour.

### Query from the browser, live

```tsx
import { database } from "whop-database/client";
import { useQuery } from "whop-database/react";
import { databaseToken } from "./database-token";

const db = database({ appId: "app_xxxxxxxxxxxxxx", token: () => databaseToken() });

function Lobby() {
  const { documents, loading, error } = useQuery(db.collection<Game>("games").where("state", "==", "lobby"));
  if (loading) return null;
  if (error) return <p>{error.message}</p>;
  return documents.map((game) => <p key={game.id}>{game.data.title}</p>);
}
```

`useQuery` returns the current result and updates after each change. `appId` is your app's Whop ID, the `APP_ID` variable on your server. Without a token, only `public-read` collections work.

Outside React, use `query.subscribe((documents) => { ... })`. It returns a function that stops the subscription.

## Queries

- `where(field, operator, value)`: the operators are `==`, `!=`, `<`, `<=`, `>`, `>=` and `in`. Use dots for nested fields: `"player.score"`.
- `orderBy(field, "asc" | "desc")`: one field. The default order is `created_at`, oldest first.
- `limit(count)`: 1 to 1,000. The default is 100.
- `id`, `owner`, `created_at` and `updated_at` work in `where` and `orderBy` like your own fields.

## Indexes

Queries work without an index. Add one when a collection grows and you filter or sort on a field often:

```ts
await db.configure("answers", { indexes: ["gameId", "player.score"] });
```

`indexes` is the full list for the collection. `await db.insights()` lists the query shapes your app has run, with `suggested_indexes` for each.

## Errors

Every failed call throws a `DatabaseError` with `status`, `type` and `message`. When `type` is `limit_reached`, `details` has the `limit`, the `plan` and the `upgrade_url`.

## Limits

Limits count for your Whop account each month, across all your apps' databases.

| | Free | Pro | Enterprise |
|---|---|---|---|
| Writes | 5,000 | 750,000 | 1.5 million included, then billed |
| Reads | 50,000 | 2 million | 4 million included, then billed |
| Storage | 50 MB | 2 GB | 5 GB included, then billed |
| Active database time | 10 hours | 150 hours | 500 hours included, then billed |
| Realtime connections for each database | 3 | 100 | 1,000 |

- A write is one document written, plus one for each index on its collection.
- A read is one query, one `get`, or 20 messages sent by a browser over a realtime connection.
- A document's data is at most 256 KB. A database has at most 200 collections, and a collection at most 10 indexes.
- Each app has one database. Production, preview builds and local development all use it.

See your usage and upgrade at https://database.whop.site.

## Local development

`database()` works with no options only on Whop hosting. On your own machine, give it your app's API key:

```ts
import { database, identityToken } from "whop-database/server";

const db = database({ token: identityToken(process.env.WHOP_API_KEY!) });
```

`WHOP_API_KEY` is your app's API key. The key needs the `identity_token:create` permission. Local development uses the same database as your live app.
