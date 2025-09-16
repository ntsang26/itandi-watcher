// db.js
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const { MONGODB_URI, DB_NAME } = process.env;
let client, db;

export async function getDb() {
  if (!client) {
    client = new MongoClient(MONGODB_URI, { maxPoolSize: 10 });
    await client.connect();
    db = client.db(DB_NAME);
    await db
      .collection("targets")
      .createIndexes([
        { key: { chat_id: 1, active: 1 } },
        { key: { created_at: -1 } },
      ]);
  }
  return db;
}

export async function addTarget(chat_id, company, query) {
  const db = await getDb();
  const { insertedId } = await db.collection("targets").insertOne({
    chat_id: String(chat_id),
    company,
    query,
    last_seen_hash: null,
    active: true,
    created_at: new Date(),
  });
  return insertedId.toString();
}

export async function listTargets(chat_id) {
  const db = await getDb();
  return db
    .collection("targets")
    .find({ chat_id: String(chat_id), active: true })
    .sort({ created_at: -1 })
    .toArray();
}

export async function deactivateTarget(chat_id, idStr) {
  const db = await getDb();
  const _id = new ObjectId(idStr);
  await db
    .collection("targets")
    .updateOne({ _id, chat_id: String(chat_id) }, { $set: { active: false } });
}

export async function allActiveTargets() {
  const db = await getDb();
  return db.collection("targets").find({ active: true }).toArray();
}

export async function updateLastSeen(idStr, hash) {
  const db = await getDb();
  const _id = new ObjectId(idStr);
  await db
    .collection("targets")
    .updateOne({ _id }, { $set: { last_seen_hash: hash } });
}
