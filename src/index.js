// Doodify Voice: join-to-create temporary voice rooms by Doodify Studio. Public: works in any server.
// Join any voice channel named "JOIN TO CREATE" and you get your own room in the same
// category (so it inherits that category's privacy). Rooms delete themselves once empty.
// Server admins can create that channel with /setup.
const config = require('./config'); // loads .env and checks required variables first
const store = require('./store');
const ui = require('./ui');
const {
  Client, GatewayIntentBits, Events, ChannelType, OverwriteType, MessageFlags, ActivityType, AuditLogEvent,
  PermissionFlagsBits: P, SlashCommandBuilder, REST, Routes,
  EmbedBuilder,
} = require('discord.js');

const TOKEN = config.token;
const HOME_GUILD_ID = config.homeGuildId; // Doodify Studio; old guild-only commands there are cleared
const LOG_CHANNEL_ID = config.logChannelId; // private channel for "added to / removed from server" logs
const CREATOR_NAME = config.creatorName;
const EMPTY_WARN_SECONDS = config.emptyWarnSeconds;
const EMPTY_DELETE_SECONDS = config.emptyDeleteSeconds;
const BRAND = 0x673de6;

// ---------- state (survives restarts; stored in MongoDB via store.js) ----------
// rooms[channelId] = { guildId, ownerId, coOwners: [], waitingId, alerts, silent, isPrivate }
let rooms = {};
let saveTimer = null;
const save = () => { // batch quick successive changes into one write
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.saveRooms(rooms).catch(err => console.error('save failed:', err.message)), 300);
};
const roomForWaiting = id => Object.keys(rooms).find(k => rooms[k].waitingId === id);
const isOwner = (room, id) => room.ownerId === id || room.coOwners.includes(id);
const isCreator = ch => ch?.type === ChannelType.GuildVoice && ch.name.trim().toUpperCase() === CREATOR_NAME;

const deleteTimers = new Map();
const renameLog = new Map(); // Discord allows 2 renames per channel per 10 minutes

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

