import { database } from "./dist/server.js";

const db = database({ url: process.env.WHOP_DATABASE_URL });
const notes = db.collection("notes");
const note = await notes.insert({ text: "from a dev server" });
const { app_id, account_id } = await db.request("GET", "");
console.log(JSON.stringify({ app_id, account_id, text: (await notes.get(note.id)).data.text }));
