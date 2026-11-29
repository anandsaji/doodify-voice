// MongoDB storage for Doodify Voice (MongoDB is required; nothing is written to local disk).
//   rooms         one document per active temporary room (_id = voice channel ID)
//   guild_events  permanent history of every server the bot was added to or removed from
//   locks         single-copy lease: only one running copy per bot token may hold it
const os = require('os');
const crypto = require('crypto');
const { MongoClient } = require('mongodb');
const config = require('./config');

const LOCK_ID = 'doodify-voice-bot';
const LEASE_MS = 60_000;          // a lease is valid for 60s
const RENEW_MS = 20_000;          // renewed every 20s
const WAIT_FOR_OLD_COPY_MS = 90_000;
const INSTANCE = `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

let client = null;
let db = null;
let renewTimer = null;
let pendingSave = null;

function explain(err) {
  const msg = String(err?.message || err);
  if (/bad auth|authentication failed|auth failed/i.test(msg)) return 'MongoDB rejected the username or password in MONGODB_URI.';
  if (/querySrv|ENOTFOUND|getaddrinfo/i.test(msg)) return 'MongoDB host in MONGODB_URI was not found (check the cluster address).';
  if (/Server selection timed out|ETIMEDOUT|ECONNREFUSED|ReplicaSetNoPrimary|whitelist|not allowed/i.test(msg)) {
    return 'Could not reach MongoDB. Most likely this machine\'s public IP is not in the Atlas Network Access list.';
  }
  return `MongoDB error: ${msg.split('\n')[0]}`;
}

async function connect() {
  client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 15_000, appName: 'doodify-voice' });
  try {
    await client.connect();
    db = client.db(config.mongoDb);
    await db.command({ ping: 1 });
    await db.collection('rooms').createIndex({ guildId: 1 });
    await db.collection('guild_events').createIndex({ guildId: 1, at: -1 });
  } catch (err) {
    throw new Error(explain(err));
  }
  console.log(`Database connected: ${config.mongoDb}`);
}

// ---------- single-copy lock ----------
async function tryTakeLock() {
  const now = new Date();
  try {
    const res = await db.collection('locks').findOneAndUpdate(
      { _id: LOCK_ID, $or: [{ expiresAt: { $lt: now } }, { holder: INSTANCE }] },
      { $set: { holder: INSTANCE, host: os.hostname(), expiresAt: new Date(now.getTime() + LEASE_MS), renewedAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    return res?.holder === INSTANCE;
  } catch (err) {
    if (err?.code === 11000) return false; // someone else holds a valid lease
    throw err;
  }
}

async function acquireLock(onLost) {
  const deadline = Date.now() + WAIT_FOR_OLD_COPY_MS;
  let announced = false;
  while (!(await tryTakeLock())) {
    if (Date.now() > deadline) {
      throw new Error('Another copy of this bot is still running (lock held for over 90s). Stop it first, then start this one.');
    }
    if (!announced) { console.log('Waiting for another running copy to stop (up to 90s)...'); announced = true; }
    await new Promise(r => setTimeout(r, 5_000));
  }
  console.log('Lock acquired: this is the only running copy.');
  renewTimer = setInterval(async () => {
    try {
      if (!(await tryTakeLock())) { clearInterval(renewTimer); onLost('lock was taken by another copy'); }
    } catch (err) {
      console.error(`Lock renewal failed: ${explain(err)}`);
    }
  }, RENEW_MS);
}

async function releaseLock() {
  clearInterval(renewTimer);
  if (!db) return;
  await db.collection('locks').deleteOne({ _id: LOCK_ID, holder: INSTANCE }).catch(() => {});
}

// ---------- data ----------
async function loadRooms() {
  const rooms = {};
  for (const doc of await db.collection('rooms').find().toArray()) {
    const { _id, updatedAt, ...room } = doc;
    rooms[_id] = room;
  }
  return rooms;
}

// Writes the whole in-memory room map: upserts every room and removes rooms that no longer exist.
function saveRooms(rooms) {
  const ids = Object.keys(rooms);
  const ops = ids.map(id => ({
    replaceOne: { filter: { _id: id }, replacement: { ...rooms[id], updatedAt: new Date() }, upsert: true },
  }));
  ops.push({ deleteMany: { filter: { _id: { $nin: ids } } } });
  pendingSave = db.collection('rooms').bulkWrite(ops, { ordered: false }).finally(() => { pendingSave = null; });
  return pendingSave;
}

async function logGuildEvent(event) {
  await db.collection('guild_events').insertOne({ ...event, at: new Date() });
}

async function close() {
  if (pendingSave) await pendingSave.catch(() => {});
  await releaseLock();
  if (client) await client.close().catch(() => {});
}

module.exports = { connect, acquireLock, releaseLock, loadRooms, saveRooms, logGuildEvent, close, explain };