// ---------- room lifecycle ----------
// New channels created inside a category without explicit overwrites are synced to that
// category by Discord, so rooms in ✦ STAFF stay staff-only without the bot copying anything.
// Lowest number not used by another live room in this server: Doodify Voice Chat 1, 2, 3...
const reservedNumbers = new Map(); // guildId -> numbers being created right now (two joins at once)
function nextRoomNumber(guildId) {
  const used = new Set(reservedNumbers.get(guildId) || []);
  for (const r of Object.values(rooms)) if (r.guildId === guildId && r.number) used.add(r.number);
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

async function createRoom(member, creator) {
  const guild = member.guild;
  const number = nextRoomNumber(guild.id);
  const reserved = reservedNumbers.get(guild.id) || new Set();
  reservedNumbers.set(guild.id, reserved.add(number));
  const channel = await guild.channels.create({
    name: `${config.roomNamePrefix} ${number}`.slice(0, 100),
    type: ChannelType.GuildVoice,
    parent: creator.parentId ?? undefined,
    bitrate: Math.min(96000, guild.maximumBitrate),
  }).finally(() => reserved.delete(number));
  rooms[channel.id] = { // recorded right away so the number stays taken
    guildId: guild.id, number, ownerId: member.id, coOwners: [], waitingId: null, alerts: true, silent: false, isPrivate: false,
    keepUntil: null, permanent: false, warnMessageId: null,
  };
  save();
  await ensureBotAccess(channel);
  await grantOwner(channel, member.id);

  try {
    await member.voice.setChannel(channel);
  } catch {
    return deleteRoom(guild, channel.id, true); // they left before we could move them
  }
  await channel.send(ui.welcome(channel.id, member.id, guild.name)).catch(err => console.error('welcome failed:', err.message));
}

function clearTimer(id) { clearTimeout(deleteTimers.get(id)); deleteTimers.delete(id); }

// ---------- empty-room warning & keep options ----------
const KEEP_CHOICES = [
  { id: '1', label: '1 hour', ms: 1 * 3600_000 },
  { id: '3', label: '3 hours', ms: 3 * 3600_000 },
  { id: '12', label: '12 hours', ms: 12 * 3600_000 },
  { id: '24', label: '24 hours', ms: 24 * 3600_000 },
];
async function removeWarning(channel, room) {
  if (!room?.warnMessageId) return;
  const msg = await channel.messages.fetch(room.warnMessageId).catch(() => null);
  await msg?.delete().catch(() => {});
  room.warnMessageId = null;
  save();
}

// Step 2 of the empty-room flow: ping the owner and co-owners in the room chat, delete a few minutes later.
async function warnEmpty(channel) {
  const room = rooms[channel.id];
  if (!room || channel.members.size > 0) return;
  if (!room.warnMessageId) {
    const unix = Math.floor((Date.now() + EMPTY_DELETE_SECONDS * 1000) / 1000);
    const owners = [room.ownerId, ...room.coOwners];
    const msg = await channel.send(ui.emptyWarning(channel.id, owners, channel.name, unix, Math.round(EMPTY_WARN_SECONDS / 60), channel.guild.name))
      .catch(err => { console.error('empty warning failed:', err.message); return null; });
    if (msg) { room.warnMessageId = msg.id; save(); }
    if (channel.members.size > 0) return removeWarning(channel, room); // someone joined while it was sending
  }
  clearTimer(channel.id);
  deleteTimers.set(channel.id, setTimeout(() => deleteRoom(channel.guild, channel.id), EMPTY_DELETE_SECONDS * 1000));
}

// Called whenever a room might have become empty (someone left, bot restarted, a keep time ran out).
// Step 1: wait EMPTY_WARN_SECONDS (15 min) of nobody inside, then warnEmpty.
function scheduleIfEmpty(channel) {
  const room = channel && rooms[channel.id];
  if (!room) return;
  if (channel.members.size > 0) { clearTimer(channel.id); removeWarning(channel, room); return; }
  if (room.permanent) { clearTimer(channel.id); return; }
  if (deleteTimers.has(channel.id)) return;
  const kept = room.keepUntil ? room.keepUntil - Date.now() : 0;
  if (kept > 0) { // kept for a while: check again when the keep time runs out
    deleteTimers.set(channel.id, setTimeout(() => {
      deleteTimers.delete(channel.id);
      room.keepUntil = null; save();
      scheduleIfEmpty(channel.guild.channels.cache.get(channel.id));
    }, Math.min(kept, 2 ** 31 - 1)));
    return;
  }
  // Already warned before a restart: go straight to the short countdown.
  const wait = room.warnMessageId ? 0 : EMPTY_WARN_SECONDS * 1000;
  deleteTimers.set(channel.id, setTimeout(() => {
    deleteTimers.delete(channel.id);
    const ch = channel.guild.channels.cache.get(channel.id);
    if (ch && rooms[ch.id]) warnEmpty(ch);
  }, wait));
}

async function applyKeep(channel, room, choice) {
  clearTimer(channel.id);
  if (choice === 'perm') { room.permanent = true; room.keepUntil = null; }
  else if (choice === 'off') { room.permanent = false; room.keepUntil = null; }
  else { const c = KEEP_CHOICES.find(k => k.id === choice); room.permanent = false; room.keepUntil = Date.now() + c.ms; }
  room.warnMessageId = null;
  save();
  scheduleIfEmpty(channel);
}

async function deleteRoom(guild, id, force = false) {
  clearTimer(id);
  const room = rooms[id];
  if (!room) return;
  const channel = guild.channels.cache.get(id);
  if (!force && channel && channel.members.size > 0) return;
  if (room.waitingId) await guild.channels.cache.get(room.waitingId)?.delete().catch(() => {});
  await channel?.delete().catch(() => {});
  delete rooms[id];
  save();
}

// ---------- permission helpers ----------
const memberOpts = { type: OverwriteType.Member };
const roleOpts = { type: OverwriteType.Role };

// value the category gives a role for one permission: true / false / null (inherit)
function categoryValue(channel, roleId, flag) {
  const o = channel.parent?.permissionOverwrites.cache.get(roleId);
  if (!o) return null;
  if (o.allow.has(flag)) return true;
  if (o.deny.has(flag)) return false;
  return null;
}

// The bot keeps its own member overwrite on every room. Member overwrites beat role denies, so
// locking a room (which denies Connect to @everyone and every role, including the bot's roles)
// can never lock the bot out of the channel it has to manage.
async function ensureBotAccess(channel) {
  await channel.permissionOverwrites.edit(client.user.id,
    { ViewChannel: true, Connect: true, ManageChannels: true, MoveMembers: true }, memberOpts);
}

// Lock (or restore) one permission for @everyone and every role overwrite on the room.
async function setForAllRoles(channel, flagName, flag, lock) {
  await ensureBotAccess(channel);
  const roleIds = new Set([channel.guild.id]);
  for (const o of channel.permissionOverwrites.cache.values()) if (o.type === OverwriteType.Role) roleIds.add(o.id);
  for (const id of roleIds) {
    await channel.permissionOverwrites.edit(id, { [flagName]: lock ? false : categoryValue(channel, id, flag) }, roleOpts);
  }
}

async function grantOwner(channel, userId) {
  await channel.permissionOverwrites.edit(userId, { ViewChannel: true, Connect: true, Speak: true, Stream: true, MoveMembers: true }, memberOpts);
}

// Let members into a room (works while it is locked), pull them in from the waiting room,
// and DM them a link. Returns a short summary for the owner.
async function inviteMembers(channel, room, inviter, userIds) {
  await ensureBotAccess(channel);
  const invited = [];
  const skipped = [];
  for (const id of userIds) {
    const member = await channel.guild.members.fetch(id).catch(() => null);
    if (!member || member.user.bot || isOwner(room, id)) { skipped.push(id); continue; }
    await channel.permissionOverwrites.edit(id, { ViewChannel: true, Connect: true }, memberOpts);
    if (room.waitingId && member.voice.channelId === room.waitingId) await member.voice.setChannel(channel).catch(() => {});
    const url = `https://discord.com/channels/${channel.guild.id}/${channel.id}`;
    await member.send(ui.inviteDm(inviter.id, channel.name, channel.guild.name, url)).catch(() => {}); // DMs may be closed
    invited.push(id);
  }
  if (!invited.length) return 'Nobody new to invite (owners and bots are skipped).';
  return `Invited ${invited.map(id => `<@${id}>`).join(', ')}. They can join now, even if the room is locked.`;
}

// Shared by slash commands and the welcome message buttons; each returns a short confirmation.
// Locking is re-applied even if the room is already locked, so it also repairs a half-locked room.
async function lockRoom(channel, room) {
  const already = room.isPrivate;
  await setForAllRoles(channel, 'Connect', P.Connect, true);
  for (const id of [room.ownerId, ...room.coOwners]) await grantOwner(channel, id);
  room.isPrivate = true; save();
  return already
    ? `${ui.E.shield} Already locked. Use **Invite people** to let someone in.`
    : `${ui.E.shield} **Locked.** Only you, co-owners and people you invite can join. Anyone already inside stays.`;
}

async function unlockRoom(channel, room) {
  const already = !room.isPrivate;
  await setForAllRoles(channel, 'Connect', P.Connect, false);
  room.isPrivate = false; save();
  return already
    ? `${ui.E.users} Already unlocked. Anyone in the server can join.`
    : `${ui.E.users} **Unlocked.** Anyone in the server can join again.`;
}

async function toggleWaitingRoom(channel, room) {
  if (room.waitingId) {
    await channel.guild.channels.cache.get(room.waitingId)?.delete().catch(() => {});
    room.waitingId = null; save();
    return `${ui.E.bell_ring} **Waiting room off.** Your room stays locked; use **Unlock** to open it.`;
  }
  const waiting = await channel.guild.channels.create({
    name: `waiting · ${channel.name}`.slice(0, 100),
    type: ChannelType.GuildVoice,
    parent: channel.parentId ?? undefined,
  });
  await lockRoom(channel, room); // a waiting room only makes sense if the room is locked
  room.waitingId = waiting.id; save();
  return `${ui.E.bell_ring} **Waiting room on.** Your room is locked. When someone joins **${waiting.name}**, you get a message here to let them in.`;
}

// ---------- events ----------
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const left = oldState.channel;
  const joined = newState.channel;
  if (left?.id === joined?.id) return;

  if (left && rooms[left.id]) scheduleIfEmpty(left);
  if (!joined) return;
  if (rooms[joined.id]) { clearTimer(joined.id); removeWarning(joined, rooms[joined.id]); }

  try {
    if (isCreator(joined)) return await createRoom(newState.member, joined);
    const roomId = roomForWaiting(joined.id);
    if (roomId) await announceWaiting(newState.member, roomId);
  } catch (err) {
    console.error('voice update failed:', err);
  }
});

