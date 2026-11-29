# Doodify Voice

Free join-to-create voice rooms for Discord, by Doodify Studio. Join a voice channel named
**JOIN TO CREATE** and the bot makes you your own room in the same category and moves you in.
Rooms are named **Doodify Voice Chat 1, 2, 3...** (lowest free number in the server).
If a room stays empty for **15 minutes**, the bot pings its owner and co-owners in the room chat; the room
is deleted **5 minutes** later unless they keep it for **1 / 3 / 12 / 24 hours** or **forever** (or delete it now).

**Add it:** <https://discord.com/oauth2/authorize?client_id=1576409940950778017&permissions=288378512&scope=bot%20applications.commands>
(permission integer `288378512` = View Channels, Manage Channels, Manage Roles, Move Members, Connect,
Speak, Video, Send Messages, Embed Links, View Audit Log). Then run **`/setup`** (needs Manage Channels).

The compact welcome message in each room has buttons for the owner, so no commands are needed: **Lock**, **Unlock**,
**Invite**, **Waiting**, **Keep** (1h / 3h / 12h / 24h / Forever / Off, shown privately) and **Close** (asks "are you sure?" privately).
Lock and Unlock do the same as `/lock` and `/unlock`. Messages use animated app emojis (`npm run emojis` uploads them).

## Commands (run inside your room or in its chat)

| Command | What it does |
|---|---|
| `/lock` / `/unlock` | Lock the room (only you, co-owners and invited people can join) or open it again |
| `/waitingroom` | Create or remove a waiting room. Owners get **Let in / Turn away** buttons |
| `/ban user` | Block someone from joining (and disconnect them) |
| `/invite user` | Let someone join even while the room is locked; they get a DM with a link |
| `/limit amount` | Set a user limit (0 = no limit) |
| `/rename name` | Rename the room (Discord allows 2 renames per 10 minutes) |
| `/mute user` | Disconnect someone and keep them muted if they return. Run again to unmute |
| `/silentmode` | Only owners can talk, or back to normal |
| `/alerts` | Turn waiting-room alerts on or off |
| `/keep duration` | Keep the room when empty: 1h, 3h, 12h, 24h, permanently, or Off |
| `/claim` | Take over the room if the owner left |
| `/owner promote user` | Make someone a co-owner |
| `/setup [category]` | Admins: create a JOIN TO CREATE channel |

## Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `DISCORD_TOKEN` | yes | Bot token (Developer Portal > Bot > Reset Token) |
| `MONGODB_URI` | yes | `mongodb+srv://doodify_voice_bot:<password>@cluster0.zw0iqyt.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0` |
| `MONGODB_DB` | no | Database name, default `doodify_voice` |
| `DATA_DIR` | no | Writable folder, `/data` on the host. Nothing is written there today |
| `GUILD_ID` | no | Home server; clears old server-only command copies there |
| `LOG_CHANNEL_ID` | no | Private channel for "added to / removed from a server" logs |
| `CREATOR_CHANNEL_NAME` | no | Default `JOIN TO CREATE` |
| `ROOM_NAME_PREFIX` | no | Room names, default `Doodify Voice Chat` (then 1, 2, 3...) |
| `EMPTY_WARN_SECONDS` | no | How long a room may be empty before owners are pinged, default `900` (15 min) |
| `EMPTY_DELETE_SECONDS` | no | Grace period after that ping, default `300` (5 min) |

A `.env` next to `package.json` is read if present; values set by the host (Babysitter Environment tab,
Docker `env_file`) always win. A missing required variable stops the bot with a one-line error naming it.

## Database

MongoDB Atlas, Project 0, **Cluster0**, database **`doodify_voice`**, user **`doodify_voice_bot`**
(readWrite + dbAdmin on `doodify_voice` only, scoped to Cluster0). Network Access must allow the host
(`15.235.205.5/32`). Collections:

- `rooms`: active temporary rooms (owner, co-owners, settings, keep time)
- `guild_events`: history of every server the bot was added to or removed from
- `locks`: single-copy lease; a second copy waits up to 90s for the first, then exits

## Discord intents

Only **Guilds** and **Guild Voice States**, neither privileged. Leave Presence, Server Members and
Message Content **off** in Developer Portal > Bot.

## Babysitter

1. Build: `npm run zip -- --with-env` (private, `.env` inside) or `npm run zip` (set variables in the Environment tab).
2. First time: **New bot** > upload the zip. Updates: open the bot > **Deployments** > upload the new zip.
3. Start command: `node src/index.js`.
4. Healthy logs, in order:
   ```
   Database connected: doodify_voice
   Lock acquired: this is the only running copy.
   Loaded N saved rooms
   Logged in to Discord as Doodify Voice#2193 (N servers)
   Slash commands registered: 14 global commands
   Ready. Tracking N active rooms.
   ```
5. Stop the bot anywhere else first; a second copy only waits for the lock and then exits.

## Docker (fallback, any Linux server)

```
unzip doodify-voice-prod-with-env-<date>.zip -d doodify-voice && cd doodify-voice
docker compose up -d --build
docker compose logs -f
```

Without a with-env zip, create `.env` from `.env.example` first. Data volume: `./data:/data`.

## Development

`npm ci` then `npm start`. `npm run branding` re-uploads `assets/` as avatar, banner, app icon and cover.

## Server log

Every add/remove is posted to `LOG_CHANNEL_ID` (server, owner, member count, who added it, time,
server count) and stored in `guild_events`.
