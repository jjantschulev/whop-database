import assert from "node:assert/strict";
import { createServer } from "node:http";
import { database as server, increment } from "./dist/server.js";
import { database as client } from "./dist/client.js";

const url = process.env.WHOP_DATABASE_URL;
const appId = process.env.APP_ID;
const db = server({ url, appId, token: process.env.APP_TOKEN });
const games = db.collection("sdk_games");
const until = async (check, what) => {
  for (let attempt = 0; attempt < 100 && !(await check()); attempt++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(await check(), what);
};

await db.configure("sdk_games", { access: "public-read", indexes: ["state"] });
const friday = await games.insert({ title: "Friday", state: "lobby", plays: 0 }, { id: `g${Date.now()}` });
assert.equal((await games.get(friday.id)).data.title, "Friday");
assert.equal(await games.get("missing"), null);
await assert.rejects(games.insert({ title: "again" }, { id: friday.id }), (error) => error.type === "conflict");

const browser = client({ url, appId });
const seen = [];
const counts = [];
const stop = browser.collection("sdk_games").where("state", "==", "lobby").orderBy("title").subscribe((documents) => seen.push(documents.map((document) => document.data.title)));
const stopCount = browser.collection("sdk_games").where("state", "==", "lobby").subscribeCount((count) => counts.push(count));
await until(() => seen.length === 1 && counts.length === 1, "the first snapshot and count");
await games.insert({ title: "Alpha", state: "lobby", plays: 2 });
await until(() => seen.at(-1)[0] === "Alpha" && counts.at(-1) === 2, `the live insert: ${JSON.stringify([seen, counts])}`);
await games.update(friday.id, { state: "live" });
await until(() => !seen.at(-1).includes("Friday") && counts.at(-1) === 1, "the live update");
stop();
stopCount();
await assert.rejects(browser.collection("sdk_games").insert({ title: "x" }), (error) => error.type === "forbidden" && error.status === 403);

assert.equal(await games.count(), 2);
assert.equal(await games.sum("plays"), 2);
assert.deepEqual(await games.groupBy("state").count(), [{ group: "live", value: 1 }, { group: "lobby", value: 1 }]);

let runs = 0;
const winner = await db.transaction(async (transaction) => {
  runs += 1;
  const game = await transaction.collection("sdk_games").get(friday.id);
  if (runs === 1) await games.update(friday.id, { title: "Friday night" });
  transaction.collection("sdk_games").update(friday.id, { plays: increment(1) });
  transaction.collection("sdk_winners").insert({ game: game.id }, { id: `w-${game.id}` });
  return game.data.title;
});
assert.deepEqual([runs, winner, (await games.get(friday.id)).data.plays], [2, "Friday night", 1]);
assert.equal((await db.collection("sdk_winners").count()), 1);

const rooms = [];
const leave = browser.presence("lobby").subscribe((room) => rooms.push(room), { name: "Ada" });
await until(() => rooms.at(-1)?.count === 1, "presence in the room");
assert.equal(await db.presence("lobby").count(), 1);
assert.deepEqual(rooms.at(-1).members[0].state, { name: "Ada" });
leave();
await until(async () => (await db.presence("lobby").count()) === 0, "presence after leaving");

const handled = [];
const handle = db.handler({
  "sdk-job": async (data, call) => void handled.push([data, call.id, call.attempt]),
});
const app = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", async () => {
    const answer = await handle(new Request("http://app.test/api/database", { method: "POST", headers: { authorization: request.headers.authorization }, body }));
    response.statusCode = answer.status;
    response.end(await answer.text());
  });
}).listen(Number(process.env.APP_CALLBACK_PORT));

assert.equal((await games.insert({ title: "For a player", state: "private" }, { owner: "user_sdk" })).owner, "user_sdk");
await db.job("sdk-job", { n: 1 }, { id: "sdk-1" });
await db.job("sdk-job", { n: 2 }, { id: "sdk-later", in: "1s" });
await until(() => handled.length === 2, `both jobs: ${JSON.stringify(handled)}`);
assert.deepEqual(handled, [[{ n: 1 }, "sdk-1", 1], [{ n: 2 }, "sdk-later", 1]]);
assert.equal((await db.jobs.list({ status: "succeeded" })).length, 2);
const forged = await handle(new Request("http://app.test/api/database", { method: "POST", headers: { authorization: "Bearer a.b.c" }, body: "{}" }));
assert.equal(forged.status, 401);
app.close();

console.log("sdk ok");
process.exit(0);