async function announceWaiting(member, roomId) {
  const room = rooms[roomId];
  if (!room?.alerts) return;
  const channel = member.guild.channels.cache.get(roomId);
  if (!channel) return;
  await channel.send(ui.waiting(roomId, room.ownerId, member.id, member.guild.name)).catch(() => {});
}

// ---------- slash commands ----------
const user = (b, d) => b.addUserOption(o => o.setName('user').setDescription(d).setRequired(true));
const commands = [
  user(new SlashCommandBuilder().setName('ban').setDescription('Block someone from joining your room'), 'Who to block'),
  user(new SlashCommandBuilder().setName('invite').setDescription('Let someone join your room, even when it is locked'), 'Who to invite'),
  new SlashCommandBuilder().setName('limit').setDescription('Set how many people can join your room')
    .addIntegerOption(o => o.setName('amount').setDescription('0 removes the limit').setMinValue(0).setMaxValue(99).setRequired(true)),
  new SlashCommandBuilder().setName('waitingroom').setDescription('Create or remove a waiting room for your room'),
  new SlashCommandBuilder().setName('rename').setDescription('Rename your room')
    .addStringOption(o => o.setName('name').setDescription('New name').setMaxLength(100).setRequired(true)),
  new SlashCommandBuilder().setName('lock').setDescription('Lock your room: only you, co-owners and invited people can join'),
  new SlashCommandBuilder().setName('unlock').setDescription('Unlock your room: anyone in the server can join'),
  user(new SlashCommandBuilder().setName('mute').setDescription('Disconnect and mute someone (run again to unmute)'), 'Who to mute'),
  new SlashCommandBuilder().setName('silentmode').setDescription('Turn everyone\'s mic off except owners, or back on'),
  new SlashCommandBuilder().setName('keep').setDescription('Keep your room when it is empty instead of deleting it')
    .addStringOption(o => o.setName('duration').setDescription('How long to keep it').setRequired(true).addChoices(
      { name: '1 hour', value: '1' }, { name: '3 hours', value: '3' }, { name: '12 hours', value: '12' },
      { name: '24 hours', value: '24' }, { name: 'Permanently', value: 'perm' }, { name: 'Off (normal auto-delete)', value: 'off' },
    )),
  new SlashCommandBuilder().setName('alerts').setDescription('Turn waiting-room alerts on or off'),
  new SlashCommandBuilder().setName('claim').setDescription('Take over the room if the owner has left'),
  new SlashCommandBuilder().setName('owner').setDescription('Room ownership')
    .addSubcommand(s => user(s.setName('promote').setDescription('Make someone a co-owner of your room'), 'Who to promote')),
  new SlashCommandBuilder().setName('setup').setDescription('Create a JOIN TO CREATE voice channel in this server')
    .setDefaultMemberPermissions(P.ManageChannels)
    .setDMPermission(false)
    .addChannelOption(o => o.setName('category').setDescription('Category to put it in (a new "Voice Rooms" category if empty)')
      .addChannelTypes(ChannelType.GuildCategory)),
].map(c => c.toJSON());

