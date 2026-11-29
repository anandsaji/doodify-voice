// Doodify Voice: join-to-create temporary voice rooms by Doodify Studio. Public: works in any server.
// Join any voice channel named "JOIN TO CREATE" and you get your own room in the same
// category (so it inherits that category's privacy). Rooms delete themselves once empty.
// Server admins can create that channel with /setup.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client, GatewayIntentBits, Events, ChannelType, OverwriteType, MessageFlags, ActivityType, AuditLogEvent,
  PermissionFlagsBits: P, SlashCommandBuilder, REST, Routes,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
const HOME_GUILD_ID = process.env.GUILD_ID; // Doodify Studio; old guild-only commands there are cleared
const LOG_CHANNEL_ID = process.env.LOG_CHANNEL_ID; // private channel for "added to / removed from server" logs
const CREATOR_NAME = (process.env.CREATOR_CHANNEL_NAME || 'JOIN TO CREATE').trim().toUpperCase();
const EMPTY_DELETE_SECONDS = Number(process.env.EMPTY_DELETE_SECONDS || 30);
const BRAND = 0x673de6;
const STATE_FILE = path.join(__dirname, '..', 'data', 'rooms.json');

if (!TOKEN) { console.error('Missing DISCORD_TOKEN in .env'); process.exit(1); }

// ---------- state (survives restarts) ----------
// rooms[channelId] = { guildId, ownerId, coOwners: [], waitingId, alerts, silent, isPrivate }
let rooms = {};
const load = () => { try { rooms = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { rooms = {}; } };
const save = () => { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(rooms, null, 2)); };
const roomForWaiting = id => Object.keys(rooms).find(k => rooms[k].waitingId === id);
const isOwner = (room, id) => room.ownerId === id || room.coOwners.includes(id);
const isCreator = ch => ch?.type === ChannelType.GuildVoice && ch.name.trim().toUpperCase() === CREATOR_NAME;

const deleteTimers = new Map();
const renameLog = new Map(); // Discord allows 2 renames per channel per 10 minutes

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

// ---------- room lifecycle ----------
// New channels created inside a category without explicit overwrites are synced to that
// category by Discord, so rooms in ✦ STAFF stay staff-only without the bot copying anything.
async function createRoom(member, creator) {
  const guild = member.guild;
  const channel = await guild.channels.create({
    name: `${member.displayName}'s Room`.slice(0, 100),
    type: ChannelType.GuildVoice,
    parent: creator.parentId ?? undefined,
    bitrate: Math.min(96000, guild.maximumBitrate),
  });
  await grantOwner(channel, member.id);

  rooms[channel.id] = { guildId: guild.id, ownerId: member.id, coOwners: [], waitingId: null, alerts: true, silent: false, isPrivate: false };
  save();

  try {
    await member.voice.setChannel(channel);
  } catch {
    return deleteRoom(guild, channel.id, true); // they left before we could move them
  }
  await channel.send({ content: `${member}`, embeds: [welcomeEmbed()] }).catch(() => {});
}

function welcomeEmbed() {
  const logo = client.user.displayAvatarURL({ extension: 'png', size: 256 });
  return new EmbedBuilder()
    .setColor(BRAND)
    .setAuthor({ name: 'Doodify Voice', iconURL: logo })
    .setThumbnail(logo)
    .setTitle('Your room is ready')
    .setDescription(
      'This voice channel belongs to you. It is removed automatically after everyone leaves.\n' +
      'Run these commands while you are inside the room. Every command is free.')
    .addFields(
      { name: 'Access', value: '`/private` `/public` `/waitingroom` `/ban` `/limit`' },
      { name: 'Moderation', value: '`/mute` `/silentmode` `/alerts`' },
      { name: 'Ownership', value: '`/rename` `/claim` `/owner promote`' },
    )
    .setFooter({ text: 'Doodify Studio · Create. Automate. Build.', iconURL: logo });
}

function clearTimer(id) { clearTimeout(deleteTimers.get(id)); deleteTimers.delete(id); }

