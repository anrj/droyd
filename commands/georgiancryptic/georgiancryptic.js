const {
	SlashCommandBuilder,
	InteractionContextType,
	ApplicationIntegrationType,
	MessageFlags,
	escapeMarkdown,
} = require('discord.js');
const {
	getDailyPuzzle,
	getPuzzleState,
	isPuzzleActive,
	ensurePlayerSession,
	revealHint,
	revealLetter,
	submitGuess,
	recordExistingSolve,
	registerPuzzleMessage,
	syncPuzzleMessages,
	getScopeKey,
	buildPuzzleEmbed,
	buildPuzzleComponents,
	buildSolvedEmbed,
	buildHintsMessagePayload,
	buildGuessModal,
	friendlyError,
	formatPersonalBoxes,
} = require('../../utils/georgiancryptic');

const EXPIRED_MSG = 'This puzzle has expired. Run `/georgiancryptic` for today\'s puzzle.';

function isNonEphemeralMessage(message) {
	return Boolean(message && !message.flags?.has(MessageFlags.Ephemeral));
}

async function handleComponent(interaction) {
	const parts = interaction.customId.split(':');
	const action = parts[1];
	const puzzleId = parts[2];
	const extra = parts[3];

	if (!action || !puzzleId) return;

	if (action === 'guess' && interaction.isButton()) {
		const puzzleState = await getPuzzleState(puzzleId);
		if (!puzzleState || !(await isPuzzleActive(puzzleState))) {
			await interaction.reply({
				content: EXPIRED_MSG,
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		if (isNonEphemeralMessage(interaction.message)) {
			registerPuzzleMessage(puzzleId, {
				guildId: interaction.guildId,
				channelId: interaction.channelId,
				messageId: interaction.message.id,
			}).catch(() => {});
		}

		const existingSession = puzzleState.sessions?.[interaction.user.id];
		if (existingSession?.progress?.solved) {
			const fromPublicMessage = isNonEphemeralMessage(interaction.message);
			if (fromPublicMessage) {
				await interaction.deferUpdate();
			}
			else {
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			}

			const displayName = interaction.member?.displayName || interaction.user.displayName || interaction.user.username;
			const scopeKey = getScopeKey(interaction.guildId, interaction.channelId);
			const recorded = await recordExistingSolve(puzzleId, interaction.user.id, displayName, scopeKey);
			const freshState = recorded?.puzzleState || puzzleState;
			const freshSession = recorded?.session || existingSession;
			const addedToChat = Boolean(recorded?.newlyRecorded);

			let excludeMessageId = null;
			if (fromPublicMessage) {
				try {
					await interaction.editReply({
						embeds: [buildPuzzleEmbed(freshState, scopeKey)],
						components: buildPuzzleComponents(puzzleId),
					});
					excludeMessageId = interaction.message.id;
				}
				catch (editErr) {
					console.error('[GEORGIAN CRYPTIC] Failed to update embed for existing solve:', editErr.message);
				}
			}

			if (addedToChat || !excludeMessageId) {
				await syncPuzzleMessages(interaction.client, freshState, scopeKey, {
					excludeMessageId,
					fallbackMessage: fromPublicMessage ? interaction.message : null,
				});
			}

			const solvedEmbed = buildSolvedEmbed(freshState, freshSession, {
				alreadySolved: true,
			});

			if (fromPublicMessage) {
				await interaction.followUp({
					embeds: [solvedEmbed],
					flags: MessageFlags.Ephemeral,
				});
			}
			else {
				await interaction.editReply({
					embeds: [solvedEmbed],
				});
			}
			return;
		}

		await interaction.showModal(buildGuessModal(puzzleState, existingSession));
		return;
	}

	if (action === 'hints' && interaction.isButton()) {
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });

		const puzzleState = await getPuzzleState(puzzleId);
		if (!puzzleState || !(await isPuzzleActive(puzzleState))) {
			await interaction.editReply({ content: EXPIRED_MSG });
			return;
		}

		if (isNonEphemeralMessage(interaction.message)) {
			await registerPuzzleMessage(puzzleId, {
				guildId: interaction.guildId,
				channelId: interaction.channelId,
				messageId: interaction.message.id,
			});
		}

		try {
			const { puzzleState: freshState, session } = await ensurePlayerSession(puzzleId, interaction.user.id);
			await interaction.editReply(buildHintsMessagePayload(freshState, session));
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC HINTS]', err);
			await interaction.editReply({ content: friendlyError(err) });
		}
		return;
	}

	if (action === 'hint' && interaction.isButton()) {
		await interaction.deferUpdate();

		const puzzleState = await getPuzzleState(puzzleId);
		if (!puzzleState || !(await isPuzzleActive(puzzleState))) {
			await interaction.editReply({
				content: EXPIRED_MSG,
				embeds: [],
				components: [],
			});
			return;
		}

		try {
			const { puzzleState: freshState, session } = await revealHint(puzzleId, interaction.user.id, extra);
			await interaction.editReply(buildHintsMessagePayload(freshState, session));
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC REVEAL HINT]', err);
			await interaction.followUp({
				content: friendlyError(err),
				flags: MessageFlags.Ephemeral,
			});
		}
		return;
	}

	if (action === 'letter' && interaction.isButton()) {
		await interaction.deferUpdate();

		const puzzleState = await getPuzzleState(puzzleId);
		if (!puzzleState || !(await isPuzzleActive(puzzleState))) {
			await interaction.editReply({
				content: EXPIRED_MSG,
				embeds: [],
				components: [],
			});
			return;
		}

		try {
			const result = await revealLetter(puzzleId, interaction.user.id);
			const notice = result.position !== null
				? `უჯრა #${result.position + 1} გაიხსნა (+1 მინიშნება)`
				: 'ყველა ასო უკვე გახსნილია.';
			await interaction.editReply(buildHintsMessagePayload(result.puzzleState, result.session, notice));
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC REVEAL LETTER]', err);
			await interaction.followUp({
				content: friendlyError(err),
				flags: MessageFlags.Ephemeral,
			});
		}
		return;
	}

	if (action === 'pickletter' && interaction.isStringSelectMenu()) {
		await interaction.deferUpdate();

		const puzzleState = await getPuzzleState(puzzleId);
		if (!puzzleState || !(await isPuzzleActive(puzzleState))) {
			await interaction.editReply({
				content: EXPIRED_MSG,
				embeds: [],
				components: [],
			});
			return;
		}

		try {
			const requestedPos = Number(interaction.values[0]);
			const result = await revealLetter(puzzleId, interaction.user.id, requestedPos);
			const notice = result.position !== null
				? `უჯრა #${result.position + 1} გაიხსნა (+1 მინიშნება)`
				: 'ყველა ასო უკვე გახსნილია.';
			await interaction.editReply(buildHintsMessagePayload(result.puzzleState, result.session, notice));
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC PICK LETTER]', err);
			await interaction.followUp({
				content: friendlyError(err),
				flags: MessageFlags.Ephemeral,
			});
		}
		return;
	}

	if (action === 'modal' && interaction.isModalSubmit()) {
		const fromPublicMessage = interaction.isFromMessage() && isNonEphemeralMessage(interaction.message);
		if (fromPublicMessage) {
			await interaction.deferUpdate();
		}
		else {
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
		}

		const replyPrivate = (payload) => fromPublicMessage
			? interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral })
			: interaction.editReply(payload);

		const puzzleState = await getPuzzleState(puzzleId);
		if (!puzzleState || !(await isPuzzleActive(puzzleState))) {
			await replyPrivate({ content: EXPIRED_MSG });
			return;
		}

		const rawAnswer = interaction.fields.getTextInputValue('answer');
		const displayName = interaction.member?.displayName || interaction.user.displayName || interaction.user.username;
		const scopeKey = getScopeKey(interaction.guildId, interaction.channelId);

		try {
			const result = await submitGuess(puzzleId, interaction.user.id, displayName, scopeKey, rawAnswer);

			if (!result.ok) {
				await replyPrivate({
					content: result.validationError,
				});
				return;
			}

			if (result.solved) {
				let excludeMessageId = null;
				if (fromPublicMessage) {
					try {
						await interaction.editReply({
							embeds: [buildPuzzleEmbed(result.puzzleState, scopeKey)],
							components: buildPuzzleComponents(puzzleId),
						});
						excludeMessageId = interaction.message.id;
					}
					catch (editErr) {
						console.error('[GEORGIAN CRYPTIC] Failed to update interaction message:', editErr.message);
					}
				}

				if (result.newlyRecorded || !excludeMessageId) {
					const fallbackMessage = fromPublicMessage ? interaction.message : null;
					await syncPuzzleMessages(interaction.client, result.puzzleState, scopeKey, {
						excludeMessageId,
						fallbackMessage,
					});
				}

				await replyPrivate({
					embeds: [buildSolvedEmbed(result.puzzleState, result.session, {
						alreadySolved: result.alreadySolved,
					})],
				});
				return;
			}

			await replyPrivate({
				content: `ჯერ არა, **«${escapeMarkdown(result.formattedGuess)}»** არასწორია. სცადე ხელახლა.\n\n${formatPersonalBoxes(result.puzzleState.puzzle, result.session.progress)}`,
			});
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC GUESS]', err);
			await replyPrivate({
				content: friendlyError(err),
			});
		}
	}
}