const reply = (i, text) => i.reply({ content: text, flags: MessageFlags.Ephemeral });

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isButton()) return await handleButton(interaction);
    if (interaction.isUserSelectMenu() && interaction.customId.startsWith('invite:')) {
      const roomId = interaction.customId.split(':')[1];
      const room = rooms[roomId];
      const channel = interaction.guild?.channels.cache.get(roomId);
      if (!room || !channel) return reply(interaction, 'This room no longer exists.');
      if (!isOwner(room, interaction.user.id)) return reply(interaction, 'Only the room owner or a co-owner can do that.');
      const summary = await inviteMembers(channel, room, interaction.user, interaction.values);
      return interaction.update(ui.notice(`${ui.E.link} ${summary}`, interaction.guild.name));
    }
    if (!interaction.isChatInputCommand()) return;
    if (!interaction.inGuild()) return reply(interaction, 'Use Doodify Voice inside a server.');

    if (interaction.commandName === 'setup') {
      if (!interaction.memberPermissions.has(P.ManageChannels)) return reply(interaction, 'You need the Manage Channels permission to run /setup.');
      let category = interaction.options.getChannel('category');
      if (!category) category = await interaction.guild.channels.create({ name: 'Voice Rooms', type: ChannelType.GuildCategory });
      const creator = await interaction.guild.channels.create({ name: CREATOR_NAME, type: ChannelType.GuildVoice, parent: category.id });
      return reply(interaction, `Done. Join ${creator} to get your own voice room. Rooms appear in **${category.name}** and delete themselves when empty.`);
    }

    // Works from inside the room's voice channel or from the room's own text chat.
    const channel = rooms[interaction.channelId] ? interaction.channel : interaction.member.voice?.channel;
    const room = channel && rooms[channel.id];
    if (!room) return reply(interaction, 'Join your room (or use its chat) first, then run the command.');

    if (interaction.commandName === 'claim') {
      if (room.ownerId === interaction.user.id) return reply(interaction, 'You already own this room.');
      if (channel.members.has(room.ownerId)) return reply(interaction, 'The owner is still here, so the room cannot be claimed.');
      await channel.permissionOverwrites.delete(room.ownerId).catch(() => {});
      room.ownerId = interaction.user.id;
      room.coOwners = room.coOwners.filter(id => id !== interaction.user.id);
      await grantOwner(channel, room.ownerId);
      save();
      return reply(interaction, 'You are now the owner of this room.');
    }

    if (!isOwner(room, interaction.user.id)) return reply(interaction, 'Only the room owner or a co-owner can do that.');
    const target = interaction.options.getUser('user');
    if (target && (target.id === interaction.user.id || isOwner(room, target.id)) && interaction.commandName !== 'owner') {
      return reply(interaction, 'You cannot use that on yourself or another owner.');
    }

    switch (interaction.commandName) {
      case 'ban': {
        await channel.permissionOverwrites.edit(target.id, { Connect: false }, memberOpts);
        const m = channel.members.get(target.id);
        if (m) await m.voice.disconnect().catch(() => {});
        return reply(interaction, `${target} can no longer join this room.`);
      }
      case 'limit': {
        const amount = interaction.options.getInteger('amount');
        await channel.setUserLimit(amount);
        return reply(interaction, amount ? `Room limited to ${amount} people.` : 'Room limit removed.');
      }
      case 'rename': {
        const now = Date.now();
        const recent = (renameLog.get(channel.id) || []).filter(t => now - t < 10 * 60 * 1000);
        if (recent.length >= 2) return reply(interaction, 'Discord allows 2 renames every 10 minutes. Try again a little later.');
        await channel.setName(interaction.options.getString('name'));
        renameLog.set(channel.id, [...recent, now]);
        return reply(interaction, 'Room renamed.');
      }
      case 'invite': return reply(interaction, await inviteMembers(channel, room, interaction.user, [target.id]));
      case 'lock': return reply(interaction, await lockRoom(channel, room));
      case 'unlock': return reply(interaction, await unlockRoom(channel, room));
      case 'waitingroom': return reply(interaction, await toggleWaitingRoom(channel, room));
      case 'mute': {
        const current = channel.permissionOverwrites.cache.get(target.id);
        if (current?.deny.has(P.Speak)) {
          await channel.permissionOverwrites.edit(target.id, { Speak: null }, memberOpts);
          return reply(interaction, `${target} is unmuted.`);
        }
        await channel.permissionOverwrites.edit(target.id, { Speak: false }, memberOpts);
        const m = channel.members.get(target.id);
        if (m) await m.voice.disconnect().catch(() => {});
        return reply(interaction, `${target} was disconnected and stays muted if they come back. Run /mute again to undo.`);
      }
      case 'silentmode': {
        room.silent = !room.silent;
        await setForAllRoles(channel, 'Speak', P.Speak, room.silent);
        for (const id of [room.ownerId, ...room.coOwners]) await grantOwner(channel, id);
        save();
        return reply(interaction, room.silent ? 'Silent mode on: only owners can talk. Others may need to rejoin for it to apply.' : 'Silent mode off: everyone can talk again.');
      }
      case 'keep': {
        const choice = interaction.options.getString('duration');
        await applyKeep(channel, room, choice);
        if (choice === 'perm') return reply(interaction, 'This room is kept permanently. Run `/keep Off` to go back to normal auto-delete.');
        if (choice === 'off') return reply(interaction, 'Keep removed. The room will be deleted again when it is empty.');
        const label = KEEP_CHOICES.find(c => c.id === choice).label;
        return reply(interaction, `This room is kept for ${label} (until <t:${Math.floor(room.keepUntil / 1000)}:t>), even when empty.`);
      }
      case 'alerts': {
        room.alerts = !room.alerts; save();
        return reply(interaction, room.alerts ? 'Waiting-room alerts on.' : 'Waiting-room alerts off.');
      }
      case 'owner': {
        if (room.ownerId !== interaction.user.id) return reply(interaction, 'Only the main owner can promote co-owners.');
        if (target.bot) return reply(interaction, 'Bots cannot be co-owners.');
        if (!room.coOwners.includes(target.id)) room.coOwners.push(target.id);
        await grantOwner(channel, target.id);
        save();
        return reply(interaction, `${target} is now a co-owner of this room.`);
      }
    }
  } catch (err) {
    console.error('command failed:', err);
    if (!interaction.replied && !interaction.deferred) await reply(interaction, 'Something went wrong. Please try again.').catch(() => {});
  }
});

