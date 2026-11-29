// Configuration. Reads a .env next to the code (zip root) if present; variables already set
// by the host (Babysitter Environment tab, docker env_file) always win because dotenv never
// overrides existing values. Missing required variables stop the bot with a one-line error
// that names the variable, never its value.
const path = require('path');

const ROOT = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });

const REQUIRED = ['DISCORD_TOKEN', 'MONGODB_URI'];
for (const name of REQUIRED) {
  if (!process.env[name] || !process.env[name].trim()) {
    console.error(`Config error: required environment variable ${name} is missing or empty.`);
    process.exit(1);
  }
}

const num = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`Config error: ${name} must be a non-negative number.`);
    process.exit(1);
  }
  return n;
};

module.exports = {
  ROOT,
  DATA_DIR: process.env.DATA_DIR || path.join(ROOT, 'data'), // nothing is written here today; reserved
  token: process.env.DISCORD_TOKEN.trim(),
  mongoUri: process.env.MONGODB_URI.trim(),
  mongoDb: (process.env.MONGODB_DB || 'doodify_voice').trim(),
  homeGuildId: (process.env.GUILD_ID || '').trim() || null,
  logChannelId: (process.env.LOG_CHANNEL_ID || '').trim() || null,
  creatorName: (process.env.CREATOR_CHANNEL_NAME || 'JOIN TO CREATE').trim().toUpperCase(),
  emptyWarnSeconds: num('EMPTY_WARN_SECONDS', 900), // how long a room may sit empty before the owners are pinged
  emptyDeleteSeconds: num('EMPTY_DELETE_SECONDS', 300), // grace period after that ping, then the room is deleted
  roomNamePrefix: (process.env.ROOM_NAME_PREFIX || 'Doodify Voice Chat').trim(),
};
