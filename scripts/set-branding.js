// One-time helper: uploads assets/logo.png, assets/banner.png and assets/cover.png as the bot's
// avatar, profile banner, application icon and application cover image. Run with:  npm run branding
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { REST, Routes } = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) { console.error('Missing DISCORD_TOKEN in .env'); process.exit(1); }

const asset = name => {
  const file = path.join(__dirname, '..', 'assets', name);
  return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
};

(async () => {
  const rest = new REST().setToken(TOKEN);
  const logo = asset('avatar.png'); // full-bleed version that looks right in Discord's circle crop
  const banner = asset('banner.png');

  const app = await rest.patch(Routes.currentApplication(), { body: { icon: logo, cover_image: asset('cover.png') } });
  console.log(`Application icon ${app.icon ? 'set' : 'missing'}, cover image ${app.cover_image ? 'set' : 'missing'}`);

  // Discord limits how often a bot can change its avatar, so a failure here is reported, not fatal.
  try {
    const user = await rest.patch(Routes.user(), { body: { avatar: logo, banner } });
    console.log(`Bot profile updated: avatar ${user.avatar ? 'set' : 'missing'}, banner ${user.banner ? 'set' : 'missing'}`);
  } catch (err) {
    console.warn(`Bot avatar/banner not changed this time: ${err.message}`);
  }
})().catch(err => {
  console.error('Branding upload failed:', err.message);
  process.exit(1);
});
