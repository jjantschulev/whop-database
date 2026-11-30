import assert from "node:assert/strict";
import { database as server } from "./dist/server.js";
import { database as client } from "./dist/client.js";

const url = process.env.WHOP_DATABASE_URL;
const db = server({ url, token: process.env.APP_TOKEN });
const games = db.collection("sdk_games");

await db.configure("sdk_games", { access: "public-read", indexes: ["state"] });
const friday = await games.insert({ title: "Friday", state: "lobby" }, { id: `g${Date.now()}` });
assert.equal((await games.get(friday.id)).data.title, "Friday");
assert.equal(await games.get("missing"), null);

const browser = client({ url, appId: process.env.APP_ID });
const seen = [];
const stop = browser.collection("sdk_games").where("state", "==", "lobby").orderBy("title").subscribe((documents) => seen.push(documents.map((document) => document.data.title)));
const until = async (check) => { for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 100)); assert.ok(check(), JSON.stringify(seen)); };

await until(() => seen.length === 1);
await games.insert({ title: "Alpha", state: "lobby" });
await until(() => seen.at(-1)[0] === "Alpha");
await games.update(friday.id, { state: "live" });
await until(() => !seen.at(-1).includes("Friday"));
stop();

await assert.rejects(browser.collection("sdk_games").insert({ title: "x" }), (error) => error.type === "forbidden" && error.status === 403);
console.log("sdk ok", JSON.stringify(seen));
process.exit(0);
