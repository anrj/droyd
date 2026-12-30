const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
	EmbedBuilder,
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
	ModalBuilder,
	TextInputBuilder,
	TextInputStyle,
	Routes,
	escapeMarkdown,
} = require('discord.js');

const SITE_URL = 'https://georgiancryptic.ge/';
const SUPABASE_URL = process.env.GEORGIAN_CRYPTIC_SUPABASE_URL || 'https://mgvrbgrlykwakmwvxrzb.supabase.co';
const SUPABASE_KEY = process.env.GEORGIAN_CRYPTIC_SUPABASE_KEY || 'sb_publishable_PTlSntXSH61XKLHix4DPXQ_BNfLN0Lz';

const DATA_DIR = path.join(__dirname, '..', 'data');
const STATE_PATH = path.join(DATA_DIR, 'georgiancryptic.json');
const MAX_STORED_PUZZLES = 14;
const EMPTY_PUZZLE_TTL_MS = 5 * 60 * 1000;
const PERMANENT_DISCORD_ERROR_CODES = new Set([10003, 10004, 50001, 50008, 50013]);

const EMBED_COLOR = 0xadd4ff;
const SOLVED_COLOR = 0xc9edcf;
const HINT_COLOR = 0xfff1b0;

const GEORGIAN_MONTHS = [
	'იანვარი',
	'თებერვალი',
	'მარტი',
	'აპრილი',
	'მაისი',
	'ივნისი',
	'ივლისი',
	'აგვისტო',
	'სექტემბერი',
	'ოქტომბერი',
	'ნოემბერი',
	'დეკემბერი',
];

const HINT_KEYS = ['indicator', 'fodder', 'definition', 'definition_1', 'definition_2'];

const HINT_TITLES = {
	indicator: 'ინდიკატორი',
	fodder: 'მასალა',
	definition: 'განმარტება',
	definition_1: 'პირველი განმარტება',
	definition_2: 'მეორე განმარტება',
};

const BASE_KEYMAP = {
	q: 'ქ', w: 'წ', e: 'ე', r: 'რ', t: 'ტ', y: 'ყ', u: 'უ', i: 'ი', o: 'ო', p: 'პ',
	a: 'ა', s: 'ს', d: 'დ', f: 'ფ', g: 'გ', h: 'ჰ', j: 'ჯ', k: 'კ', l: 'ლ',
	z: 'ზ', x: 'ხ', c: 'ც', v: 'ვ', b: 'ბ', n: 'ნ', m: 'მ',
};

const SHIFT_KEYMAP = {
	w: 'ჭ', r: 'ღ', t: 'თ', s: 'შ', j: 'ჟ', z: 'ძ', c: 'ჩ',
};

let stateCache = null;
let loadPromise = null;
let saveQueue = Promise.resolve();
let dailyCache = null;
let dailyFetchInFlight = null;
let schedulerClient = null;
let schedulerTimer = null;
let checkInFlight = null;
const messageWebhooks = new Map();

function defaultState() {
	return {
		guilds: {},
		puzzles: {},
	};
}

async function loadState() {
	if (stateCache) return stateCache;
	if (loadPromise) return loadPromise;

	loadPromise = (async () => {
		try {
			const raw = await fs.readFile(STATE_PATH, 'utf8');
			const parsed = JSON.parse(raw);
			stateCache = {
				guilds: parsed && typeof parsed.guilds === 'object' ? parsed.guilds : {},
				puzzles: parsed && typeof parsed.puzzles === 'object' ? parsed.puzzles : {},
			};
		}
		catch (err) {
			if (err.code !== 'ENOENT') {
				console.error('[GEORGIAN CRYPTIC] Failed to load state:', err.message);
			}
			stateCache = defaultState();
		}
		return stateCache;
	})();

	return loadPromise;
}

function pruneOldPuzzles(state) {
	const entries = Object.entries(state.puzzles);
	if (entries.length <= MAX_STORED_PUZZLES) return;

	entries.sort(([, a], [, b]) => String(b.day || '').localeCompare(String(a.day || '')));
	state.puzzles = Object.fromEntries(entries.slice(0, MAX_STORED_PUZZLES));
}

function saveState() {
	saveQueue = saveQueue.then(async () => {
		const state = await loadState();
		pruneOldPuzzles(state);
		await fs.mkdir(DATA_DIR, { recursive: true });
		const tmpPath = `${STATE_PATH}.tmp`;
		await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), 'utf8');
		await fs.rename(tmpPath, STATE_PATH);
	}).catch((err) => {
		console.error('[GEORGIAN CRYPTIC] Failed to save state:', err.message);
	});

	return saveQueue;
}

async function rpc(name, args = {}) {
	const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
		method: 'POST',
		headers: {
			apikey: SUPABASE_KEY,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify(args),
		signal: AbortSignal.timeout(15_000),
	});

	const text = await response.text();
	let data = null;
	try {
		data = text ? JSON.parse(text) : null;
	}
	catch {
		data = null;
	}

	if (!response.ok) {
		const err = new Error(data?.message || data?.hint || `RPC ${name} failed with HTTP ${response.status}`);
		err.code = data?.code || `HTTP_${response.status}`;
		err.details = data?.details || null;
		throw err;
	}

	return data;
}