async function handleButton(interaction) {
  const [action, roomId, userId] = interaction.customId.split(':');
  const room = rooms[roomId];
  if (!room) return reply(interaction, 'This room no longer exists.');
  if (!isOwner(room, interaction.user.id)) return reply(interaction, 'Only the room owner or a co-owner can do that.');
  const channel = interaction.guild.channels.cache.get(roomId);

  if (!channel) return reply(interaction, 'This room no longer exists.');
  const guildName = interaction.guild.name;
  const E = ui.E;

  if (action === 'room') { // welcome message quick actions: lock / unlock / waiting
    const op = userId;
    if (op === 'lock') return reply(interaction, await lockRoom(channel, room));
    if (op === 'unlock') return reply(interaction, await unlockRoom(channel, room));
    if (op === 'waiting') return reply(interaction, await toggleWaitingRoom(channel, room));
    if (op === 'invite') return interaction.reply(ui.invitePicker(roomId));
    if (op === 'keep') return interaction.reply(ui.keepPicker(roomId));
    if (op === 'close') return interaction.reply(ui.confirmClose(roomId));
    if (op === 'closeconfirm') {
      await interaction.update(ui.notice(`${E.loading} **Closing the room...**`, guildName));
      console.log(`Room ${roomId} closed by its owner`);
      return deleteRoom(interaction.guild, roomId, true);
    }
    return;
  }

  if (action === 'keep') { // third part is the keep choice: 1 / 3 / 12 / 24 / perm / off / delete
    const choice = userId;
    const fromWarning = interaction.message.id === room.warnMessageId;
    const fromPicker = interaction.message.flags.has(MessageFlags.Ephemeral);
    if (choice === 'delete') {
      await interaction.update(ui.notice(`${E.loading} **Deleting this room** at ${interaction.user}'s request...`, guildName));
      return deleteRoom(interaction.guild, roomId, true);
    }
    await applyKeep(channel, room, choice);
    const idle = Math.round(EMPTY_WARN_SECONDS / 60);
    const text = choice === 'perm'
      ? `${E.star_spin} **Kept permanently** by ${interaction.user}. It stays even when empty. Use **Keep room → Off** to allow auto-delete again.`
      : choice === 'off'
        ? `${E.info} **Auto-delete is back on.** If the room is empty for ${idle} minutes, owners get pinged, then it is deleted.`
        : `${E.verified} **Kept for ${KEEP_CHOICES.find(c => c.id === choice).label}** by ${interaction.user}, until <t:${Math.floor(room.keepUntil / 1000)}:t>.`;
    // On the empty-room warning or the private picker, replace that message; otherwise confirm privately.
    if (fromWarning || fromPicker) return interaction.update(ui.notice(fromPicker ? text.replace(/ by <@\d+>/, '') : text, guildName));
    return reply(interaction, text.replace(/ by <@\d+>/, ''));
  }

  const member = await interaction.guild.members.fetch(userId).catch(() => null);
  if (!member) return reply(interaction, 'That person is no longer around.');

  if (action === 'admit') {
    await channel.permissionOverwrites.edit(userId, { Connect: true }, memberOpts);
    if (member.voice.channelId === room.waitingId) await member.voice.setChannel(channel).catch(() => {});
    await interaction.update(ui.notice(`${E.check} ${member} was let in by ${interaction.user}.`, guildName));
  } else if (action === 'reject') {
    if (member.voice.channelId === room.waitingId) await member.voice.disconnect().catch(() => {});
    await interaction.update(ui.notice(`${E.cross} ${member} was turned away.`, guildName));
  }
}

