const {
	SlashCommandBuilder,
	InteractionContextType,
	ApplicationIntegrationType,
	PermissionFlagsBits,
	ChannelType,
	MessageFlags,
	EmbedBuilder,
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ChannelSelectMenuBuilder,
} = require('discord.js');
const {
	getDailyPuzzle,
	setGuildChannel,
	disableGuildChannel,
	getGuildConfig,
	postDailyToGuild,
} = require('../../utils/georgiancryptic');

const SETUP_COLOR = 0xadd4ff;

async function buildSetupPayload(guildId, notice = null) {
	const config = await getGuildConfig(guildId);
	const enabled = Boolean(config?.channelId);

	let rolloverLine = null;
	try {
		const daily = await getDailyPuzzle();
		if (daily?.next_rollover_at) {
			const ts = Math.floor(Date.parse(daily.next_rollover_at) / 1000);
			rolloverLine = `Next puzzle: <t:${ts}:F> (<t:${ts}:R>)`;
		}
	}
	catch {
		// Ignore lookup error for rollover countdown
	}

	const lines = [];
	if (enabled) {
		lines.push('Status: **Enabled**');
		lines.push(`Channel: <#${config.channelId}> (posts at midnight GET)`);
		if (config.lastPostedAt && config.lastPostedDay) {
			const postedTs = Math.floor(Date.parse(config.lastPostedAt) / 1000);
			lines.push(`Last auto-post: \`${config.lastPostedDay}\` (<t:${postedTs}:R>)`);
		}
		if (config.lastError) {
			lines.push(`Last auto-post error: \`${config.lastError}\``);
		}
	}
	else {
		lines.push('Status: **Disabled**');
		lines.push('Pick a channel below to post the daily puzzle at midnight GET.');
	}

	if (rolloverLine) {
		lines.push(rolloverLine);
	}

	if (notice) {
		lines.push('', notice);
	}

	const embed = new EmbedBuilder()
		.setColor(SETUP_COLOR)
		.setTitle('Georgian Cryptic Auto-Post')
		.setDescription(lines.join('\n'));

	const channelSelect = new ChannelSelectMenuBuilder()
		.setCustomId('georgiancryptic-setup:channel')
		.setPlaceholder(enabled ? 'Change channel' : 'Select a channel to enable')
		.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);

	const components = [new ActionRowBuilder().addComponents(channelSelect)];

	if (enabled) {
		components.push(
			new ActionRowBuilder().addComponents(
				new ButtonBuilder()
					.setCustomId('georgiancryptic-setup:postnow')
					.setLabel('Post today\'s puzzle now')
					.setStyle(ButtonStyle.Primary),
				new ButtonBuilder()
					.setCustomId('georgiancryptic-setup:disable')
					.setLabel('Disable daily posts')
					.setStyle(ButtonStyle.Danger),
			),
		);
	}

	return { embeds: [embed], components };
}

module.exports = {
	data: new SlashCommandBuilder()
		.setName('georgiancryptic-setup')
		.setDescription('Check status, enable, or disable daily Georgian Cryptic posts')
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
		.setContexts([InteractionContextType.Guild])
		.setIntegrationTypes([ApplicationIntegrationType.GuildInstall]),

	async execute(interaction) {
		if (!interaction.inGuild()) {
			await interaction.reply({
				content: 'This command only works in a server.',
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
			await interaction.reply({
				content: 'You need Manage Server permission to manage daily posts.',
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.deferReply({ flags: MessageFlags.Ephemeral });
		await interaction.editReply(await buildSetupPayload(interaction.guildId));
	},

	async handleComponent(interaction) {
		if (!interaction.inGuild()) return;

		if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
			await interaction.reply({
				content: 'You need Manage Server permission to manage daily posts.',
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const action = interaction.customId.split(':')[1];

		if (action === 'channel' && interaction.isChannelSelectMenu()) {
			await interaction.deferUpdate();
			const channelId = interaction.values[0];
			if (!channelId) return;

			const botMember = interaction.guild?.members?.me
				|| await interaction.guild?.members?.fetchMe().catch(() => null);
			if (botMember) {
				const resolvedChannel = interaction.guild.channels.cache.get(channelId)
					|| await interaction.guild.channels.fetch(channelId).catch(() => null);
				if (resolvedChannel && typeof resolvedChannel.permissionsFor === 'function') {
					const perms = resolvedChannel.permissionsFor(botMember);
					if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
						await interaction.editReply(
							await buildSetupPayload(
								interaction.guildId,
								`I need View Channel, Send Messages, and Embed Links permissions in <#${channelId}>.`,
							),
						);
						return;
					}
				}
			}

			await setGuildChannel(interaction.guildId, channelId);
			await interaction.editReply(
				await buildSetupPayload(
					interaction.guildId,
					`Daily Georgian Cryptic set to <#${channelId}>. Use \`/georgiancryptic\` to post it manually anytime.`,
				),
			);
			return;
		}

		if (action === 'postnow' && interaction.isButton()) {
			await interaction.deferUpdate();
			const config = await getGuildConfig(interaction.guildId);
			const result = await postDailyToGuild(interaction.client, interaction.guildId, { force: true });
			const notice = result.ok
				? `Posted today's puzzle to <#${config?.channelId}>.`
				: `Failed to post: ${result.error}`;
			await interaction.editReply(await buildSetupPayload(interaction.guildId, notice));
			return;
		}

		if (action === 'disable' && interaction.isButton()) {
			await interaction.deferUpdate();
			await disableGuildChannel(interaction.guildId);
			await interaction.editReply(
				await buildSetupPayload(interaction.guildId, 'Daily posts disabled.'),
			);
		}
	},
};