function friendlyError(error) {
	const message = String(error?.message || '');
	if (message.includes('PUZZLE_CHANGED')) {
		return 'This puzzle already rolled over. Run `/georgiancryptic` for today\'s puzzle.';
	}
	if (message.includes('RATE_LIMIT')) {
		return 'Slow down, wait a second and try again.';
	}
	if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || /fetch|network|timeout/i.test(message)) {
		return 'Could not reach georgiancryptic.ge. Try again later.';
	}
	return 'Something went wrong. Try again.';
}

function toGeorgianChar(char) {
	if (typeof char !== 'string' || !char) return '';
	const normalized = char.normalize('NFC');
	const lower = normalized.toLowerCase();
	if (/^[ა-ჰ]$/.test(lower)) return lower;
	if (/^[a-z]$/.test(lower)) {
		return normalized !== lower ? (SHIFT_KEYMAP[lower] || BASE_KEYMAP[lower]) : BASE_KEYMAP[lower];
	}
	return '';
}

function parseGuessInput(rawInput) {
	if (typeof rawInput !== 'string') {
		return { ok: false, error: 'შეიყვანე პასუხი.' };
	}

	const trimmed = rawInput.normalize('NFC').trim();
	if (!trimmed) {
		return { ok: false, error: 'პასუხი ცარიელია.' };
	}

	const letters = [];
	for (const ch of Array.from(trimmed)) {
		if (/\s/u.test(ch)) continue;
		const geo = toGeorgianChar(ch);
		if (!geo) {
			return {
				ok: false,
				error: 'გამოიყენე მხოლოდ ქართული ასოები (ან ლათინური ქართული განლაგება).',
			};
		}
		letters.push(geo);
	}

	if (!letters.length) {
		return { ok: false, error: 'პასუხი ცარიელია.' };
	}

	return { ok: true, compact: letters.join(''), length: letters.length };
}

function getWordLengths(puzzle) {
	if (Array.isArray(puzzle?.answer_word_lengths) && puzzle.answer_word_lengths.length > 0) {
		return puzzle.answer_word_lengths;
	}
	return puzzle?.answer_length ? [puzzle.answer_length] : [];
}

function formatEnumeration(puzzle) {
	return getWordLengths(puzzle).join(', ');
}

function formatAnswerWithSpaces(compactAnswer, puzzle) {
	if (!compactAnswer) return '';
	const clean = Array.from(String(compactAnswer).replace(/\s+/gu, ''));
	const lengths = getWordLengths(puzzle);
	const total = lengths.reduce((sum, n) => sum + n, 0);
	if (total !== clean.length) return String(compactAnswer);

	let offset = 0;
	return lengths.map((len) => {
		const word = clean.slice(offset, offset + len).join('');
		offset += len;
		return word;
	}).join(' ');
}

function formatGeorgianDate(isoDate) {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
	if (!match) return String(isoDate || '');
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const monthName = GEORGIAN_MONTHS[month - 1];
	if (!monthName) return String(isoDate);
	return `${day} ${monthName}, ${year}`;
}

function formatPublicBoxes(puzzle) {
	const lengths = getWordLengths(puzzle);
	const groups = lengths.map((len) => Array(len).fill('⬜').join(' '));
	return `${groups.join('  ·  ')}  **(${formatEnumeration(puzzle)})**`;
}

function formatPersonalBoxes(puzzle, progress) {
	const revealedMap = new Map();
	for (const item of progress?.letters || []) {
		if (Number.isInteger(item.position) && typeof item.letter === 'string') {
			revealedMap.set(item.position, item.letter);
		}
	}

	if (progress?.solved && progress.answer) {
		const chars = Array.from(String(progress.answer).replace(/\s+/gu, ''));
		chars.forEach((ch, idx) => revealedMap.set(idx, ch));
	}

	const lengths = getWordLengths(puzzle);
	let index = 0;
	const groups = lengths.map((len) => {
		const cells = [];
		for (let i = 0; i < len; i++) {
			const letter = revealedMap.get(index);
			cells.push(letter ? `\`[${letter}]\`` : `\`[${index + 1}]\``);
			index++;
		}
		return cells.join(' ');
	});

	return `${groups.join('  ·  ')}  **(${formatEnumeration(puzzle)})**`;
}

function formatHintsUsed(helpUsed) {
	const count = Number(helpUsed) || 0;
	if (count === 0) return 'მინიშნების გარეშე';
	return `${count} მინიშნება`;
}

function getScopeKey(guildId, channelId) {
	return channelId ? `channel:${channelId}` : `guild:${guildId}`;
}

function ensurePuzzleEntry(state, dailyData) {
	const puzzle = dailyData.puzzle;
	if (!puzzle?.id) return null;

	let entry = state.puzzles[puzzle.id];
	if (!entry) {
		entry = {
			day: dailyData.day || puzzle.date,
			nextRolloverAt: dailyData.next_rollover_at || null,
			puzzle,
			messages: [],
			solversByScope: {},
			sessions: {},
		};
		state.puzzles[puzzle.id] = entry;
	}
	else {
		entry.day = dailyData.day || entry.day;
		entry.nextRolloverAt = dailyData.next_rollover_at || entry.nextRolloverAt;
		entry.puzzle = puzzle;
		if (!Array.isArray(entry.messages)) entry.messages = [];
		if (!entry.solversByScope || typeof entry.solversByScope !== 'object') entry.solversByScope = {};
		if (!entry.sessions || typeof entry.sessions !== 'object') entry.sessions = {};
	}

	return entry;
}

