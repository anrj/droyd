const {
	http,
	COACHLESS_API,
	COACHLESS_CDN,
	DDRAGON_BASE,
	MERAKI_RATES_URL,
	ROLES,
	ROLE_BY_ID,
	TIERS_EMERALD_PLUS,
	TIERS_GOLD_PLUS,
	MERC_TREADS_ID,
	STEELCAPS_ID,
	SMITE_ID,
	TREE_COLORS,
	SHARD_NAMES,
	KAYN_FORMS,
} = require('./constants.js');

const METADATA_TTL_MS = 60 * 60 * 1000;
const MERAKI_TTL_MS = 12 * 60 * 60 * 1000;
const BUILD_CACHE_TTL_MS = 20 * 60 * 1000;
const MAIN_ROLE_TTL_MS = 60 * 60 * 1000;
const MAX_BUILD_CACHE = 50;

let metadataCache = null;
let metadataPromise = null;
let merakiRatesCache = null;
const buildCache = new Map();
const buildPromises = new Map();
const mainRoleCache = new Map();

function getBuildCache(key) {
	const cached = buildCache.get(key);
	if (!cached) return null;
	if (Date.now() - cached.createdAt >= BUILD_CACHE_TTL_MS) {
		buildCache.delete(key);
		return null;
	}
	return cached.data;
}

function setBuildCache(key, data) {
	if (buildCache.has(key)) {
		buildCache.delete(key);
	}
	else if (buildCache.size >= MAX_BUILD_CACHE) {
		const oldestKey = buildCache.keys().next().value;
		buildCache.delete(oldestKey);
	}
	buildCache.set(key, { createdAt: Date.now(), data });
}

function getCachedMainRole(key) {
	const entry = mainRoleCache.get(key);
	if (!entry) return null;
	if (Date.now() - entry.createdAt >= MAIN_ROLE_TTL_MS) {
		mainRoleCache.delete(key);
		return null;
	}
	return entry.roleId;
}

function setCachedMainRole(key, roleId) {
	mainRoleCache.set(key, { createdAt: Date.now(), roleId });
}