// ---------- server join / leave log ----------
const ts = d => `<t:${Math.floor(d.getTime() / 1000)}:F> (<t:${Math.floor(d.getTime() / 1000)}:R>)`;

async function postLog(embed) {
  if (!LOG_CHANNEL_ID) return;
  const channel = await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
  if (channel?.isTextBased()) await channel.send({ embeds: [embed] }).catch(err => console.error('log failed:', err.message));
}

async function whoAddedBot(guild) {
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
    const entry = logs.entries.find(e => e.target?.id === client.user.id);
    return entry?.executor ? `${entry.executor.tag} (\`${entry.executor.id}\`)` : 'Unknown';
  } catch {
    return 'Unknown (no View Audit Log permission)';
  }
}

client.on(Events.GuildCreate, async guild => {
  const owner = await guild.fetchOwner().catch(() => null);
  const addedBy = await whoAddedBot(guild);
  await store.logGuildEvent({
    type: 'added', guildId: guild.id, guildName: guild.name, ownerId: guild.ownerId, ownerTag: owner?.user.tag ?? null,
    memberCount: guild.memberCount ?? null, addedBy, guildCreatedAt: guild.createdAt, serverCountAfter: client.guilds.cache.size,
  }).catch(err => console.error('guild event save failed:', err.message));
  const embed = new EmbedBuilder()
    .setColor(0x3ba55d)
    .setTitle('Added to a server')
    .setThumbnail(guild.iconURL({ size: 128 }))
    .addFields(
      { name: 'Server', value: `${guild.name}\n\`${guild.id}\``, inline: true },
      { name: 'Owner', value: owner ? `${owner.user.tag}\n\`${owner.id}\`` : `\`${guild.ownerId}\``, inline: true },
      { name: 'Members', value: String(guild.memberCount ?? 'Unknown'), inline: true },
      { name: 'Added by', value: addedBy, inline: true },
      { name: 'Server created', value: ts(guild.createdAt), inline: true },
      { name: 'Added at', value: ts(new Date()), inline: true },
    )
    .setFooter({ text: `Now in ${client.guilds.cache.size} servers` });
  await postLog(embed);
  console.log(`Joined server: ${guild.name} (${guild.id})`);
});