function computeRolloverLocalMs(dailyData, fetchedAt) {
	const rolloverMs = dailyData?.next_rollover_at ? Date.parse(dailyData.next_rollover_at) : NaN;
	if (!Number.isFinite(rolloverMs)) return null;

	const serverNowMs = dailyData?.server_now ? Date.parse(dailyData.server_now) : NaN;
	if (Number.isFinite(serverNowMs)) {
		return fetchedAt + (rolloverMs - serverNowMs);
	}
	return rolloverMs;
}

async function getDailyPuzzle({ force = false } = {}) {
	const now = Date.now();
	if (!force && dailyCache) {
		const rolloverLocalMs = dailyCache.nextRolloverLocalMs;
		const beforeRollover = !rolloverLocalMs || now < rolloverLocalMs;
		if (dailyCache.puzzle?.id && beforeRollover) {
			return dailyCache;
		}
		if (!dailyCache.puzzle?.id && (now - dailyCache.fetchedAt) < EMPTY_PUZZLE_TTL_MS) {
			return dailyCache;
		}
	}

	if (dailyFetchInFlight) {
		return dailyFetchInFlight;
	}

	dailyFetchInFlight = (async () => {
		try {
			const data = await rpc('gc_get_daily');
			const fetchedAt = Date.now();
			dailyCache = {
				...data,
				fetchedAt,
				nextRolloverLocalMs: computeRolloverLocalMs(data, fetchedAt),
			};

			if (data?.puzzle?.id) {
				const state = await loadState();
				ensurePuzzleEntry(state, data);
				await saveState();
			}

			return dailyCache;
		}
		finally {
			dailyFetchInFlight = null;
		}
	})();

	return dailyFetchInFlight;
}

async function getPuzzleState(puzzleId) {
	const state = await loadState();
	if (state.puzzles[puzzleId]) {
		return state.puzzles[puzzleId];
	}

	// Recover seamlessly if bot restarted without local state and user clicked today's embed
	const daily = await getDailyPuzzle();
	if (daily?.puzzle?.id === puzzleId) {
		return state.puzzles[puzzleId] || ensurePuzzleEntry(state, daily);
	}

	return null;
}

async function isPuzzleActive(puzzleState) {
	if (!puzzleState) return false;
	const rolloverMs = puzzleState.nextRolloverAt ? Date.parse(puzzleState.nextRolloverAt) : 0;
	if (!rolloverMs || Date.now() < rolloverMs) {
		return true;
	}

	const daily = await getDailyPuzzle().catch(() => null);
	return daily?.puzzle?.id === puzzleState.puzzle?.id;
}

async function ensurePlayerSession(puzzleId, userId) {
	const state = await loadState();
	const puzzleState = await getPuzzleState(puzzleId);
	if (!puzzleState) {
		const err = new Error('PUZZLE_CHANGED');
		throw err;
	}

	let session = puzzleState.sessions[userId];
	if (!session) {
		session = {
			guestToken: crypto.randomBytes(32).toString('hex'),
			started: false,
			progress: {
				help_used: 0,
				wrong_guesses: 0,
				solved: false,
				solved_at: null,
				answer: null,
				explanation: null,
				hints: [],
				letters: [],
				result: null,
			},
		};
		puzzleState.sessions[userId] = session;
	}

	if (!session.started) {
		const started = await rpc('gc_start_play', {
			p_puzzle_id: puzzleId,
			p_guest_token: session.guestToken,
			p_expected_user_id: null,
		});
		session.started = true;
		if (started?.progress) {
			session.progress = started.progress;
		}
		await saveState();
	}

	return { puzzleState, session, state };
}

async function revealHint(puzzleId, userId, hintKey) {
	const { puzzleState, session } = await ensurePlayerSession(puzzleId, userId);

	const alreadyRevealed = (session.progress?.hints || []).some((h) => h.key === hintKey);
	if (alreadyRevealed) {
		return { puzzleState, session, alreadyRevealed: true };
	}

	const data = await rpc('gc_guest_reveal_hint', {
		p_puzzle_id: puzzleId,
		p_hint_key: hintKey,
		p_guest_token: session.guestToken,
	});

	if (data?.progress) {
		session.progress = data.progress;
		await saveState();
	}

	return { puzzleState, session, alreadyRevealed: false };
}

function getUnrevealedPositions(puzzle, progress) {
	const revealed = new Set((progress?.letters || []).map((item) => item.position));
	const positions = [];
	for (let i = 0; i < puzzle.answer_length; i++) {
		if (!revealed.has(i)) positions.push(i);
	}
	return positions;
}

