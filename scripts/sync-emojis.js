// Uploads assets/emojis/dv_*.png as the app's own emojis (usable in every server the bot is in)
// and writes src/emojis.json with their <:name:id> codes. Safe to re-run: existing ones are reused.
// Usage:  npm run emojis
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { REST, Routes } = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) { console.error('Missing DISCORD_TOKEN in .env'); process.exit(1); }
const DIR = path.join(__dirname, '..', 'assets', 'emojis');
const OUT = path.join(__dirname, '..', 'src', 'emojis.json');

(async () => {
  const rest = new REST().setToken(TOKEN);
  const app = await rest.get(Routes.currentApplication());
  const existing = (await rest.get(Routes.applicationEmojis(app.id))).items || [];
  const byName = Object.fromEntries(existing.map(e => [e.name, e]));
  const codes = {};
  for (const file of fs.readdirSync(DIR).filter(f => f.endsWith('.png')).sort()) {
    const name = path.basename(file, '.png');
    let emoji = byName[name];
    if (!emoji) {
      const image = `data:image/png;base64,${fs.readFileSync(path.join(DIR, file)).toString('base64')}`;
      emoji = await rest.post(Routes.applicationEmojis(app.id), { body: { name, image } });
      console.log(`uploaded ${name}`);
    }
    codes[name.replace(/^dv_/, '')] = `<:${emoji.name}:${emoji.id}>`;
  }
  fs.writeFileSync(OUT, JSON.stringify(codes, null, 2) + '\n');
  console.log(`Wrote src/emojis.json with ${Object.keys(codes).length} emojis`);
})().catch(err => { console.error('Emoji sync failed:', err.message); process.exit(1); });