module.exports = {
	data: new SlashCommandBuilder()
		.setName('georgiancryptic')
		.setDescription('Post today\'s Georgian Cryptic puzzle')
		.setContexts([
			InteractionContextType.Guild,
			InteractionContextType.BotDM,
			InteractionContextType.PrivateChannel,
		])
		.setIntegrationTypes([
			ApplicationIntegrationType.GuildInstall,
			ApplicationIntegrationType.UserInstall,
		]),

	async execute(interaction) {
		await interaction.deferReply();

		const daily = await getDailyPuzzle();
		if (!daily?.puzzle?.id) {
			await interaction.editReply({
				content: 'Today\'s puzzle isn\'t out yet, try again later.',
			});
			return;
		}

		const puzzleState = await getPuzzleState(daily.puzzle.id);
		const scopeKey = getScopeKey(interaction.guildId, interaction.channelId);
		const embed = buildPuzzleEmbed(puzzleState, scopeKey);
		const components = buildPuzzleComponents(daily.puzzle.id);

		const sent = await interaction.editReply({
			embeds: [embed],
			components,
		});

		await registerPuzzleMessage(daily.puzzle.id, {
			guildId: interaction.guildId,
			channelId: interaction.channelId,
			messageId: sent.id,
			webhook: interaction.webhook,
		});
	},

	handleComponent,
};