async function revealLetter(puzzleId, userId, requestedPosition = null) {
	const { puzzleState, session } = await ensurePlayerSession(puzzleId, userId);

	if (session.progress?.solved) {
		return { puzzleState, session, position: null, alreadySolved: true };
	}

	const unrevealed = getUnrevealedPositions(puzzleState.puzzle, session.progress);
	if (unrevealed.length === 0) {
		return { puzzleState, session, position: null, noneLeft: true };
	}

	const position = Number.isInteger(requestedPosition) && unrevealed.includes(requestedPosition)
		? requestedPosition
		: unrevealed[0];

	const data = await rpc('gc_guest_reveal_letter', {
		p_puzzle_id: puzzleId,
		p_position: position,
		p_guest_token: session.guestToken,
	});

	if (data?.progress) {
		session.progress = data.progress;
		await saveState();
	}

	return { puzzleState, session, position };
}

function recordSolverInScope(puzzleState, scopeKey, userId, displayName, progress) {
	if (!puzzleState.solversByScope || typeof puzzleState.solversByScope !== 'object') {
		puzzleState.solversByScope = {};
	}
	if (!Array.isArray(puzzleState.solversByScope[scopeKey])) {
		puzzleState.solversByScope[scopeKey] = [];
	}

	const solvers = puzzleState.solversByScope[scopeKey];
	if (solvers.some((s) => s.userId === userId)) {
		return false;
	}

	solvers.push({
		userId,
		displayName,
		helpUsed: progress?.help_used || 0,
		wrongGuesses: progress?.wrong_guesses || 0,
		solvedAt: progress?.solved_at || new Date().toISOString(),
	});
	return true;
}

async function recordExistingSolve(puzzleId, userId, displayName, scopeKey) {
	const puzzleState = await getPuzzleState(puzzleId);
	if (!puzzleState) return null;

	const session = puzzleState.sessions?.[userId];
	if (!session?.progress?.solved) return null;

	const newlyRecorded = recordSolverInScope(puzzleState, scopeKey, userId, displayName, session.progress);
	if (newlyRecorded) {
		await saveState();
	}

	return { puzzleState, session, newlyRecorded };
}

async function submitGuess(puzzleId, userId, displayName, scopeKey, rawInput) {
	const { puzzleState, session } = await ensurePlayerSession(puzzleId, userId);
	const puzzle = puzzleState.puzzle;

	if (session.progress?.solved) {
		const newlyRecorded = recordSolverInScope(puzzleState, scopeKey, userId, displayName, session.progress);
		if (newlyRecorded) {
			await saveState();
		}
		return {
			ok: true,
			alreadySolved: true,
			solved: true,
			newlyRecorded,
			puzzleState,
			session,
		};
	}

	const parsed = parseGuessInput(rawInput);
	if (!parsed.ok) {
		return { ok: false, validationError: parsed.error, puzzleState, session };
	}

	if (parsed.length !== puzzle.answer_length) {
		return {
			ok: false,
			validationError: `პასუხი უნდა შედგებოდეს **${puzzle.answer_length}** ასოსგან (შეყვანილია **${parsed.length}**).`,
			puzzleState,
			session,
		};
	}

	const data = await rpc('gc_guest_submit_guess', {
		p_puzzle_id: puzzleId,
		p_guess: parsed.compact,
		p_request_id: crypto.randomUUID(),
		p_guest_token: session.guestToken,
	});

	if (data?.progress) {
		session.progress = data.progress;
	}

	let newlyRecorded = false;
	const solved = session.progress?.solved === true;

	if (solved) {
		newlyRecorded = recordSolverInScope(puzzleState, scopeKey, userId, displayName, session.progress);
	}

	await saveState();

	return {
		ok: true,
		alreadySolved: Boolean(data?.already_solved),
		solved,
		newlyRecorded,
		formattedGuess: formatAnswerWithSpaces(parsed.compact, puzzle),
		puzzleState,
		session,
	};
}

async function registerPuzzleMessage(puzzleId, { guildId, channelId, messageId, webhook = null }) {
	if (!channelId || !messageId) return;
	if (webhook) {
		messageWebhooks.set(messageId, { webhook, createdAt: Date.now() });
	}
	const puzzleState = await getPuzzleState(puzzleId);
	if (!puzzleState) return;

	const scopeKey = getScopeKey(guildId, channelId);
	const exists = puzzleState.messages.some((m) => m.channelId === channelId && m.messageId === messageId);
	if (!exists) {
		puzzleState.messages.push({ guildId: guildId || null, scopeKey, channelId, messageId });
		await saveState();
	}
}

