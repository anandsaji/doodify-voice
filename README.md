# Doodify Voice

Join-to-create voice rooms for Doodify Studio. Join a voice channel named **JOIN TO CREATE**
and the bot makes you a personal room in the same category, moves you in, and deletes the room
30 seconds after the last person leaves. Rooms in ✦ STAFF stay staff-only because each room copies
its category's permissions.

## Add it to your server

Doodify Voice is public and free: **[Add Doodify Voice](https://discord.com/oauth2/authorize?client_id=1576409940950778017)**.
Then run **`/setup`** (needs Manage Channels). It creates a *Voice Rooms* category with a
**JOIN TO CREATE** channel, or pass `category:` to use one of yours. Any voice channel named
JOIN TO CREATE works, so you can also make it by hand.

## Commands (all free, run them while inside your room)

| Command | What it does |
|---|---|
| `/private` / `/public` | Lock the room to people you allow, or open it again |
| `/waitingroom` | Create or remove a waiting room. Owners get **Let in / Turn away** buttons |
| `/ban user` | Block someone from joining (and disconnect them) |
| `/limit amount` | Set a user limit (0 = no limit) |
| `/rename name` | Rename the room (Discord allows 2 renames per 10 minutes) |
| `/mute user` | Disconnect someone and keep them muted if they return. Run again to unmute |
| `/silentmode` | Only owners can talk, or back to normal |
| `/alerts` | Turn waiting-room alerts on or off |
| `/claim` | Take over the room if the owner left |
| `/owner promote user` | Make someone a co-owner |
| `/setup [category]` | Admins: create a JOIN TO CREATE channel (anywhere in the server) |

## Server log

Every time the bot is added to or removed from a server it posts the server name and ID, owner,
member count, who added it, the time, and the new total server count to the channel set in
`LOG_CHANNEL_ID` (Doodify Studio's private #bot-logs).

## Setup

1. **Get the token.** The app already exists (Application ID `1576409940950778017`, Doodify Studio team).
   In the [Developer Portal](https://discord.com/developers/applications/1576409940950778017/bot)
   open **Bot** → *Reset Token* and copy it. No privileged intents are needed.
2. **Invite it:**

   ```
   https://discord.com/oauth2/authorize?client_id=1576409940950778017
   ```

   The app's install settings ask for View Channels, Manage Channels, Manage Roles, Move Members,
   Connect, Speak, Video, Send Messages, Embed Links and View Audit Log (to log who added the bot).
3. In Doodify Studio, give the bot the **DOODIFY BOTS** role, and let it see ✦ STAFF
   (Edit Category → Permissions → add the bot → allow View Channel, Connect, Manage Channels,
   Manage Permissions, Move Members). Without that it cannot see the staff JOIN TO CREATE channel.
   In Server Settings → Roles, keep the bot's role above MEMBER and CLIENT.
4. **Run it** (needs Node.js 18.17 or newer from <https://nodejs.org>):

   ```
   cd doodify-voice-bot
   copy .env.example .env      (then paste the token into .env)
   npm install
   npm start
   ```

To (re)apply the logo and banner in `assets/` as the bot's avatar, profile banner and app icon,
run `npm run branding` once.

The bot must stay running for rooms to work. Use a always-on machine or a host
(for example a VPS or a Node hosting panel) and run `npm start` there.