function scheduleIfEmpty(channel) {
  if (!channel || !rooms[channel.id]) return;
  if (channel.members.size > 0) return clearTimer(channel.id);
  if (deleteTimers.has(channel.id)) return;
  deleteTimers.set(channel.id, setTimeout(() => deleteRoom(channel.guild, channel.id), EMPTY_DELETE_SECONDS * 1000));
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

// Lock (or restore) one permission for @everyone and every role overwrite on the room.
async function setForAllRoles(channel, flagName, flag, lock) {
  const roleIds = new Set([channel.guild.id]);
  for (const o of channel.permissionOverwrites.cache.values()) if (o.type === OverwriteType.Role) roleIds.add(o.id);
  for (const id of roleIds) {
    await channel.permissionOverwrites.edit(id, { [flagName]: lock ? false : categoryValue(channel, id, flag) }, roleOpts);
  }
}

async function grantOwner(channel, userId) {
  await channel.permissionOverwrites.edit(userId, { ViewChannel: true, Connect: true, Speak: true, Stream: true, MoveMembers: true }, memberOpts);
}

// ---------- events ----------
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const left = oldState.channel;
  const joined = newState.channel;
  if (left?.id === joined?.id) return;

  if (left && rooms[left.id]) scheduleIfEmpty(left);
  if (!joined) return;
  if (rooms[joined.id]) clearTimer(joined.id);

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
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`admit:${roomId}:${member.id}`).setLabel('Let in').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`reject:${roomId}:${member.id}`).setLabel('Turn away').setStyle(ButtonStyle.Secondary),
  );
  await channel.send({ content: `<@${room.ownerId}> ${member} is in the waiting room.`, components: [row] }).catch(() => {});
}