function buildPuzzleEmbed(puzzleState, scopeKey) {
	const puzzle = puzzleState.puzzle;
	const solvers = puzzleState.solversByScope?.[scopeKey] || [];
	const dateLabel = formatGeorgianDate(puzzleState.day || puzzle.date);
	const author = puzzle.sender_nickname || puzzle.author || 'ბეკეკა';

	const description = `### «${escapeMarkdown(puzzle.clue)}»\n\n${formatPublicBoxes(puzzle)}${solvers.length > 0 ? '\n\u2800' : ''}`;

	const embed = new EmbedBuilder()
		.setColor(EMBED_COLOR)
		.setAuthor({
			name: `${dateLabel}`,
			url: SITE_URL,
		})
		.setDescription(description)
		.setFooter({
			text: `ავტორი: ${author}`,
		});

	if (solvers.length > 0) {
		const lines = [];
		let charCount = 0;
		let hiddenCount = 0;

		for (let i = 0; i < solvers.length; i++) {
			const s = solvers[i];
			const line = `${i + 1}. ✅ **${escapeMarkdown(s.displayName)}** - ${formatHintsUsed(s.helpUsed)}`;
			if (charCount + line.length + 40 > 1024) {
				hiddenCount = solvers.length - i;
				break;
			}
			lines.push(line);
			charCount += line.length + 1;
		}

		if (hiddenCount > 0) {
			lines.push(`…და კიდევ ${hiddenCount} ამომხსნელი`);
		}

		embed.addFields({
			name: `🏆 ამომხსნელები (${solvers.length})`,
			value: lines.join('\n'),
			inline: false,
		});
	}

	return embed;
}

function buildPuzzleComponents(puzzleId) {
	const row = new ActionRowBuilder().addComponents(
		new ButtonBuilder()
			.setCustomId(`georgiancryptic:guess:${puzzleId}`)
			.setLabel('პასუხის შეყვანა')
			.setEmoji('✍️')
			.setStyle(ButtonStyle.Success),
		new ButtonBuilder()
			.setCustomId(`georgiancryptic:hints:${puzzleId}`)
			.setLabel('მინიშნებები')
			.setEmoji('💡')
			.setStyle(ButtonStyle.Primary),
		new ButtonBuilder()
			.setLabel('საიტზე გახსნა')
			.setStyle(ButtonStyle.Link)
			.setURL(SITE_URL),
	);

	return [row];
}

function buildSolvedEmbed(puzzleState, session, { alreadySolved = false } = {}) {
	const puzzle = puzzleState.puzzle;
	const progress = session.progress || {};
	const formattedAnswer = formatAnswerWithSpaces(progress.answer, puzzle);

	const lines = [
		`პასუხია: **${escapeMarkdown(formattedAnswer)}**`,
		`მინიშნებები: **${formatHintsUsed(progress.help_used)}**`,
	];

	if (progress.wrong_guesses > 0) {
		lines.push(`არასწორი მცდელობა: **${progress.wrong_guesses}**`);
	}

	const embed = new EmbedBuilder()
		.setColor(SOLVED_COLOR)
		.setTitle(alreadySolved ? '✅ დღევანდელი უკვე გამოცნობილი გაქვს!' : '🎉 ყოჩაღ! სწორად გამოიცანი!')
		.setDescription(lines.join('\n'));

	if (progress.explanation) {
		embed.addFields({
			name: '📖 ახსნა',
			value: String(progress.explanation).slice(0, 1024),
		});
	}

	embed.setFooter({ text: 'დაელოდე შემდეგ სიტყვას ხვალ 00:00-ზე' });
	return embed;
}

function buildHintsMessagePayload(puzzleState, session, notice = null) {
	const puzzle = puzzleState.puzzle;
	const progress = session.progress || {};
	const revealedHints = progress.hints || [];
	const revealedHintKeys = new Set(revealedHints.map((h) => h.key));
	const unrevealedPositions = getUnrevealedPositions(puzzle, progress);
	const solved = progress.solved === true;

	const descriptionParts = [
		`**გამოცანა:** «${escapeMarkdown(puzzle.clue)}»`,
		'',
		formatPersonalBoxes(puzzle, progress),
		'',
		`გამოყენებული მინიშნებები: **${progress.help_used || 0}**`,
	];

	if (notice) {
		descriptionParts.push('', `> ${notice}`);
	}

	const embed = new EmbedBuilder()
		.setColor(solved ? SOLVED_COLOR : HINT_COLOR)
		.setTitle('💡 მინიშნებები')
		.setDescription(descriptionParts.join('\n'));

	for (const hint of revealedHints) {
		const title = HINT_TITLES[hint.key] || hint.title || hint.key;
		const phrases = Array.isArray(hint.phrases) && hint.phrases.length > 0
			? `**${hint.phrases.map((p) => `«${escapeMarkdown(p)}»`).join(', ')}**\n`
			: '';
		const body = hint.body ? String(hint.body) : '';
		embed.addFields({
			name: `✓ ${title}`,
			value: `${phrases}${body}`.slice(0, 1024) || '-',
		});
	}

	if (solved && progress.answer) {
		embed.addFields({
			name: '🎉 ამოხსნილია',
			value: `პასუხია: **${escapeMarkdown(formatAnswerWithSpaces(progress.answer, puzzle))}**${progress.explanation ? `\n${progress.explanation}` : ''}`.slice(0, 1024),
		});
	}

	const components = [];

	const availableHintTypes = (puzzle.hint_types || []).filter((h) => HINT_KEYS.includes(h.key));
	if (availableHintTypes.length > 0) {
		const hintRow = new ActionRowBuilder();
		for (const h of availableHintTypes.slice(0, 5)) {
			const seen = revealedHintKeys.has(h.key);
			const label = HINT_TITLES[h.key] || h.title || h.key;
			hintRow.addComponents(
				new ButtonBuilder()
					.setCustomId(`georgiancryptic:hint:${puzzle.id}:${h.key}`)
					.setLabel(seen ? `✓ ${label}` : `${label} (+1)`)
					.setStyle(seen ? ButtonStyle.Secondary : ButtonStyle.Primary)
					.setDisabled(seen || solved),
			);
		}
		components.push(hintRow);
	}

	if (!solved) {
		const actionRow = new ActionRowBuilder().addComponents(
			new ButtonBuilder()
				.setCustomId(`georgiancryptic:letter:${puzzle.id}`)
				.setLabel('შემდეგი ასო (+1)')
				.setEmoji('🔤')
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(unrevealedPositions.length === 0),
			new ButtonBuilder()
				.setCustomId(`georgiancryptic:guess:${puzzle.id}`)
				.setLabel('პასუხის შეყვანა')
				.setEmoji('✍️')
				.setStyle(ButtonStyle.Success),
		);
		components.push(actionRow);

		if (unrevealedPositions.length > 1 && unrevealedPositions.length <= 25) {
			const select = new StringSelectMenuBuilder()
				.setCustomId(`georgiancryptic:pickletter:${puzzle.id}`)
				.setPlaceholder('ან აირჩიე კონკრეტული უჯრა გასახსნელად (+1)')
				.addOptions(
					unrevealedPositions.map((pos) =>
						new StringSelectMenuOptionBuilder()
							.setLabel(`უჯრა #${pos + 1}`)
							.setDescription(`გახსენი მე-${pos + 1} ასო (+1 მინიშნება)`)
							.setValue(String(pos)),
					),
				);
			components.push(new ActionRowBuilder().addComponents(select));
		}
	}

	return { embeds: [embed], components };
}

