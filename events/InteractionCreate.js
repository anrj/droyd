const { Events, MessageFlags } = require('discord.js');

module.exports = {
	name: Events.InteractionCreate,
	async execute(interaction) {
		if (interaction.isAutocomplete()) {
			const command = interaction.client.commands.get(interaction.commandName);
			if (!command || typeof command.autocomplete !== 'function') return;
			try {
				await command.autocomplete(interaction);
			}
			catch (error) {
				console.error(error);
			}
			return;
		}

		if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
			const [commandName] = interaction.customId.split(':');
			const command = interaction.client.commands.get(commandName);
			if (!command || typeof command.handleComponent !== 'function') return;
			try {
				await command.handleComponent(interaction);
			}
			catch (error) {
				console.error(error);
				const errorReply = {
					content: 'There was an error while handling this interaction!',
					flags: MessageFlags.Ephemeral,
				};
				if (interaction.replied || interaction.deferred) {
					await interaction.followUp(errorReply).catch(() => {});
				}
				else {
					await interaction.reply(errorReply).catch(() => {});
				}
			}
			return;
		}

		if (!interaction.isChatInputCommand() && !interaction.isMessageContextMenuCommand()) return;

		const command = interaction.client.commands.get(interaction.commandName);

		if (!command) {
			console.error(
				`No command matching ${interaction.commandName} was found.`,
			);
			return;
		}

		try {
			await command.execute(interaction);
		}
		catch (error) {
			console.error(error);
			if (interaction.replied || interaction.deferred) {
				await interaction.followUp({
					content: 'There was an error while executing this command!',
					flags: MessageFlags.Ephemeral,
				});
			}
			else {
				await interaction.reply({
					content: 'There was an error while executing this command!',
					flags: MessageFlags.Ephemeral,
				});
			}
		}
	},
};