// ---------- slash commands ----------
const user = (b, d) => b.addUserOption(o => o.setName('user').setDescription(d).setRequired(true));
const commands = [
  user(new SlashCommandBuilder().setName('ban').setDescription('Block someone from joining your room'), 'Who to block'),
  new SlashCommandBuilder().setName('limit').setDescription('Set how many people can join your room')
    .addIntegerOption(o => o.setName('amount').setDescription('0 removes the limit').setMinValue(0).setMaxValue(99).setRequired(true)),
  new SlashCommandBuilder().setName('waitingroom').setDescription('Create or remove a waiting room for your room'),
  new SlashCommandBuilder().setName('rename').setDescription('Rename your room')
    .addStringOption(o => o.setName('name').setDescription('New name').setMaxLength(100).setRequired(true)),
  new SlashCommandBuilder().setName('private').setDescription('Only people you allow can join'),
  new SlashCommandBuilder().setName('public').setDescription('Anyone who can see the room can join'),
  user(new SlashCommandBuilder().setName('mute').setDescription('Disconnect and mute someone (run again to unmute)'), 'Who to mute'),
  new SlashCommandBuilder().setName('silentmode').setDescription('Turn everyone\'s mic off except owners, or back on'),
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
    if (!interaction.isChatInputCommand()) return;
    if (!interaction.inGuild()) return reply(interaction, 'Use Doodify Voice inside a server.');

    if (interaction.commandName === 'setup') {
      if (!interaction.memberPermissions.has(P.ManageChannels)) return reply(interaction, 'You need the Manage Channels permission to run /setup.');
      let category = interaction.options.getChannel('category');
      if (!category) category = await interaction.guild.channels.create({ name: 'Voice Rooms', type: ChannelType.GuildCategory });
      const creator = await interaction.guild.channels.create({ name: CREATOR_NAME, type: ChannelType.GuildVoice, parent: category.id });
      return reply(interaction, `Done. Join ${creator} to get your own voice room. Rooms appear in **${category.name}** and delete themselves when empty.`);
    }

    const channel = interaction.member.voice?.channel;
    const room = channel && rooms[channel.id];
    if (!room) return reply(interaction, 'Join your room first, then run the command.');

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
      case 'private': {
        await setForAllRoles(channel, 'Connect', P.Connect, true);
        for (const id of [room.ownerId, ...room.coOwners]) await grantOwner(channel, id);
        room.isPrivate = true; save();
        return reply(interaction, 'Room is private. People in the room stay, new people cannot join.');
      }
      case 'public': {
        await setForAllRoles(channel, 'Connect', P.Connect, false);
        room.isPrivate = false; save();
        return reply(interaction, 'Room is public again.');
      }
      case 'waitingroom': {
        if (room.waitingId) {
          await interaction.guild.channels.cache.get(room.waitingId)?.delete().catch(() => {});
          room.waitingId = null; save();
          return reply(interaction, 'Waiting room removed.');
        }
        const waiting = await interaction.guild.channels.create({
          name: `waiting · ${channel.name}`.slice(0, 100),
          type: ChannelType.GuildVoice,
          parent: channel.parentId ?? undefined,
        });
        await setForAllRoles(channel, 'Connect', P.Connect, true); // a waiting room only makes sense if the room is private
        for (const id of [room.ownerId, ...room.coOwners]) await grantOwner(channel, id);
        room.waitingId = waiting.id; room.isPrivate = true; save();
        return reply(interaction, 'Waiting room created and your room is now private. You will get a message here when someone waits.');
      }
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
  const member = await interaction.guild.members.fetch(userId).catch(() => null);
  if (!channel || !member) return reply(interaction, 'That person is no longer around.');

  if (action === 'admit') {
    await channel.permissionOverwrites.edit(userId, { Connect: true }, memberOpts);
    if (member.voice.channelId === room.waitingId) await member.voice.setChannel(channel).catch(() => {});
    await interaction.update({ content: `${member} was let in.`, components: [] });
  } else if (action === 'reject') {
    if (member.voice.channelId === room.waitingId) await member.voice.disconnect().catch(() => {});
    await interaction.update({ content: `${member} was turned away.`, components: [] });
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
  const embed = new EmbedBuilder()
    .setColor(0x3ba55d)
    .setTitle('Added to a server')
    .setThumbnail(guild.iconURL({ size: 128 }))
    .addFields(
      { name: 'Server', value: `${guild.name}\n\`${guild.id}\``, inline: true },
      { name: 'Owner', value: owner ? `${owner.user.tag}\n\`${owner.id}\`` : `\`${guild.ownerId}\``, inline: true },
      { name: 'Members', value: String(guild.memberCount ?? 'Unknown'), inline: true },
      { name: 'Added by', value: await whoAddedBot(guild), inline: true },
      { name: 'Server created', value: ts(guild.createdAt), inline: true },
      { name: 'Added at', value: ts(new Date()), inline: true },
    )
    .setFooter({ text: `Now in ${client.guilds.cache.size} servers` });
  await postLog(embed);
  console.log(`Joined server: ${guild.name} (${guild.id})`);
});

client.on(Events.GuildDelete, async guild => {
  if (!guild.available) return; // outage, not a real removal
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
    () => 'Your room, your rules · /private /limit',
  ];
  let i = 0;
  const tick = () => {
    client.user.setPresence({ status: 'online', activities: [{ type: ActivityType.Custom, name: 'custom', state: lines[i % lines.length]() }] });
    i++;
  };
  tick();
  setInterval(tick, 30 * 1000);
}

// ---------- startup ----------
client.once(Events.ClientReady, async () => {
  console.log(`Doodify Voice online as ${client.user.tag}`);
  startStatusRotation();
  const rest = new REST().setToken(TOKEN);
  await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
  // Older versions registered commands only in the home server; clear those so they don't show twice.
  if (HOME_GUILD_ID) await rest.put(Routes.applicationGuildCommands(client.user.id, HOME_GUILD_ID), { body: [] }).catch(() => {});
  console.log(`Registered ${commands.length} global slash commands. In ${client.guilds.cache.size} servers.`);

  // Tidy up rooms left over from before a restart.
  load();
  for (const [id, room] of Object.entries(rooms)) {
    const guild = client.guilds.cache.get(room.guildId);
    const channel = guild && await guild.channels.fetch(id).catch(() => null);
    if (!channel) { delete rooms[id]; continue; }
    scheduleIfEmpty(channel);
  }
  save();
});

client.login(TOKEN);