function buildGuessModal(puzzleState, session) {
	const puzzle = puzzleState.puzzle;
	const progress = session?.progress || {};
	const revealedMap = new Map();
	for (const item of progress.letters || []) {
		if (Number.isInteger(item.position) && typeof item.letter === 'string') {
			revealedMap.set(item.position, item.letter);
		}
	}

	const lengths = getWordLengths(puzzle);
	let idx = 0;
	const pattern = lengths.map((len) => {
		const chars = [];
		for (let i = 0; i < len; i++) {
			chars.push(revealedMap.get(idx) || '_');
			idx++;
		}
		return chars.join(' ');
	}).join('   ');

	const modal = new ModalBuilder()
		.setCustomId(`georgiancryptic:modal:${puzzle.id}`)
		.setTitle('პასუხი');

	const input = new TextInputBuilder()
		.setCustomId('answer')
		.setLabel(`შეიყვანე პასუხი (${formatEnumeration(puzzle)})`)
		.setStyle(TextInputStyle.Short)
		.setPlaceholder(pattern.slice(0, 100))
		.setRequired(true)
		.setMinLength(1)
		.setMaxLength(40);

	modal.addComponents(new ActionRowBuilder().addComponents(input));
	return modal;
}

async function syncPuzzleMessages(client, puzzleState, scopeKey, { excludeMessageId = null, fallbackMessage = null } = {}) {
	const embed = buildPuzzleEmbed(puzzleState, scopeKey);
	const components = buildPuzzleComponents(puzzleState.puzzle.id);
	const restBody = {
		embeds: [embed.toJSON()],
		components: components.map((c) => c.toJSON()),
	};

	const tracked = (puzzleState.messages || []).filter((m) => m.scopeKey === scopeKey);
	const updatedIds = new Set();
	if (excludeMessageId) updatedIds.add(excludeMessageId);

	for (const msgRef of tracked) {
		if (updatedIds.has(msgRef.messageId)) continue;
		try {
			await client.rest.patch(Routes.channelMessage(msgRef.channelId, msgRef.messageId), {
				body: restBody,
			});
			updatedIds.add(msgRef.messageId);
		}
		catch (restErr) {
			const cached = messageWebhooks.get(msgRef.messageId);
			if (cached && (Date.now() - cached.createdAt) < 14 * 60 * 1000) {
				try {
					await cached.webhook.editMessage(msgRef.messageId, { embeds: [embed], components });
					updatedIds.add(msgRef.messageId);
					continue;
				}
				catch (webhookErr) {
					console.error(`[GEORGIAN CRYPTIC] Webhook edit failed for ${msgRef.messageId}:`, webhookErr.message);
				}
			}
			console.error(`[GEORGIAN CRYPTIC] Failed to update message ${msgRef.messageId}:`, restErr.message);
		}
	}

	if (fallbackMessage && !updatedIds.has(fallbackMessage.id)) {
		try {
			await fallbackMessage.edit({ embeds: [embed], components });
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC] Failed to update fallback message:', err.message);
		}
	}
}

function isPermanentDiscordError(err) {
	const code = Number(err?.code ?? err?.rawError?.code);
	const status = Number(err?.status);
	return PERMANENT_DISCORD_ERROR_CODES.has(code) || status === 403 || status === 404;
}