client.on(Events.GuildDelete, async guild => {
  if (!guild.available) return; // outage, not a real removal
  await store.logGuildEvent({
    type: 'removed', guildId: guild.id, guildName: guild.name ?? null, memberCount: guild.memberCount ?? null,
    serverCountAfter: client.guilds.cache.size,
  }).catch(err => console.error('guild event save failed:', err.message));
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle('Removed from a server')
    .addFields(
      { name: 'Server', value: `${guild.name ?? 'Unknown'}\n\`${guild.id}\``, inline: true },
      { name: 'Members', value: String(guild.memberCount ?? 'Unknown'), inline: true },
      { name: 'Removed at', value: ts(new Date()), inline: true },
    )
    .setFooter({ text: `Now in ${client.guilds.cache.size} servers` });
  for (const [id, room] of Object.entries(rooms)) if (room.guildId === guild.id) delete rooms[id];
  save();
  await postLog(embed);
  console.log(`Left server: ${guild.name} (${guild.id})`);
});

// ---------- status ----------
// Bots cannot show Rich Presence images, so a rotating custom status is used instead.
function startStatusRotation() {
  const lines = [
    () => 'Join a JOIN TO CREATE channel 🔊',
    () => {
      const n = Object.keys(rooms).length;
      return n === 1 ? '1 voice room active 🎧' : `${n} voice rooms active 🎧`;
    },
    () => 'Your room, your rules · /lock /invite',
  ];
  let i = 0;
  const tick = () => {
    client.user.setPresence({ status: 'online', activities: [{ type: ActivityType.Custom, name: 'custom', state: lines[i % lines.length]() }] });
    i++;
  };
  tick();
  statusTimer = setInterval(tick, 30 * 1000);
}
let statusTimer = null;

