const {
	SlashCommandBuilder,
	InteractionContextType,
	ApplicationIntegrationType,
} = require('discord.js');
const {
	autocompleteChampions,
	autocompleteRoles,
	createBuildReply,
} = require('../../utils/build');

module.exports = {
	data: new SlashCommandBuilder()
		.setName('build')
		.setDescription('Get the best WPA League of Legends build & runes from Coachless')
		.addStringOption((option) =>
			option
				.setName('champion')
				.setDescription('Champion name')
				.setRequired(true)
				.setAutocomplete(true),
		)
		.addStringOption((option) =>
			option
				.setName('lane')
				.setDescription('Lane / role (defaults to champion\'s main role)')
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
			const choices = focused.name === 'champion'
				? await autocompleteChampions(focused.value)
				: autocompleteRoles(focused.value);
			await interaction.respond(choices);
		}
		catch (err) {
			console.error('[BUILD AUTOCOMPLETE]', err.message);
			await interaction.respond([]).catch(() => {});
		}
	},

	async execute(interaction) {
		await interaction.deferReply();
		const champion = interaction.options.getString('champion');
		const lane = interaction.options.getString('lane') || 'all';

		try {
			const reply = await createBuildReply(champion, lane);
			await interaction.editReply(reply);
		}
		catch (err) {
			await interaction.editReply({
				content: err.message || 'Could not fetch build from Coachless.',
			});
		}
	},
};
