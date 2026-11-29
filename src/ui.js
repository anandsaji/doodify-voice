// Message designs for Doodify Voice (Discord Components V2): banner, custom emojis, divider,
// buttons and a branded footer. Every builder returns a ready-to-send message payload.
const path = require('path');
const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder,
  MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder, MessageFlags,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('./config');

const BRAND = 0x673de6;
const WARN = 0xc23bd0;
const SITE = 'https://doodifystudio.com';

// App emojis (uploaded with `npm run emojis`); plain emoji fallbacks keep messages readable without them.
let codes = {};
try { codes = require('./emojis.json'); } catch { /* no custom emojis yet */ }
const FALLBACK = {
  logo: '🔊', shield: '🔒', users: '👥', pen: '✏️', crown: '👑', star: '⭐', bell: '🔔', cross: '✖️', info: 'ℹ️',
  check: '✅', warn: '⚠️', heart: '💜', link: '🔗',
  // animated
  logo_shine: '🔊', sparkles: '✨', star_spin: '⭐', bell_ring: '🔔', verified: '✅', loading: '⏳', arrow_go: '➡️', live: '🟢',
};
const E = new Proxy({}, { get: (_, k) => codes[k] || FALLBACK[k] || '' });
const emojiObj = k => {
  const m = /^<(a?):(\w+):(\d+)>$/.exec(codes[k] || '');
  return m ? { name: m[2], id: m[3], animated: m[1] === 'a' } : { name: FALLBACK[k] };
};

const asset = name => path.join(config.ROOT, 'assets', name);
const banner = file => new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${file}`));
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const text = content => new TextDisplayBuilder().setContent(content);
const btn = (id, label, style, emoji) => {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  return emoji ? b.setEmoji(emojiObj(emoji)) : b;
};

function footer(guildName) {
  const made = guildName ? ` · Made for ${guildName}` : '';
  return text(`-# ${E.logo} **DOODIFY VOICE** · *Your room, your rules.*${made} · ${E.sparkles} Powered by [Doodify Studio](${SITE})`);
}

function payload(container, { files = [], users = [] } = {}) {
  return {
    components: [container],
    files: files.map(f => new AttachmentBuilder(asset(f), { name: f })),
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { users },
  };
}

function welcome(roomId, ownerId, guildName) {
  const c = new ContainerBuilder().setAccentColor(BRAND)
    .addMediaGalleryComponents(banner('room-banner.png'))
    .addTextDisplayComponents(text(`## ${E.logo_shine} Your room is ready\nWelcome, <@${ownerId}>! This voice channel is yours. Everything works from the buttons below, no commands needed.`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text([
      `${E.shield} **Lock** — only you, co-owners and people you invite can join`,
      `${E.users} **Unlock** — anyone in the server can join again`,
      `${E.link} **Invite people** — let friends in, even while it's locked`,
      `${E.bell_ring} **Waiting room** — people knock first, you choose who comes in`,
      `${E.star_spin} **Keep 24h** — the room stays even when everyone leaves`,
      `${E.cross} **Close room** — delete it right now`,
    ].join('\n')))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      btn(`room:${roomId}:lock`, 'Lock', ButtonStyle.Secondary, 'shield'),
      btn(`room:${roomId}:unlock`, 'Unlock', ButtonStyle.Secondary, 'users'),
      btn(`room:${roomId}:invite`, 'Invite people', ButtonStyle.Primary, 'link'),
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      btn(`room:${roomId}:waiting`, 'Waiting room', ButtonStyle.Secondary, 'bell_ring'),
      btn(`keep:${roomId}:24`, 'Keep 24h', ButtonStyle.Success, 'star_spin'),
      btn(`room:${roomId}:close`, 'Close room', ButtonStyle.Danger, 'cross'),
    ))
    .addTextDisplayComponents(text(`-# ${E.info} Prefer commands? \`/lock\` \`/unlock\` \`/invite\` \`/waitingroom\` \`/limit\` \`/rename\` \`/ban\` \`/mute\` \`/keep\` \`/owner promote\` \`/claim\``))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(footer(guildName));
  return payload(c, { files: ['room-banner.png'], users: [ownerId] });
}