// ---------- startup ----------
client.once(Events.ClientReady, async () => {
  console.log(`Logged in to Discord as ${client.user.tag} (${client.guilds.cache.size} servers)`);
  startStatusRotation();
  try {
    const rest = new REST().setToken(TOKEN);
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    // Older versions registered commands only in the home server; clear those so they don't show twice.
    if (HOME_GUILD_ID) await rest.put(Routes.applicationGuildCommands(client.user.id, HOME_GUILD_ID), { body: [] }).catch(() => {});
    console.log(`Slash commands registered: ${commands.length} global commands`);
  } catch (err) {
    console.error(`Slash command registration failed: ${err.message}`);
  }

  // Pick up rooms saved before a restart: drop ones that no longer exist, re-arm timers for the rest.
  for (const [id, room] of Object.entries(rooms)) {
    const guild = client.guilds.cache.get(room.guildId);
    const channel = guild && await guild.channels.fetch(id).catch(() => null);
    if (!channel) { delete rooms[id]; continue; }
    await ensureBotAccess(channel).catch(() => console.error(
      `Room ${channel.name} (${id}) is locked against the bot; a server admin should delete it or reset its permissions.`));
    scheduleIfEmpty(channel);
  }
  save();
  console.log(`Ready. Tracking ${Object.keys(rooms).length} active rooms.`);
});

client.on(Events.Error, err => console.error(`Discord client error: ${err.message}`));

// ---------- shutdown ----------
let shuttingDown = false;
async function shutdown(reason, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Shutting down (${reason})...`);
  const hardStop = setTimeout(() => { console.error('Shutdown took too long; exiting.'); process.exit(code || 1); }, 18_000);
  hardStop.unref();
  clearInterval(statusTimer);
  for (const id of deleteTimers.keys()) clearTimer(id);
  try {
    clearTimeout(saveTimer);
    await store.saveRooms(rooms).catch(() => {}); // flush pending room changes
    await client.destroy();
  } catch { /* already disconnected */ }
  await store.close(); // waits for writes, releases the lock, closes MongoDB
  console.log('Shutdown complete.');
  process.exit(code);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

function explainLoginError(err) {
  const msg = String(err?.message || err);
  if (err?.code === 'TokenInvalid' || /token/i.test(msg)) {
    return 'Discord rejected DISCORD_TOKEN. Reset the token in the Developer Portal (Bot tab) and update it.';
  }
  if (err?.code === 4014 || /disallowed intents/i.test(msg)) {
    return 'Discord refused a privileged intent. This bot needs none; if you added one, enable it in Developer Portal > Bot > Privileged Gateway Intents.';
  }
  return `Discord login failed: ${msg}`;
}

(async () => {
  try {
    await store.connect();
    await store.acquireLock(reason => shutdown(`lost the single-copy lock: ${reason}`, 1));
    rooms = await store.loadRooms();
    console.log(`Loaded ${Object.keys(rooms).length} saved rooms`);
  } catch (err) {
    console.error(`Startup failed: ${err.message}`);
    await store.close().catch(() => {});
    process.exit(1);
  }
  try {
    await client.login(TOKEN);
  } catch (err) {
    console.error(explainLoginError(err));
    await store.close().catch(() => {});
    process.exit(1);
  }
})();
