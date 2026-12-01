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

A document is `{ id, version, owner, data, created_at, updated_at }`. Your fields are in `data`.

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

## Counts and sums

```ts
const answered = await answers.where("questionId", "==", id).count();
const total = await players.sum("earned"); // also avg, min and max
const byChoice = await answers.where("questionId", "==", id).groupBy("choice").count();
// [{ group: "A", value: 12 }, { group: "B", value: 41 }]
```

They follow the collection's `access` rule, like a query. In React they are live:

```tsx
import { useCount, useGroupCount } from "whop-database/react";

const { value: answered } = useCount(answers.where("questionId", "==", id));
const { value: byChoice } = useGroupCount(answers.where("questionId", "==", id), "choice");
```

## Transactions

Use a transaction on your server when two writes must happen together, or when a write depends on what you just read.

```ts
import { database, increment } from "whop-database/server";

await db.transaction(async (tx) => {
  const round = await tx.collection("rounds").get(roundId);
  if (!round || round.data.winner) return;

  tx.collection("rounds").update(roundId, { winner: userId });
  tx.collection("players").update(userId, { earned: increment(20) });
});
```

- The writes apply together, or not at all.
- If a document that the function read with `tx.collection(...).get()` changes before the end, nothing is written and the function runs again. Keep everything except database calls out of it.
- `increment(n)` also works in a plain `update`.
- For "only once" rules, give the document an id that can exist once. An `insert` with an id that exists fails with the error type `conflict`: `answers.insert(data, { id: questionId + "_" + userId })`.

## Jobs

A job is work that your server asks for and the database calls back: now, or later. It is called again if your code fails.

```ts
await db.job("pay-player", { userId, amount }, { id: `pay-${gameId}-${userId}` });
await db.job("end-question", { questionId }, { in: "20s" });
```

Add one route file, `src/routes/api/database.ts`. The path must be `/api/database`.

```ts
import { createFileRoute } from "@tanstack/react-router";
import { database } from "whop-database/server";

const db = database();

export const Route = createFileRoute("/api/database")({
  server: {
    handlers: {
      POST: db.handler({
        "pay-player": async ({ userId, amount }, call) => {
          // send the money, with call.id as the idempotency key
        },
        "end-question": async ({ questionId }) => {
          // score the answers and show the result
        },
      }),
    },
  },
});
```

- **When:** with no option a job runs at once. `in` takes `"20s"`, `"5m"`, `"2h"` or `"1d"`, and `at` takes a `Date`.
- **`id`:** an id runs once. A second call with the same id before the job has run changes its data and time. A second call after it has run does nothing.
- **Failure:** a handler that throws is called again after 5 seconds, 30 seconds, 2 minutes and 10 minutes. After 5 failed attempts the job has the status `failed`.
- **Repeats:** a handler can be called more than once for the same job. Make it safe to repeat. `call.id` is the same each time, and `call.attempt` counts up.
- **Time limit:** a handler has 25 seconds.
- **Trust:** `db.handler` checks that each call is signed by the database for your app. There is no secret to set.
- **Inspect:** `await db.jobs.list({ status: "failed" })` lists jobs, and `db.jobs.cancel(id)` stops one that has not run yet.

## Presence

Presence says who is on a page right now.

```tsx
import { usePresence } from "whop-database/react";

const { count, members } = usePresence(db.presence("lobby"), { name: user.name });
```

- With a state object, the user is in the room while the component is mounted, and leaves when the tab closes. Without one, the component only watches.
- A signed-in user counts once, however many tabs they have open.
- A state is at most 1 KB. On your server, `await db.presence("lobby").count()` gives the number.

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

- A write is one document written, plus one for each index on its collection. A job and each call to your handler is one write too.
- A read is one query, one `get`, one count or sum, or 20 messages sent by a browser over a realtime connection.
- Enterprise bills usage above its included amounts: $4.50 for a million writes, $1.80 for a million reads, $0.60 for a GB of storage, and $0.018 for an active hour. The card that pays the plan is charged when $25 has built up, and at the end of each month.
- A document's data is at most 256 KB. A database has at most 200 collections, and a collection at most 10 indexes.
- Each app has one database. Production, preview builds and local development all use it.

See your usage and upgrade at https://database.whop.site/dashboard.

## Local development

`database()` works with no options only on Whop hosting. On your own machine, give it your app's API key:

```ts
import { database, identityToken } from "whop-database/server";

const db = database({ token: identityToken(process.env.WHOP_API_KEY!) });
```

`WHOP_API_KEY` is your app's API key. The key needs the `identity_token:create` permission. Local development uses the same database as your live app.
