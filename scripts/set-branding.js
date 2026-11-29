// One-time helper: uploads assets/logo.png and assets/banner.png as the bot's avatar,
// profile banner and application icon. Run with:  npm run branding
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) { console.error('Missing DISCORD_TOKEN in .env'); process.exit(1); }

const asset = name => {
  const file = path.join(__dirname, '..', 'assets', name);
  return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
};

(async () => {
  const rest = new REST().setToken(TOKEN);
  const logo = asset('logo.png');
  const banner = asset('banner.png');

  const user = await rest.patch(Routes.user(), { body: { avatar: logo, banner } });
  console.log(`Bot profile updated: avatar ${user.avatar ? 'set' : 'missing'}, banner ${user.banner ? 'set' : 'missing'}`);

  const app = await rest.patch(Routes.currentApplication(), { body: { icon: logo } });
  console.log(`Application icon ${app.icon ? 'set' : 'missing'}`);
})().catch(err => {
  console.error('Branding upload failed:', err.message);
  process.exit(1);
});
