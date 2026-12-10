const {
	SlashCommandBuilder,
	InteractionContextType,
	ApplicationIntegrationType,
} = require('discord.js');
const {
	autocompleteRoles,
	createRandomBuildReply,
} = require('../../utils/build');

module.exports = {
	data: new SlashCommandBuilder()
		.setName('elorip')
		.setDescription('Roll a random League champion & lane build (or a playable pick for a lane)')
		.addStringOption((option) =>
			option
				.setName('lane')
				.setDescription('Picks a random viable main or off-meta champion for that role')
				.setRequired(false)
				.setAutocomplete(true),
		)
		.setContexts([
			InteractionContextType.Guild,
			InteractionContextType.BotDM,
			InteractionContextType.PrivateChannel,
		])
		.setIntegrationTypes([
			ApplicationIntegrationType.GuildInstall,
			ApplicationIntegrationType.UserInstall,
		]),

	async autocomplete(interaction) {
		const focused = interaction.options.getFocused(true);
		try {
			await interaction.respond(autocompleteRoles(focused.value, false));
		}
		catch (err) {
			console.error('[ELORIP AUTOCOMPLETE]', err.message);
			await interaction.respond([]).catch(() => {});
		}
	},

	async execute(interaction) {
		await interaction.deferReply();
		const lane = interaction.options.getString('lane');

		try {
			const reply = await createRandomBuildReply(lane);
			await interaction.editReply(reply);
		}
		catch (err) {
			await interaction.editReply({
				content: err.message || 'Could not roll a build right now.',
			});
		}
	},
};