function normalizeSearch(str) {
	return String(str || '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

class RateLimitError extends Error {
	constructor(retryAfter) {
		const msg = retryAfter
			? `Coachless rate limit reached. Try again later (${retryAfter}).`
			: 'Coachless rate limit reached. Try again later.';
		super(msg);
		this.name = 'RateLimitError';
		this.status = 429;
	}
}

function swallowUnlessRateLimit(fallback) {
	return (err) => {
		if (err instanceof RateLimitError) throw err;
		return fallback;
	};
}

function handleRequestError(err) {
	if (err?.response?.status === 429) {
		throw new RateLimitError(err.response.headers?.['retry-after']);
	}
	throw err;
}

async function apiGet(url) {
	try {
		const res = await http.get(url);
		return res.data;
	}
	catch (err) {
		handleRequestError(err);
	}
}

async function apiPost(endpoint, body) {
	try {
		const res = await http.post(`${COACHLESS_API}${endpoint}`, body, {
			headers: { 'Content-Type': 'application/json' },
		});
		return res.data;
	}
	catch (err) {
		handleRequestError(err);
	}
}

async function getMetadata() {
	if (metadataCache && Date.now() - metadataCache.loadedAt < METADATA_TTL_MS) {
		return metadataCache;
	}
	if (metadataPromise) return metadataPromise;

	metadataPromise = (async () => {
		const [versions, patches, bundledItems] = await Promise.all([
			apiGet(`${DDRAGON_BASE}/api/versions.json`),
			apiGet(`${COACHLESS_API}/ChampionWinprob/GetPatches`),
			apiGet(`${COACHLESS_CDN}/item-base-v2/items-bundled.json`).catch(() => ({})),
		]);

		const ddVersion = versions[0];
		const ddBase = `${DDRAGON_BASE}/cdn/${ddVersion}/data/en_US`;

		const [champsResp, ddItemsResp, runesResp, spellsResp] = await Promise.all([
			apiGet(`${ddBase}/champion.json`),
			apiGet(`${ddBase}/item.json`),
			apiGet(`${ddBase}/runesReforged.json`),
			apiGet(`${ddBase}/summoner.json`),
		]);

		const champions = [];
		const championByValue = new Map();
		for (const [slug, info] of Object.entries(champsResp.data)) {
			const base = {
				id: Number(info.key),
				slug,
				name: info.name,
				form: null,
				value: slug.toLowerCase(),
				search: `${normalizeSearch(info.name)} ${normalizeSearch(slug)}`,
			};
			champions.push(base);
			championByValue.set(base.value, base);

			if (slug === 'Kayn') {
				for (const kf of KAYN_FORMS) {
					const entry = {
						id: base.id,
						slug: base.slug,
						name: kf.label,
						form: kf.form,
						value: `kayn:${kf.form}`,
						search: normalizeSearch(kf.search),
					};
					champions.push(entry);
					championByValue.set(entry.value, entry);
				}
			}
		}
		champions.sort((a, b) => a.name.localeCompare(b.name));

		const items = new Map();
		const usedByLegendaryCount = new Map();
		for (const [idStr, info] of Object.entries(ddItemsResp.data || {})) {
			items.set(Number(idStr), { id: Number(idStr), name: info.name, itemType: 0, buildComponents: [] });
		}
		for (const [idStr, info] of Object.entries(bundledItems || {})) {
			const id = Number(idStr);
			const buildComponents = info.BuildComponents || [];
			items.set(id, {
				id,
				name: info.Name || items.get(id)?.name || `Item ${idStr}`,
				goldCost: info.GoldCost || 0,
				itemType: info.ItemType || 0,
				buildComponents,
			});
			if (info.ItemType === 1) {
				for (const compId of buildComponents) {
					usedByLegendaryCount.set(compId, (usedByLegendaryCount.get(compId) || 0) + 1);
				}
			}
		}

		const runes = new Map();
		const keystoneToTree = new Map();
		for (const tree of runesResp) {
			runes.set(tree.id, { id: tree.id, name: tree.name, icon: tree.icon, isTree: true });
			tree.slots.forEach((slot, slotIndex) => {
				for (const r of slot.runes) {
					runes.set(r.id, { id: r.id, name: r.name, icon: r.icon, treeId: tree.id, row: slotIndex });
					if (slotIndex === 0) keystoneToTree.set(r.id, tree.id);
				}
			});
		}
		for (const [idStr, name] of Object.entries(SHARD_NAMES)) {
			runes.set(Number(idStr), { id: Number(idStr), name, isShard: true });
		}

		const spells = new Map();
		for (const info of Object.values(spellsResp.data || {})) {
			const id = Number(info.key);
			spells.set(id, { id, name: info.name, slug: info.id });
		}

		const latest = patches.length >= 2 && patches[patches.length - 1].matchCount < 2_000_000
			? patches[patches.length - 2]
			: patches[patches.length - 1];

		metadataCache = {
			loadedAt: Date.now(),
			ddVersion,
			patch: latest,
			champions,
			championByValue,
			items,
			usedByLegendaryCount,
			runes,
			keystoneToTree,
			spells,
		};
		return metadataCache;
	})();

	try {
		return await metadataPromise;
	}
	finally {
		metadataPromise = null;
	}
}

async function autocompleteChampions(query) {
	const meta = await getMetadata();
	const q = normalizeSearch(query);
	if (!q) {
		return meta.champions.slice(0, 25).map((c) => ({ name: c.name, value: c.value }));
	}
	const starts = [];
	const contains = [];
	for (const c of meta.champions) {
		if (c.search.startsWith(q) || normalizeSearch(c.name).startsWith(q)) {
			starts.push(c);
		}
		else if (c.search.includes(q)) {
			contains.push(c);
		}
	}
	return [...starts, ...contains].slice(0, 25).map((c) => ({ name: c.name, value: c.value }));
}

function autocompleteRoles(query, includeAuto = true) {
	const pool = includeAuto ? ROLES : ROLES.filter((r) => r.id !== 5);
	const q = normalizeSearch(query);
	if (!q) {
		return pool.map((r) => ({ name: r.label, value: r.key }));
	}
	const matched = pool.filter(
		(r) => normalizeSearch(r.label).includes(q) || r.aliases.some((a) => a.includes(q)),
	);
	return (matched.length ? matched : pool).map((r) => ({ name: r.label, value: r.key }));
}

async function getMerakiRates() {
	if (merakiRatesCache && Date.now() - merakiRatesCache.loadedAt < MERAKI_TTL_MS) {
		return merakiRatesCache.data;
	}
	const resp = await apiGet(MERAKI_RATES_URL).catch(() => null);
	if (!resp?.data) return merakiRatesCache?.data || null;
	merakiRatesCache = { loadedAt: Date.now(), data: resp.data };
	return resp.data;
}

async function pickRandomBuildTarget(laneInput = null) {
	const meta = await getMetadata();
	const baseChampions = meta.champions.filter((c) => c.form === null);
	const realRoles = ROLES.filter((r) => r.id !== 5);

	if (!laneInput) {
		const role = realRoles[Math.floor(Math.random() * realRoles.length)];
		const champion = baseChampions[Math.floor(Math.random() * baseChampions.length)];
		return { champion, role, isWildRandom: true };
	}

	const role = resolveRole(laneInput);
	if (!role || role.id === 5) {
		throw new Error(`Unknown lane "${laneInput}". Use Top, Jungle, Mid, ADC, or Support.`);
	}

	const rates = await getMerakiRates();
	let pool = [];
	if (rates && role.meraki) {
		const viableIds = new Set(
			Object.entries(rates)
				.filter(([, lanes]) => (lanes[role.meraki]?.playRate || 0) > 0)
				.map(([id]) => Number(id)),
		);
		pool = baseChampions.filter((c) => viableIds.has(c.id));
	}

	if (pool.length === 0) {
		pool = baseChampions;
	}

	const champion = pool[Math.floor(Math.random() * pool.length)];
	return { champion, role, isWildRandom: false };
}

async function resolveChampion(input) {
	const meta = await getMetadata();
	const raw = String(input || '').trim().toLowerCase();
	if (meta.championByValue.has(raw)) {
		return meta.championByValue.get(raw);
	}
	const norm = normalizeSearch(raw);
	if (!norm) return null;

	return (
		meta.champions.find((c) => normalizeSearch(c.name) === norm || normalizeSearch(c.slug) === norm)
		|| meta.champions.find((c) => normalizeSearch(c.name).startsWith(norm) || normalizeSearch(c.slug).startsWith(norm))
		|| meta.champions.find((c) => c.search.includes(norm))
		|| null
	);
}

function resolveRole(input) {
	if (!input) return ROLE_BY_ID.get(5);
	const norm = normalizeSearch(input);
	return (
		ROLES.find((r) => r.key === norm || normalizeSearch(r.label) === norm || r.aliases.includes(norm))
		|| ROLES.find((r) => normalizeSearch(r.label).startsWith(norm) || r.aliases.some((a) => a.startsWith(norm)))
		|| null
	);
}

function scoreLcb(wpa, occurrence, z = 1.96) {
	return wpa - z * (50 / Math.sqrt(Math.max(occurrence || 1, 1)));
}

function pickTopN(rows, { minShare = 0.05, exclude = new Set(), count = 1, idKey = 'itemId', z = 1.96 } = {}) {
	const valid = (rows || []).filter((r) => r && !exclude.has(r[idKey]) && (r.occurrence || 0) > 0);
	if (valid.length === 0) return [];

	const total = valid.reduce((acc, r) => acc + r.occurrence, 0);
	const filtered = valid.filter((r) => total === 0 || r.occurrence / total >= minShare);
	const pool = filtered.length > 0 ? filtered : valid;

	pool.sort((a, b) => scoreLcb(b.wpaOverall, b.occurrence, z) - scoreLcb(a.wpaOverall, a.occurrence, z));
	return pool.slice(0, count);
}

function makeCommonFilters(patch, champion, roleId, leagueTiers = TIERS_EMERALD_PLUS) {
	return {
		patch: { major: patch.major, patch: patch.patch, patchAdditions: 0 },
		championIds: [champion.id],
		matchupChampionIds: null,
		form: champion.form,
		leagueTiers,
		regions: null,
		role: roleId,
	};
}

async function queryItems(commonFilters, itemType, itemSlots, opts = {}) {
	return apiPost('/ChampionWinprob/GetGlobalItemStatistics', {
		commonFilters,
		itemType,
		itemSlots,
		loadFirstEpicPurchase: Boolean(opts.loadFirstEpicPurchase),
		includeSupportItems: Boolean(opts.includeSupportItems),
		firstPurchaseId: null,
		keystone: opts.keystone ?? null,
		starterId: opts.starterId ?? null,
		firstLegendaryId: opts.firstLegendaryId ?? null,
		secondLegendaryId: opts.secondLegendaryId ?? null,
	}).catch(swallowUnlessRateLimit([]));
}

async function queryItemsWithRelaxMeta(commonFilters, itemType, itemSlots, opts = {}) {
	const {
		keystone = null,
		starterId = null,
		firstLegendaryId = null,
		secondLegendaryId = null,
		includeSupportItems = false,
		loadFirstEpicPurchase = false,
		exclude = null,
	} = opts;
	const attempts = [
		[keystone, starterId, firstLegendaryId, secondLegendaryId],
		[keystone, null, firstLegendaryId, secondLegendaryId],
		[keystone, null, firstLegendaryId, null],
		[keystone, null, null, null],
		[null, null, null, null],
	];

	const seen = new Set();
	for (const [ks, st, l1, l2] of attempts) {
		const sig = `${ks}|${st}|${l1}|${l2}`;
		if (seen.has(sig)) continue;
		seen.add(sig);

		const rows = await queryItems(commonFilters, itemType, itemSlots, {
			keystone: ks,
			starterId: st,
			firstLegendaryId: l1,
			secondLegendaryId: l2,
			includeSupportItems,
			loadFirstEpicPurchase,
		});
		if (rows && rows.some((r) => !exclude || !exclude.has(r.itemId))) {
			return {
				rows,
				usedKeystone: ks !== null,
				usedStarter: st !== null,
				usedFirstLegendary: l1 !== null,
			};
		}
	}
	return {
		rows: [],
		usedKeystone: false,
		usedStarter: false,
		usedFirstLegendary: false,
	};
}

async function queryItemsWithRelax(commonFilters, itemType, itemSlots, opts = {}) {
	const { rows } = await queryItemsWithRelaxMeta(commonFilters, itemType, itemSlots, opts);
	return rows;
}

function selectEarlyItem(meta, firstBackRows, starterId, leg1Id, leg2Id) {
	if (!firstBackRows || firstBackRows.length === 0) return null;
	const total = firstBackRows.reduce((acc, r) => acc + (r.occurrence || 0), 0);
	if (total === 0) return null;

	const leg1Comps = new Set(meta.items.get(leg1Id)?.buildComponents || []);
	const leg2Comps = new Set(meta.items.get(leg2Id)?.buildComponents || []);

	const candidates = firstBackRows.filter((r) => {
		if (!r || r.itemId === starterId || (r.occurrence || 0) <= 0) return false;
		const info = meta.items.get(r.itemId);
		if (!info) return false;
		const isStarterOrConsumable = info.itemType === 6 || info.itemType === 7;
		const isUniqueSlot2Comp =
			info.itemType === 4
			&& leg2Comps.has(r.itemId)
			&& !leg1Comps.has(r.itemId)
			&& (meta.usedByLegendaryCount.get(r.itemId) || 0) <= 5;
		if (!isStarterOrConsumable && !isUniqueSlot2Comp) return false;
		return r.occurrence / total >= 0.08 && r.wpaOverall >= 0.35;
	});

	if (candidates.length === 0) return null;
	candidates.sort((a, b) => scoreLcb(b.wpaOverall, b.occurrence, 1.4) - scoreLcb(a.wpaOverall, a.occurrence, 1.4));
	return candidates[0];
}

function getTreeForKeystone(meta, keystoneId) {
	if (meta.keystoneToTree.has(keystoneId)) return meta.keystoneToTree.get(keystoneId);
	if (keystoneId === 9923) return 8100;
	if (keystoneId === 8992) return 8200;
	return Math.floor(keystoneId / 100) * 100;
}

async function fetchRunesForKeystone(meta, commonFilters, keystoneRow, fallbackFilters) {
	const keystoneId = keystoneRow.rune;
	const primaryTree = getTreeForKeystone(meta, keystoneId);

	const [secCounts, mainRows, shardsData] = await Promise.all([
		apiPost('/Rune/GetSecondaryTreePlaycount', { commonFilters, tree: primaryTree, keystone: keystoneId }).catch(swallowUnlessRateLimit([])),
		apiPost('/Rune/GetRunesForKeystoneAndTree', { commonFilters, keystone: keystoneId, mainTree: primaryTree, treeToLoad: primaryTree }).catch(swallowUnlessRateLimit({})),
		apiPost('/Rune/GetShardsForKeystoneAndTree', { commonFilters, keystone: keystoneId }).catch(swallowUnlessRateLimit({})),
	]);

	const validSecTrees = (secCounts || []).filter((s) => s.tree !== primaryTree && s.occurrence > 0);
	validSecTrees.sort((a, b) => b.occurrence - a.occurrence);
	const secondaryTree = validSecTrees[0]?.tree ?? (primaryTree === 8200 ? 8300 : 8200);

	let secRows = await apiPost('/Rune/GetRunesForKeystoneAndTree', {
		commonFilters,
		keystone: keystoneId,
		mainTree: primaryTree,
		treeToLoad: secondaryTree,
	}).catch(swallowUnlessRateLimit({}));

	let finalMain = mainRows || {};
	let finalShards = shardsData || {};
	const hasMissingMain = !finalMain.rowOnes?.length || !finalMain.rowTwos?.length || !finalMain.rowThrees?.length;
	const hasMissingSec = [secRows?.rowOnes?.length, secRows?.rowTwos?.length, secRows?.rowThrees?.length].filter(Boolean).length < 2;
	const hasMissingShards = !finalShards.offense?.length || !finalShards.flex?.length || !finalShards.defense?.length;

	if (fallbackFilters && (hasMissingMain || hasMissingSec || hasMissingShards)) {
		const [fbMain, fbSec, fbShards] = await Promise.all([
			hasMissingMain
				? apiPost('/Rune/GetRunesForKeystoneAndTree', { commonFilters: fallbackFilters, keystone: keystoneId, mainTree: primaryTree, treeToLoad: primaryTree }).catch(swallowUnlessRateLimit({}))
				: Promise.resolve(null),
			hasMissingSec
				? apiPost('/Rune/GetRunesForKeystoneAndTree', { commonFilters: fallbackFilters, keystone: keystoneId, mainTree: primaryTree, treeToLoad: secondaryTree }).catch(swallowUnlessRateLimit({}))
				: Promise.resolve(null),
			hasMissingShards
				? apiPost('/Rune/GetShardsForKeystoneAndTree', { commonFilters: fallbackFilters, keystone: keystoneId }).catch(swallowUnlessRateLimit({}))
				: Promise.resolve(null),
		]);

		if (fbMain) {
			finalMain = {
				rowOnes: finalMain.rowOnes?.length ? finalMain.rowOnes : fbMain.rowOnes || [],
				rowTwos: finalMain.rowTwos?.length ? finalMain.rowTwos : fbMain.rowTwos || [],
				rowThrees: finalMain.rowThrees?.length ? finalMain.rowThrees : fbMain.rowThrees || [],
			};
		}
		if (fbSec) {
			secRows = {
				rowOnes: secRows?.rowOnes?.length ? secRows.rowOnes : fbSec.rowOnes || [],
				rowTwos: secRows?.rowTwos?.length ? secRows.rowTwos : fbSec.rowTwos || [],
				rowThrees: secRows?.rowThrees?.length ? secRows.rowThrees : fbSec.rowThrees || [],
			};
		}
		if (fbShards) {
			finalShards = {
				offense: finalShards.offense?.length ? finalShards.offense : fbShards.offense || [],
				flex: finalShards.flex?.length ? finalShards.flex : fbShards.flex || [],
				defense: finalShards.defense?.length ? finalShards.defense : fbShards.defense || [],
			};
		}
	}

	const pickRune = (rows) => pickTopN(rows, { minShare: 0.05, idKey: 'rune', count: 1 })[0] || null;

	const primaryRunes = [
		pickRune(finalMain.rowOnes),
		pickRune(finalMain.rowTwos),
		pickRune(finalMain.rowThrees),
	];

	const secCandidates = [
		pickRune(secRows?.rowOnes),
		pickRune(secRows?.rowTwos),
		pickRune(secRows?.rowThrees),
	].filter(Boolean);
	secCandidates.sort((a, b) => scoreLcb(b.wpaOverall, b.occurrence) - scoreLcb(a.wpaOverall, a.occurrence));
	const secondaryRunes = secCandidates.slice(0, 2);

	const shards = [
		pickRune(finalShards.offense),
		pickRune(finalShards.flex),
		pickRune(finalShards.defense),
	];

	const toRuneObj = (row) => {
		if (!row) return null;
		const info = meta.runes.get(row.rune);
		return {
			id: row.rune,
			name: info?.name || `Rune ${row.rune}`,
			wpa: row.wpaOverall,
			occurrence: row.occurrence,
		};
	};

	return {
		primaryTree: { id: primaryTree, name: TREE_COLORS[primaryTree]?.name || meta.runes.get(primaryTree)?.name || 'Primary' },
		secondaryTree: { id: secondaryTree, name: TREE_COLORS[secondaryTree]?.name || meta.runes.get(secondaryTree)?.name || 'Secondary' },
		keystone: toRuneObj(keystoneRow),
		primaryRunes: primaryRunes.map(toRuneObj),
		secondaryRunes: secondaryRunes.map(toRuneObj),
		shards: shards.map(toRuneObj),
	};
}

function selectBoots(meta, bootsRows) {
	const top = pickTopN(bootsRows, { minShare: 0.05, count: 1 })[0];
	if (!top) return [];

	const total = (bootsRows || []).reduce((acc, r) => acc + (r.occurrence || 0), 0);
	const byId = new Map((bootsRows || []).map((r) => [r.itemId, r]));

	const makeBoot = (id, tag = null) => {
		const row = byId.get(id);
		return {
			id,
			name: meta.items.get(id)?.name || `Item ${id}`,
			wpa: row ? row.wpaOverall : null,
			occurrence: row ? row.occurrence : 0,
			tag,
		};
	};

	if (top.itemId === MERC_TREADS_ID || top.itemId === STEELCAPS_ID) {
		return [
			makeBoot(MERC_TREADS_ID, 'vs AP/CC'),
			makeBoot(STEELCAPS_ID, 'vs AD'),
		];
	}

	const result = [makeBoot(top.itemId, null)];
	const merc = byId.get(MERC_TREADS_ID);
	const steel = byId.get(STEELCAPS_ID);
	const hasViableDef =
		(merc && total > 0 && merc.occurrence / total >= 0.03)
		|| (steel && total > 0 && steel.occurrence / total >= 0.03);

	if (hasViableDef) {
		result.push(makeBoot(MERC_TREADS_ID, 'vs AP/CC'));
		result.push(makeBoot(STEELCAPS_ID, 'vs AD'));
	}

	return result;
}

async function fetchSpells(meta, commonFilters, roleId) {
	if (roleId === 1) {
		const paired = await apiPost('/ChampionWinprob/GetGlobalSummonerSpellStatistics', {
			commonFilters,
			pairedSpell: SMITE_ID,
		}).catch(swallowUnlessRateLimit([]));
		const second = pickTopN(paired, { minShare: 0.05, exclude: new Set([SMITE_ID]), idKey: 'summonerSpell', count: 1 })[0];
		return [SMITE_ID, second?.summonerSpell ?? 4].map((id) => ({
			id,
			name: meta.spells.get(id)?.name || `Spell ${id}`,
		}));
	}

	const base = await apiPost('/ChampionWinprob/GetGlobalSummonerSpellStatistics', {
		commonFilters,
		pairedSpell: null,
	}).catch(swallowUnlessRateLimit([]));
	if (!base || base.length === 0) return [];

	const sortedByOcc = [...base].sort((a, b) => b.occurrence - a.occurrence);
	const firstId = sortedByOcc[0].summonerSpell;

	const paired = await apiPost('/ChampionWinprob/GetGlobalSummonerSpellStatistics', {
		commonFilters,
		pairedSpell: firstId,
	}).catch(swallowUnlessRateLimit([]));
	const second = pickTopN(paired, { minShare: 0.05, exclude: new Set([firstId]), idKey: 'summonerSpell', count: 1 })[0]
		|| sortedByOcc.find((s) => s.summonerSpell !== firstId);

	const ids = second ? [firstId, second.summonerSpell] : [firstId];
	return ids.map((id) => ({ id, name: meta.spells.get(id)?.name || `Spell ${id}` }));
}

async function fetchBuild(championInput, roleInput = 'all', options = {}) {
	const meta = await getMetadata();
	const champion = typeof championInput === 'object' && championInput?.id
		? championInput
		: await resolveChampion(championInput);
	if (!champion) {
		throw new Error(`Unknown champion "${championInput}".`);
	}
	const requestedRole = typeof roleInput === 'object' && roleInput?.id !== undefined
		? roleInput
		: resolveRole(roleInput);
	if (!requestedRole) {
		throw new Error(`Unknown lane "${roleInput}". Use Top, Jungle, Mid, ADC, Support, or Auto.`);
	}

	const fallbackItemsToAllRoles = Boolean(options.fallbackItemsToAllRoles);
	const fallbackFlag = fallbackItemsToAllRoles ? 1 : 0;
	const makeCacheKey = (rId) => `${champion.value}|${rId}|${meta.patch.label}|${fallbackFlag}`;
	const requestedCacheKey = makeCacheKey(requestedRole.id);

	const cachedRequested = getBuildCache(requestedCacheKey);
	if (cachedRequested) return cachedRequested;

	let roleId = requestedRole.id;
	const mainRoleKey = `${champion.value}|${meta.patch.label}`;
	if (roleId === 5) {
		const cachedMainRole = getCachedMainRole(mainRoleKey);
		if (cachedMainRole !== null) {
			roleId = cachedMainRole;
			const cachedResolved = getBuildCache(makeCacheKey(roleId));
			if (cachedResolved) {
				setBuildCache(requestedCacheKey, cachedResolved);
				return cachedResolved;
			}
		}
	}

	const dedupeKey = roleId !== 5 ? makeCacheKey(roleId) : requestedCacheKey;
	if (buildPromises.has(dedupeKey)) {
		return buildPromises.get(dedupeKey);
	}

	const pending = (async () => {
		if (roleId === 5) {
			const probe = await apiPost('/ChampionWinprob/GetRecommendedBuilds', {
				commonFilters: makeCommonFilters(meta.patch, champion, 5, TIERS_EMERALD_PLUS),
			}).catch(swallowUnlessRateLimit(null));
			if (probe && probe.role !== undefined && probe.role !== 5) {
				roleId = probe.role;
				setCachedMainRole(mainRoleKey, roleId);
				const cachedResolved = getBuildCache(makeCacheKey(roleId));
				if (cachedResolved) {
					setBuildCache(requestedCacheKey, cachedResolved);
					return cachedResolved;
				}
			}
		}

		const role = ROLE_BY_ID.get(roleId) || requestedRole;
		const notes = [];
		let tierLabel = 'Emerald+';
		let activeTiers = TIERS_EMERALD_PLUS;
		let commonFilters = makeCommonFilters(meta.patch, champion, roleId, activeTiers);

		let keystones = await apiPost('/Rune/GetKeystoneData', { commonFilters }).catch(swallowUnlessRateLimit([]));
		let runeFilters = commonFilters;

		if (!keystones || keystones.length === 0) {
			activeTiers = TIERS_GOLD_PLUS;
			tierLabel = 'Gold+';
			commonFilters = makeCommonFilters(meta.patch, champion, roleId, activeTiers);
			runeFilters = commonFilters;
			keystones = await apiPost('/Rune/GetKeystoneData', { commonFilters }).catch(swallowUnlessRateLimit([]));
			if (keystones && keystones.length > 0) {
				notes.push('Low Emerald+ sample — widened to Gold+');
			}
		}

		if (!keystones || keystones.length === 0) {
			const allRoleFilters = makeCommonFilters(meta.patch, champion, 5, TIERS_GOLD_PLUS);
			keystones = await apiPost('/Rune/GetKeystoneData', { commonFilters: allRoleFilters }).catch(swallowUnlessRateLimit([]));
			runeFilters = allRoleFilters;
			if (keystones && keystones.length > 0) {
				notes.push(`No rune data for ${champion.name} ${role.label} — runes from All Roles`);
			}
		}

		const bestKeystone = pickTopN(keystones, { minShare: 0.1, idKey: 'rune', count: 1 })[0] || null;
		const ksId = bestKeystone?.rune ?? null;

		const goldFallbackFilters = activeTiers === TIERS_EMERALD_PLUS
			? makeCommonFilters(meta.patch, champion, runeFilters.role, TIERS_GOLD_PLUS)
			: null;

		const isSupport = roleId === 4;

		const fetchItemChain = async () => {
			const starterRows = await queryItemsWithRelax(commonFilters, 6, null, { keystone: ksId });
			const starterRow = pickTopN(starterRows, { minShare: 0.1, count: 1 })[0] || null;
			const starterId = starterRow?.itemId ?? null;

			const pickedIds = new Set();
			let itemFilters = commonFilters;
			let [bootsRows, slot1Res, firstBackRows] = await Promise.all([
				queryItemsWithRelax(itemFilters, 2, null, { keystone: ksId, starterId }),
				isSupport
					? queryItemsWithRelaxMeta(itemFilters, 3, null, { keystone: ksId, starterId, includeSupportItems: true })
					: queryItemsWithRelaxMeta(itemFilters, 1, [1], { keystone: ksId, starterId, includeSupportItems: true }),
				queryItemsWithRelax(itemFilters, 4, null, { keystone: ksId, starterId, loadFirstEpicPurchase: true }),
			]);
			let slot1Rows = slot1Res.rows;

			if (fallbackItemsToAllRoles && slot1Rows.length === 0 && roleId !== 5) {
				itemFilters = makeCommonFilters(meta.patch, champion, 5, TIERS_GOLD_PLUS);
				[bootsRows, slot1Res, firstBackRows] = await Promise.all([
					bootsRows.length ? Promise.resolve(bootsRows) : queryItemsWithRelax(itemFilters, 2, null, { keystone: ksId }),
					queryItemsWithRelaxMeta(itemFilters, 1, [1], { keystone: ksId, includeSupportItems: true }),
					firstBackRows.length ? Promise.resolve(firstBackRows) : queryItemsWithRelax(itemFilters, 4, null, { keystone: ksId, loadFirstEpicPurchase: true }),
				]);
				slot1Rows = slot1Res.rows;
				if (slot1Rows.length > 0) {
					notes.push(`No ${role.label} item data — items from All Roles`);
				}
			}

			const boots = selectBoots(meta, bootsRows);
			const slot1Row = pickTopN(slot1Rows, { minShare: isSupport ? 0.08 : 0.05, count: 1 })[0] || null;
			const l1Id = slot1Row?.itemId ?? null;
			if (l1Id) pickedIds.add(l1Id);

			let effKsId = slot1Rows.length > 0 && !slot1Res.usedKeystone ? null : ksId;
			let effStarterId = (slot1Rows.length > 0 && !slot1Res.usedStarter) || itemFilters !== commonFilters
				? null
				: starterId;

			const slot2Res = await queryItemsWithRelaxMeta(itemFilters, 1, [2], {
				keystone: effKsId,
				starterId: effStarterId,
				firstLegendaryId: l1Id,
				exclude: pickedIds,
			});
			const slot2Rows = slot2Res.rows;
			const slot2Row = pickTopN(slot2Rows, { minShare: 0.05, exclude: pickedIds, count: 1 })[0] || null;
			const l2Id = slot2Row?.itemId ?? null;
			if (l2Id) pickedIds.add(l2Id);

			if (slot2Rows.length > 0) {
				if (!slot2Res.usedKeystone) effKsId = null;
				if (!slot2Res.usedStarter) effStarterId = null;
			}
			const effL1Id = slot2Rows.length > 0 && !slot2Res.usedFirstLegendary ? null : l1Id;

			const [slot3Rows, slot4Rows] = await Promise.all([
				queryItemsWithRelax(itemFilters, 1, [3], {
					keystone: effKsId,
					starterId: effStarterId,
					firstLegendaryId: effL1Id,
					secondLegendaryId: l2Id,
					exclude: pickedIds,
				}),
				queryItemsWithRelax(itemFilters, 1, [4, 5, 6], {
					keystone: effKsId,
					starterId: effStarterId,
					firstLegendaryId: effL1Id,
					secondLegendaryId: l2Id,
					exclude: pickedIds,
				}),
			]);

			const slot3Picks = pickTopN(slot3Rows, { minShare: 0.03, exclude: pickedIds, count: 2 });
			if (slot3Picks[0]) pickedIds.add(slot3Picks[0].itemId);
			const slot4Picks = pickTopN(slot4Rows, { minShare: 0.03, exclude: pickedIds, count: 2, z: 1.4 });

			return {
				itemFilters,
				starterRow,
				starterId,
				boots,
				firstBackRows,
				slot1Row,
				slot2Row,
				l1Id,
				l2Id,
				slot3Picks,
				slot4Picks,
			};
		};

		const [runesData, spells, itemChain] = await Promise.all([
			bestKeystone ? fetchRunesForKeystone(meta, runeFilters, bestKeystone, goldFallbackFilters) : Promise.resolve(null),
			fetchSpells(meta, commonFilters, roleId),
			fetchItemChain(),
		]);

		const {
			itemFilters,
			starterRow,
			starterId,
			boots,
			firstBackRows,
			slot1Row,
			slot2Row,
			l1Id,
			l2Id,
			slot3Picks,
			slot4Picks,
		} = itemChain;

		const mapItem = (row) => {
			if (!row) return null;
			return {
				id: row.itemId,
				name: meta.items.get(row.itemId)?.name || `Item ${row.itemId}`,
				wpa: row.wpaOverall,
				occurrence: row.occurrence,
			};
		};

		const usingAllRoleFallbackItems = itemFilters !== commonFilters;
		const useSupportLayout = isSupport && !usingAllRoleFallbackItems;
		const leg1ForEarly = useSupportLayout ? l2Id : l1Id;
		const leg2ForEarly = useSupportLayout ? slot3Picks[0]?.itemId ?? null : l2Id;
		const earlyRow = selectEarlyItem(meta, firstBackRows, starterId, leg1ForEarly, leg2ForEarly);

		const steps = [];
		if (starterRow) {
			steps.push({
				label: earlyRow ? 'START + EARLY' : 'START',
				primary: mapItem(starterRow),
				alt: mapItem(earlyRow),
				altJoin: '+',
			});
		}
		if (useSupportLayout) {
			if (slot1Row) steps.push({ label: 'QUEST', primary: mapItem(slot1Row), alt: null });
			if (slot2Row) steps.push({ label: '1ST', primary: mapItem(slot2Row), alt: null });
			if (slot3Picks.length) steps.push({ label: '2ND', primary: mapItem(slot3Picks[0]), alt: mapItem(slot3Picks[1]), altJoin: '/' });
			if (slot4Picks.length) steps.push({ label: '3RD+', primary: mapItem(slot4Picks[0]), alt: mapItem(slot4Picks[1]), altJoin: '/' });
		}
		else {
			if (slot1Row) steps.push({ label: '1ST', primary: mapItem(slot1Row), alt: null });
			if (slot2Row) steps.push({ label: '2ND', primary: mapItem(slot2Row), alt: null });
			if (slot3Picks.length) steps.push({ label: '3RD', primary: mapItem(slot3Picks[0]), alt: mapItem(slot3Picks[1]), altJoin: '/' });
			if (slot4Picks.length) steps.push({ label: '4TH+', primary: mapItem(slot4Picks[0]), alt: mapItem(slot4Picks[1]), altJoin: '/' });
		}

		const urlParams = new URLSearchParams();
		if (role.id !== 5) urlParams.set('role', role.key);
		if (champion.form === 1) urlParams.set('form', 'rhaast');
		if (champion.form === 3) urlParams.set('form', 'shadow');
		const qs = urlParams.toString();
		const coachlessUrl = `https://coachless.gg/builds/${champion.slug.toLowerCase()}${qs ? `?${qs}` : ''}`;

		const result = {
			champion,
			role,
			patch: meta.patch.label,
			ddVersion: meta.ddVersion,
			tierLabel,
			notes,
			coachlessUrl,
			championIconUrl: `${DDRAGON_BASE}/cdn/${meta.ddVersion}/img/champion/${champion.slug}.png`,
			runes: runesData,
			spells,
			boots,
			steps,
		};

		setBuildCache(requestedCacheKey, result);
		const resolvedCacheKey = makeCacheKey(role.id);
		if (resolvedCacheKey !== requestedCacheKey) {
			setBuildCache(resolvedCacheKey, result);
		}
		return result;
	})();

	buildPromises.set(dedupeKey, pending);
	try {
		return await pending;
	}
	finally {
		buildPromises.delete(dedupeKey);
	}
}

module.exports = {
	getMetadata,
	autocompleteChampions,
	autocompleteRoles,
	resolveChampion,
	resolveRole,
	pickRandomBuildTarget,
	fetchBuild,
};