const KEEP_LABELS = { 1: '1 hour', 3: '3 hours', 12: '12 hours', 24: '24 hours' };

function emptyWarning(roomId, ownerId, roomName, deleteAtUnix, guildName) {
  const c = new ContainerBuilder().setAccentColor(WARN)
    .addMediaGalleryComponents(banner('room-empty-banner.png'))
    .addTextDisplayComponents(text(`## ${E.bell_ring} Room is empty\n<@${ownerId}>, nobody is in **${roomName}**. It will be deleted <t:${deleteAtUnix}:R>.\nWant to keep it? Pick how long, or keep it permanently.`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      ...Object.entries(KEEP_LABELS).map(([h, label]) => btn(`keep:${roomId}:${h}`, label, ButtonStyle.Primary)),
      btn(`keep:${roomId}:perm`, 'Permanent', ButtonStyle.Success, 'star_spin'),
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(btn(`keep:${roomId}:delete`, 'Delete now', ButtonStyle.Danger, 'cross')))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(footer(guildName));
  return payload(c, { files: ['room-empty-banner.png'], users: [ownerId] });
}

function notice(content, guildName, accent = BRAND) {
  const c = new ContainerBuilder().setAccentColor(accent)
    .addTextDisplayComponents(text(content))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(footer(guildName));
  return { components: [c], flags: MessageFlags.IsComponentsV2, attachments: [], allowedMentions: { users: [] } };
}

function waiting(roomId, ownerId, memberId, guildName) {
  const c = new ContainerBuilder().setAccentColor(BRAND)
    .addTextDisplayComponents(text(`### ${E.bell_ring} Someone is knocking\n<@${ownerId}>, <@${memberId}> is in the waiting room. Let them in?`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      btn(`admit:${roomId}:${memberId}`, 'Let in', ButtonStyle.Success, 'check'),
      btn(`reject:${roomId}:${memberId}`, 'Turn away', ButtonStyle.Secondary, 'cross'),
    ))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(footer(guildName));
  return payload(c, { users: [ownerId] });
}

// Private "are you sure?" shown to the owner before a room is closed.
function confirmClose(roomId) {
  const c = new ContainerBuilder().setAccentColor(WARN)
    .addTextDisplayComponents(text(`### ${E.warn} Close this room?\nEveryone inside is disconnected and the channel is deleted. This can't be undone.`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      btn(`room:${roomId}:closeconfirm`, 'Yes, close it', ButtonStyle.Danger, 'cross'),
    ));
  return { components: [c], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

// Private picker shown when the owner presses "Invite people".
function invitePicker(roomId) {
  const c = new ContainerBuilder().setAccentColor(BRAND)
    .addTextDisplayComponents(text(`### ${E.link} Invite people\nPick up to 10 members. They can join even while the room is locked, and get a DM with a link.`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId(`invite:${roomId}`).setPlaceholder('Choose members to invite').setMinValues(1).setMaxValues(10),
    ));
  return { components: [c], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

// DM sent to an invited member.
function inviteDm(inviterId, roomName, guildName, url) {
  const c = new ContainerBuilder().setAccentColor(BRAND)
    .addTextDisplayComponents(text(`### ${E.sparkles} You're invited\n<@${inviterId}> invited you to **${roomName}** in **${guildName}**. You can join even if the room is locked.`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Join the room').setURL(url).setEmoji(emojiObj('arrow_go')),
    ))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(footer(guildName));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [] } };
}

module.exports = { E, welcome, emptyWarning, notice, waiting, confirmClose, invitePicker, inviteDm, KEEP_LABELS };