async function setGuildChannel(guildId, channelId) {
	const state = await loadState();
	let currentDay = null;
	try {
		const daily = await getDailyPuzzle();
		currentDay = daily?.day || null;
	}
	catch {
		currentDay = null;
	}

	state.guilds[guildId] = {
		channelId,
		lastPostedDay: currentDay,
		lastPostedAt: null,
		failedDay: null,
		lastError: null,
		lastErrorAt: null,
	};
	await saveState();
	wakeDailyScheduler();
	return state.guilds[guildId];
}

async function disableGuildChannel(guildId) {
	const state = await loadState();
	const existed = Boolean(state.guilds[guildId]);
	delete state.guilds[guildId];
	await saveState();
	return existed;
}

async function getGuildConfig(guildId) {
	const state = await loadState();
	return state.guilds[guildId] || null;
}

async function sendDailyToChannel(client, guildId, channelId, puzzleState) {
	const scopeKey = getScopeKey(guildId, channelId);
	const embed = buildPuzzleEmbed(puzzleState, scopeKey);
	const components = buildPuzzleComponents(puzzleState.puzzle.id);

	const sent = await client.rest.post(Routes.channelMessages(channelId), {
		body: {
			embeds: [embed.toJSON()],
			components: components.map((c) => c.toJSON()),
		},
	});

	await registerPuzzleMessage(puzzleState.puzzle.id, {
		guildId,
		channelId,
		messageId: sent.id,
	});

	return sent;
}

async function postDailyToGuild(client, guildId, { force = false } = {}) {
	const state = await loadState();
	const config = state.guilds[guildId];
	if (!config?.channelId) {
		return { ok: false, error: 'Daily auto-post is not enabled for this server.' };
	}

	const dailyData = await getDailyPuzzle();
	if (!dailyData?.puzzle?.id || !dailyData?.day) {
		return { ok: false, error: 'Today\'s puzzle isn\'t out yet.' };
	}

	if (!force && config.lastPostedDay === dailyData.day) {
		return { ok: true, alreadyPosted: true, day: dailyData.day };
	}

	const puzzleState = ensurePuzzleEntry(state, dailyData);
	try {
		const sent = await sendDailyToChannel(client, guildId, config.channelId, puzzleState);
		config.lastPostedDay = dailyData.day;
		config.lastPostedAt = new Date().toISOString();
		config.failedDay = null;
		config.lastError = null;
		config.lastErrorAt = null;
		await saveState();
		console.log(`[GEORGIAN CRYPTIC] Posted daily puzzle (${dailyData.day}) to guild ${guildId} channel ${config.channelId}`);
		return { ok: true, alreadyPosted: false, day: dailyData.day, messageId: sent.id };
	}
	catch (err) {
		const errMsg = err?.rawError?.message || err?.message || 'Unknown error';
		config.lastError = errMsg;
		config.lastErrorAt = new Date().toISOString();
		await saveState();
		console.error(`[GEORGIAN CRYPTIC] Failed to auto-post to guild ${guildId} channel ${config.channelId}:`, errMsg);
		return { ok: false, error: errMsg };
	}
}

async function postDailyToConfiguredGuilds(client, dailyData) {
	if (!dailyData?.puzzle?.id || !dailyData?.day) {
		return { postedCount: 0, transientFailures: 0, permanentFailures: 0 };
	}

	const state = await loadState();
	const puzzleState = ensurePuzzleEntry(state, dailyData);
	let postedCount = 0;
	let transientFailures = 0;
	let permanentFailures = 0;
	let stateChanged = false;

	for (const [guildId, config] of Object.entries(state.guilds)) {
		if (!config?.channelId) continue;
		if (config.lastPostedDay === dailyData.day) continue;
		if (config.failedDay === dailyData.day) continue;

		try {
			await sendDailyToChannel(client, guildId, config.channelId, puzzleState);
			config.lastPostedDay = dailyData.day;
			config.lastPostedAt = new Date().toISOString();
			config.failedDay = null;
			config.lastError = null;
			config.lastErrorAt = null;
			postedCount++;
			stateChanged = true;
			console.log(`[GEORGIAN CRYPTIC] Auto-posted daily puzzle (${dailyData.day}) to guild ${guildId} channel ${config.channelId}`);
		}
		catch (err) {
			const errMsg = err?.rawError?.message || err?.message || 'Unknown error';
			config.lastError = errMsg;
			config.lastErrorAt = new Date().toISOString();
			stateChanged = true;

			if (isPermanentDiscordError(err)) {
				config.failedDay = dailyData.day;
				permanentFailures++;
			}
			else {
				transientFailures++;
			}
			console.error(`[GEORGIAN CRYPTIC] Failed to auto-post to guild ${guildId} channel ${config.channelId}:`, errMsg);
		}
	}

	if (stateChanged) {
		await saveState();
	}

	return { postedCount, transientFailures, permanentFailures };
}

function hasPendingGuildsForDay(state, day) {
	if (!day) return true;
	return Object.values(state.guilds).some(
		(config) => config?.channelId && config.lastPostedDay !== day && config.failedDay !== day,
	);
}

const ROLLOVER_BUFFER_MS = 15_000;
const MAX_LOCAL_SLEEP_MS = 60 * 60 * 1000;
const TRANSIENT_BACKOFF_MS = [5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
const EMPTY_PUZZLE_BACKOFF_MS = [5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];

function scheduleSchedulerTick(delayMs, retryCount = 0) {
	if (schedulerTimer) {
		clearTimeout(schedulerTimer);
		schedulerTimer = null;
	}
	const safeDelay = Math.max(5_000, Math.min(delayMs, MAX_LOCAL_SLEEP_MS));
	schedulerTimer = setTimeout(() => {
		void runSchedulerCheck(retryCount);
	}, safeDelay);
}

function wakeDailyScheduler() {
	if (!schedulerClient) return;
	scheduleSchedulerTick(5_000, 0);
}

async function runSchedulerCheck(retryCount = 0) {
	if (!schedulerClient) return;
	if (checkInFlight) return checkInFlight;

	checkInFlight = (async () => {
		try {
			const state = await loadState();
			const guildCount = Object.keys(state.guilds).length;

			// 0 configured guilds -> stay completely idle (0 Supabase requests)
			if (guildCount === 0) {
				console.log('[GEORGIAN CRYPTIC SCHEDULER] Idle (0 guilds configured)');
				return;
			}

			const now = Date.now();
			const cachedRolloverTarget = dailyCache?.nextRolloverLocalMs
				? dailyCache.nextRolloverLocalMs + ROLLOVER_BUFFER_MS
				: null;

			// Local memory check: if we already have today's puzzle, rollover hasn't arrived,
			// and no guild needs posting, sleep locally with 0 network requests.
			if (
				dailyCache?.puzzle?.id
				&& cachedRolloverTarget
				&& now < cachedRolloverTarget
				&& !hasPendingGuildsForDay(state, dailyCache.day)
			) {
				scheduleSchedulerTick(cachedRolloverTarget - now, 0);
				return;
			}

			const pastCachedRollover = Boolean(cachedRolloverTarget && now >= cachedRolloverTarget);
			const daily = await getDailyPuzzle({ force: pastCachedRollover || !dailyCache?.puzzle?.id });

			if (daily?.puzzle?.id) {
				const { postedCount, transientFailures, permanentFailures } = await postDailyToConfiguredGuilds(schedulerClient, daily);
				if (postedCount > 0 || transientFailures > 0 || permanentFailures > 0) {
					console.log(`[GEORGIAN CRYPTIC SCHEDULER] Day ${daily.day}: posted=${postedCount}, transientFailures=${transientFailures}, permanentFailures=${permanentFailures}`);
				}

				if (transientFailures > 0 && retryCount < TRANSIENT_BACKOFF_MS.length) {
					// Retries Discord post using cached puzzle (0 extra Supabase requests)
					scheduleSchedulerTick(TRANSIENT_BACKOFF_MS[retryCount], retryCount + 1);
					return;
				}
			}
			else if (retryCount < EMPTY_PUZZLE_BACKOFF_MS.length) {
				const backoff = EMPTY_PUZZLE_BACKOFF_MS[retryCount];
				console.log(`[GEORGIAN CRYPTIC SCHEDULER] No puzzle published yet for ${daily?.day || 'today'}, retrying in ${Math.round(backoff / 60000)}m`);
				scheduleSchedulerTick(backoff, retryCount + 1);
				return;
			}

			const rolloverTarget = daily?.nextRolloverLocalMs
				? daily.nextRolloverLocalMs + ROLLOVER_BUFFER_MS
				: null;

			if (rolloverTarget) {
				const untilRollover = rolloverTarget - Date.now();
				if (untilRollover > 0) {
					console.log(`[GEORGIAN CRYPTIC SCHEDULER] Armed (${guildCount} guild(s), day=${daily?.day}, rollover in ${Math.round(untilRollover / 60000)}m)`);
					scheduleSchedulerTick(untilRollover, 0);
					return;
				}
			}

			// Server returned a rollover time already in the past (clock/rollover lag)
			if (retryCount < EMPTY_PUZZLE_BACKOFF_MS.length) {
				scheduleSchedulerTick(EMPTY_PUZZLE_BACKOFF_MS[retryCount], retryCount + 1);
			}
			else {
				scheduleSchedulerTick(MAX_LOCAL_SLEEP_MS, 0);
			}
		}
		catch (err) {
			console.error('[GEORGIAN CRYPTIC SCHEDULER]', err.message);
			const backoff = TRANSIENT_BACKOFF_MS[Math.min(retryCount, TRANSIENT_BACKOFF_MS.length - 1)];
			scheduleSchedulerTick(backoff, retryCount + 1);
		}
		finally {
			checkInFlight = null;
		}
	})();

	return checkInFlight;
}

function startDailyScheduler(client) {
	schedulerClient = client;
	if (schedulerTimer) {
		clearTimeout(schedulerTimer);
		schedulerTimer = null;
	}
	void runSchedulerCheck(0);
}

module.exports = {
	SITE_URL,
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
	setGuildChannel,
	disableGuildChannel,
	getGuildConfig,
	postDailyToGuild,
	startDailyScheduler,
	friendlyError,
	formatGeorgianDate,
	parseGuessInput,
	formatPublicBoxes,
	formatPersonalBoxes,
};
