const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const {
	http,
	COACHLESS_CDN,
	DDRAGON_BASE,
	RUNES_ASSETS_DIR,
	ITEM_CACHE_DIR,
	SPELL_CACHE_DIR,
	TREE_COLORS,
	SHARD_ICON_URLS,
} = require('./constants.js');
const { getMetadata, fetchBuild, pickRandomBuildTarget } = require('./wpa.js');

sharp.cache({ memory: 25, files: 0, items: 25 });

const FONT_STACK = "'Noto Sans', 'Liberation Sans', 'SF Pro Text', 'Helvetica Neue', 'DejaVu Sans', sans-serif";
const SCALE = 2;
const CARD_CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_CARD_CACHE = 20;
const cardCache = new Map();

function getCachedCard(key) {
	const entry = cardCache.get(key);
	if (!entry) return null;
	if (Date.now() - entry.createdAt >= CARD_CACHE_TTL_MS) {
		cardCache.delete(key);
		return null;
	}
	return entry.buffer;
}

function setCachedCard(key, buffer) {
	if (cardCache.size >= MAX_CARD_CACHE) {
		const oldestKey = cardCache.keys().next().value;
		cardCache.delete(oldestKey);
	}
	cardCache.set(key, { createdAt: Date.now(), buffer });
}

async function downloadToPng(urls, destPath, maxDim = 128) {
	for (const url of urls) {
		try {
			const res = await http.get(url, { responseType: 'arraybuffer' });
			let img = sharp(Buffer.from(res.data));
			const m = await img.metadata();
			if (m.width > maxDim || m.height > maxDim) {
				img = img.resize(maxDim, maxDim, { fit: 'inside' });
			}
			const buf = await img.png({ compressionLevel: 9 }).toBuffer();
			fs.writeFileSync(destPath, buf);
			return buf;
		}
		catch {
			// continue to fallback URL
		}
	}
	return null;
}

async function getRuneIconBuffer(meta, runeId) {
	const localPath = path.join(RUNES_ASSETS_DIR, `${runeId}.png`);
	if (fs.existsSync(localPath)) {
		return fs.readFileSync(localPath);
	}
	const urls = [];
	if (SHARD_ICON_URLS[runeId]) {
		urls.push(SHARD_ICON_URLS[runeId]);
	}
	const info = meta.runes.get(runeId);
	if (info?.icon) {
		urls.push(`${DDRAGON_BASE}/cdn/img/${info.icon}`);
		urls.push(`${COACHLESS_CDN}/static-files/${meta.ddVersion}/img/${info.icon.replace(/\.png$/, '.webp')}`);
	}
	return downloadToPng(urls, localPath, 128);
}

async function getItemIconBuffer(meta, itemId) {
	const localPath = path.join(ITEM_CACHE_DIR, `${itemId}.png`);
	if (fs.existsSync(localPath)) {
		return fs.readFileSync(localPath);
	}
	const patchVer = `${meta.patch.major}.${meta.patch.patch}.1`;
	const urls = [
		`${COACHLESS_CDN}/static-files/${meta.ddVersion}/${meta.ddVersion}/img/item/${itemId}.webp`,
		`${COACHLESS_CDN}/static-files/${patchVer}/${patchVer}/img/item/${itemId}.webp`,
		`${DDRAGON_BASE}/cdn/${meta.ddVersion}/img/item/${itemId}.png`,
	];
	return downloadToPng(urls, localPath, 96);
}

async function getSpellIconBuffer(meta, spellId) {
	const localPath = path.join(SPELL_CACHE_DIR, `${spellId}.png`);
	if (fs.existsSync(localPath)) {
		return fs.readFileSync(localPath);
	}
	const slug = meta.spells.get(spellId)?.slug;
	if (!slug) return null;
	const urls = [
		`${DDRAGON_BASE}/cdn/${meta.ddVersion}/img/spell/${slug}.png`,
		`${COACHLESS_CDN}/static-files/${meta.ddVersion}/${meta.ddVersion}/img/spell/${slug}.webp`,
	];
	return downloadToPng(urls, localPath, 96);
}

function getKeystoneAssetPath(keystoneId) {
	if (!keystoneId) return null;
	const p = path.join(RUNES_ASSETS_DIR, `${keystoneId}.png`);
	return fs.existsSync(p) ? p : null;
}

function escapeXml(str) {
	return String(str || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

async function roundedIcon(buf, size, radius) {
	const mask = Buffer.from(
		`<svg width="${size}" height="${size}"><rect x="0" y="0" width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
	);
	return sharp(buf)
		.resize(size, size, { fit: 'cover' })
		.composite([{ input: mask, blend: 'dest-in' }])
		.png()
		.toBuffer();
}

async function containedIcon(buf, size) {
	return sharp(buf)
		.resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
		.png()
		.toBuffer();
}

function fmtWpa(wpa) {
	if (wpa === null || wpa === undefined) return '';
	const rounded = Math.round(wpa * 10) / 10;
	const clean = Object.is(rounded, -0) ? 0 : rounded;
	return `${clean >= 0 ? '+' : ''}${clean.toFixed(1)}`;
}

function wpaColor(wpa) {
	if (wpa === null || wpa === undefined) return '#949ba4';
	const rounded = Math.round(wpa * 10) / 10;
	return rounded >= 0 || Object.is(rounded, -0) ? '#57c785' : '#e06c75';
}

async function renderBuildCard(build) {
	const meta = await getMetadata();
	const s = (v) => Math.round(v * SCALE);

	const W = 580;
	const PAD = 8;
	const GAP = 8;
	const TOP_Y = PAD;
	const TOP_H = 132;
	const RUNES_W = 324;
	const RIGHT_X = PAD + RUNES_W + GAP;
	const RIGHT_W = W - PAD * 2 - RUNES_W - GAP;
	const BOT_Y = TOP_Y + TOP_H + GAP;
	const BOT_H = 112;
	const H = BOT_Y + BOT_H + PAD;

	const primaryColor = TREE_COLORS[build.runes?.primaryTree?.id]?.hex || '#c89b3c';
	const secondaryColor = TREE_COLORS[build.runes?.secondaryTree?.id]?.hex || '#6d7278';

	const svgParts = [
		`<rect x="0" y="0" width="${W}" height="${H}" rx="12" fill="#18191c"/>`,
		`<rect x="${PAD}" y="${TOP_Y}" width="${RUNES_W}" height="${TOP_H}" rx="8" fill="#202225" stroke="#2f3136" stroke-width="1"/>`,
		`<rect x="${RIGHT_X}" y="${TOP_Y}" width="${RIGHT_W}" height="${TOP_H}" rx="8" fill="#202225" stroke="#2f3136" stroke-width="1"/>`,
		`<rect x="${PAD}" y="${BOT_Y}" width="${W - PAD * 2}" height="${BOT_H}" rx="8" fill="#202225" stroke="#2f3136" stroke-width="1"/>`,
	];
	const composites = [];

	if (build.runes) {
		const { primaryTree, secondaryTree, keystone, primaryRunes, secondaryRunes, shards } = build.runes;
		const runeIds = [
			primaryTree.id,
			keystone?.id,
			...primaryRunes.map((r) => r?.id),
			secondaryTree.id,
			...secondaryRunes.map((r) => r?.id),
			...shards.map((sh) => sh?.id),
		].filter(Boolean);

		const runeBufMap = new Map();
		await Promise.all(
			[...new Set(runeIds)].map(async (id) => {
				const buf = await getRuneIconBuffer(meta, id);
				if (buf) runeBufMap.set(id, buf);
			}),
		);

		const r1Cy = TOP_Y + 39;
		const pTreeX = PAD + 24;
		if (runeBufMap.has(primaryTree.id)) {
			const icon = await containedIcon(runeBufMap.get(primaryTree.id), s(28));
			composites.push({ input: icon, left: s(pTreeX - 14), top: s(r1Cy - 14) });
		}

		const ksCx = PAD + 78;
		svgParts.push(`<circle cx="${ksCx}" cy="${r1Cy}" r="31" fill="#18191c" stroke="${primaryColor}" stroke-width="2"/>`);
		if (keystone && runeBufMap.has(keystone.id)) {
			const icon = await containedIcon(runeBufMap.get(keystone.id), s(58));
			composites.push({ input: icon, left: s(ksCx - 29), top: s(r1Cy - 29) });
		}

		svgParts.push(`<line x1="${PAD + 123}" y1="${r1Cy - 20}" x2="${PAD + 123}" y2="${r1Cy + 20}" stroke="#2f3136" stroke-width="1"/>`);

		for (let i = 0; i < 3; i++) {
			const r = primaryRunes[i];
			const cx = PAD + 160 + i * 62;
			svgParts.push(`<circle cx="${cx}" cy="${r1Cy}" r="25" fill="#18191c" stroke="${r ? primaryColor : '#36393f'}" stroke-opacity="${r ? '0.55' : '1'}" stroke-width="1.4"/>`);
			if (r && runeBufMap.has(r.id)) {
				const icon = await roundedIcon(runeBufMap.get(r.id), s(44), s(22));
				composites.push({ input: icon, left: s(cx - 22), top: s(r1Cy - 22) });
			}
		}

		const r2Cy = TOP_Y + 99;
		if (runeBufMap.has(secondaryTree.id)) {
			const icon = await containedIcon(runeBufMap.get(secondaryTree.id), s(26));
			composites.push({ input: icon, left: s(pTreeX - 13), top: s(r2Cy - 13) });
		}

		for (let i = 0; i < 2; i++) {
			const r = secondaryRunes[i];
			const cx = PAD + 78 + i * 54;
			svgParts.push(`<circle cx="${cx}" cy="${r2Cy}" r="22" fill="#18191c" stroke="${r ? secondaryColor : '#36393f'}" stroke-opacity="${r ? '0.6' : '1'}" stroke-width="1.4"/>`);
			if (r && runeBufMap.has(r.id)) {
				const icon = await roundedIcon(runeBufMap.get(r.id), s(38), s(19));
				composites.push({ input: icon, left: s(cx - 19), top: s(r2Cy - 19) });
			}
		}

		svgParts.push(`<line x1="${PAD + 168}" y1="${r2Cy - 15}" x2="${PAD + 168}" y2="${r2Cy + 15}" stroke="#2f3136" stroke-width="1"/>`);

		for (let i = 0; i < 3; i++) {
			const sh = shards[i];
			const cx = PAD + 199 + i * 44;
			svgParts.push(`<circle cx="${cx}" cy="${r2Cy}" r="17" fill="#18191c" stroke="#36393f" stroke-width="1.2"/>`);
			if (sh && runeBufMap.has(sh.id)) {
				const icon = await containedIcon(runeBufMap.get(sh.id), s(24));
				composites.push({ input: icon, left: s(cx - 12), top: s(r2Cy - 12) });
			}
		}
	}
	else {
		svgParts.push(
			`<text x="${PAD + Math.round(RUNES_W / 2)}" y="${TOP_Y + 70}" text-anchor="middle" fill="#949ba4" font-family="${FONT_STACK}" font-size="13">No rune data</text>`,
		);
	}

	const spellBufs = await Promise.all((build.spells || []).slice(0, 2).map((sp) => getSpellIconBuffer(meta, sp.id)));
	const spellX = RIGHT_X + 12;
	for (let i = 0; i < spellBufs.length; i++) {
		const sy = TOP_Y + 12 + i * 58;
		svgParts.push(`<rect x="${spellX - 1}" y="${sy - 1}" width="52" height="52" rx="8" fill="#18191c" stroke="#36393f" stroke-width="1"/>`);
		if (spellBufs[i]) {
			composites.push({ input: await roundedIcon(spellBufs[i], s(50), s(7)), left: s(spellX), top: s(sy) });
		}
	}

	const divX = RIGHT_X + 74;
	svgParts.push(
		`<line x1="${divX}" y1="${TOP_Y + 14}" x2="${divX}" y2="${TOP_Y + TOP_H - 14}" stroke="#2f3136" stroke-width="1"/>`,
	);

	const bootsAreaX = divX + 8;
	const bootsAreaW = RIGHT_X + RIGHT_W - 8 - bootsAreaX;
	const bootBufs = await Promise.all((build.boots || []).map((b) => getItemIconBuffer(meta, b.id)));

	if (build.boots.length === 1) {
		const bSize = 68;
		const bx = bootsAreaX + Math.round((bootsAreaW - bSize) / 2);
		const by = TOP_Y + 20;
		svgParts.push(`<rect x="${bx - 1}" y="${by - 1}" width="${bSize + 2}" height="${bSize + 2}" rx="9" fill="#18191c" stroke="#36393f" stroke-width="1.2"/>`);
		if (bootBufs[0]) {
			composites.push({ input: await roundedIcon(bootBufs[0], s(bSize), s(8)), left: s(bx), top: s(by) });
		}
		if (build.boots[0].wpa !== null) {
			svgParts.push(
				`<text x="${bx + Math.round(bSize / 2)}" y="${by + bSize + 19}" text-anchor="middle" fill="${wpaColor(build.boots[0].wpa)}" font-family="${FONT_STACK}" font-size="13" font-weight="600">${escapeXml(fmtWpa(build.boots[0].wpa))}</text>`,
			);
		}
	}
	else if (build.boots.length === 2) {
		const bSize = 60;
		const pairGap = 16;
		const startX = bootsAreaX + Math.round((bootsAreaW - (bSize * 2 + pairGap)) / 2);
		const by = TOP_Y + Math.round((TOP_H - bSize) / 2);
		for (let i = 0; i < 2; i++) {
			const bx = startX + i * (bSize + pairGap);
			svgParts.push(`<rect x="${bx - 1}" y="${by - 1}" width="${bSize + 2}" height="${bSize + 2}" rx="8" fill="#18191c" stroke="#36393f" stroke-width="1.2"/>`);
			if (bootBufs[i]) {
				composites.push({ input: await roundedIcon(bootBufs[i], s(bSize), s(7)), left: s(bx), top: s(by) });
			}
		}
		svgParts.push(
			`<text x="${startX + bSize + Math.round(pairGap / 2)}" y="${by + Math.round(bSize / 2) + 5}" text-anchor="middle" fill="#6d7278" font-family="${FONT_STACK}" font-size="15" font-weight="600">/</text>`,
		);
	}
	else if (build.boots.length >= 3) {
		const pSize = 54;
		const px = bootsAreaX + 16;
		const py = TOP_Y + 14;
		svgParts.push(`<rect x="${px - 1}" y="${py - 1}" width="${pSize + 2}" height="${pSize + 2}" rx="8" fill="#18191c" stroke="#454950" stroke-width="1.2"/>`);
		if (bootBufs[0]) {
			composites.push({ input: await roundedIcon(bootBufs[0], s(pSize), s(7)), left: s(px), top: s(py) });
		}
		if (build.boots[0].wpa !== null) {
			svgParts.push(
				`<text x="${px + pSize + 12}" y="${py + 32}" fill="${wpaColor(build.boots[0].wpa)}" font-family="${FONT_STACK}" font-size="13" font-weight="600">${escapeXml(fmtWpa(build.boots[0].wpa))}</text>`,
			);
		}

		const sSize = 44;
		const sGap = 18;
		const sStartX = bootsAreaX + Math.round((bootsAreaW - (sSize * 2 + sGap)) / 2);
		const sy = TOP_Y + 76;
		for (let i = 1; i <= 2; i++) {
			const sx = sStartX + (i - 1) * (sSize + sGap);
			svgParts.push(`<rect x="${sx - 1}" y="${sy - 1}" width="${sSize + 2}" height="${sSize + 2}" rx="7" fill="#18191c" stroke="#36393f" stroke-width="1"/>`);
			if (bootBufs[i]) {
				composites.push({ input: await roundedIcon(bootBufs[i], s(sSize), s(6)), left: s(sx), top: s(sy) });
			}
		}
		svgParts.push(
			`<text x="${sStartX + sSize + Math.round(sGap / 2)}" y="${sy + Math.round(sSize / 2) + 5}" text-anchor="middle" fill="#6d7278" font-family="${FONT_STACK}" font-size="14" font-weight="600">/</text>`,
		);
	}

	const steps = build.steps || [];
	if (steps.length > 0) {
		const allStepIds = [];
		for (const st of steps) {
			if (st.primary) allStepIds.push(st.primary.id);
			if (st.alt) allStepIds.push(st.alt.id);
		}
		const itemBufMap = new Map();
		await Promise.all(
			[...new Set(allStepIds)].map(async (id) => {
				const buf = await getItemIconBuffer(meta, id);
				if (buf) itemBufMap.set(id, buf);
			}),
		);

		const CORE_SZ = 58;
		const ALT_SZ = 46;
		const START_SZ = 44;
		const EARLY_SZ = 40;

		const stepDims = steps.map((st, idx) => {
			const isStart = idx === 0 && st.label.startsWith('START');
			const pSz = isStart ? START_SZ : CORE_SZ;
			const aSz = isStart ? EARLY_SZ : ALT_SZ;
			const colW = st.alt ? pSz + 12 + aSz + 2 : pSz + 2;
			return { pSz, aSz, colW, isStart };
		});

		const usableW = W - PAD * 2 - 20;
		const colsSum = stepDims.reduce((a, d) => a + d.colW, 0);
		const arrowCount = Math.max(steps.length - 1, 1);
		const ARROW_W = steps.length > 1
			? Math.max(16, Math.min(30, Math.floor((usableW - colsSum) / arrowCount)))
			: 0;
		let curX = Math.round((W - (colsSum + ARROW_W * (steps.length - 1))) / 2);

		const labelY = BOT_Y + 18;
		const rowCy = BOT_Y + 55;
		const wpaY = BOT_Y + 102;

		for (let i = 0; i < steps.length; i++) {
			const st = steps[i];
			const { pSz, aSz, colW } = stepDims[i];
			const centerX = curX + Math.round(colW / 2);

			svgParts.push(
				`<text x="${centerX}" y="${labelY}" text-anchor="middle" fill="#949ba4" font-family="${FONT_STACK}" font-size="10" font-weight="600" letter-spacing="0.5">${escapeXml(st.label)}</text>`,
			);

			if (st.alt) {
				const pX = curX + 1;
				const pY = rowCy - Math.round(pSz / 2);
				const aX = pX + pSz + 12;
				const aY = rowCy - Math.round(aSz / 2);
				const joinChar = st.altJoin || '/';

				svgParts.push(`<rect x="${pX - 1}" y="${pY - 1}" width="${pSz + 2}" height="${pSz + 2}" rx="8" fill="#18191c" stroke="#36393f" stroke-width="1.2"/>`);
				if (st.primary && itemBufMap.has(st.primary.id)) {
					composites.push({ input: await roundedIcon(itemBufMap.get(st.primary.id), s(pSz), s(7)), left: s(pX), top: s(pY) });
				}
				svgParts.push(
					`<text x="${pX + Math.round(pSz / 2)}" y="${wpaY}" text-anchor="middle" fill="${wpaColor(st.primary?.wpa)}" font-family="${FONT_STACK}" font-size="11.5" font-weight="600">${escapeXml(fmtWpa(st.primary?.wpa))}</text>`,
				);

				svgParts.push(
					`<text x="${pX + pSz + 6}" y="${rowCy + 5}" text-anchor="middle" fill="#6d7278" font-family="${FONT_STACK}" font-size="13" font-weight="600">${escapeXml(joinChar)}</text>`,
				);

				svgParts.push(`<rect x="${aX - 1}" y="${aY - 1}" width="${aSz + 2}" height="${aSz + 2}" rx="7" fill="#18191c" stroke="#36393f" stroke-width="1"/>`);
				if (itemBufMap.has(st.alt.id)) {
					composites.push({ input: await roundedIcon(itemBufMap.get(st.alt.id), s(aSz), s(6)), left: s(aX), top: s(aY) });
				}
				svgParts.push(
					`<text x="${aX + Math.round(aSz / 2)}" y="${wpaY}" text-anchor="middle" fill="${wpaColor(st.alt.wpa)}" font-family="${FONT_STACK}" font-size="11" font-weight="600">${escapeXml(fmtWpa(st.alt.wpa))}</text>`,
				);
			}
			else {
				const pX = curX + Math.round((colW - pSz) / 2);
				const pY = rowCy - Math.round(pSz / 2);
				svgParts.push(`<rect x="${pX - 1}" y="${pY - 1}" width="${pSz + 2}" height="${pSz + 2}" rx="8" fill="#18191c" stroke="#36393f" stroke-width="1.2"/>`);
				if (st.primary && itemBufMap.has(st.primary.id)) {
					composites.push({ input: await roundedIcon(itemBufMap.get(st.primary.id), s(pSz), s(7)), left: s(pX), top: s(pY) });
				}
				svgParts.push(
					`<text x="${centerX}" y="${wpaY}" text-anchor="middle" fill="${wpaColor(st.primary?.wpa)}" font-family="${FONT_STACK}" font-size="11.5" font-weight="600">${escapeXml(fmtWpa(st.primary?.wpa))}</text>`,
				);
			}

			curX += colW;

			if (i < steps.length - 1) {
				const ax = curX + Math.round(ARROW_W / 2);
				svgParts.push(
					`<path d="M ${ax - 4} ${rowCy - 6} L ${ax + 3} ${rowCy} L ${ax - 4} ${rowCy + 6}" fill="none" stroke="#5c616a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
				);
				curX += ARROW_W;
			}
		}
	}
	else {
		svgParts.push(
			`<text x="${Math.round(W / 2)}" y="${BOT_Y + 60}" text-anchor="middle" fill="#949ba4" font-family="${FONT_STACK}" font-size="13">Not enough games for item build data</text>`,
		);
	}

	const baseSvg = Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${s(W)}" height="${s(H)}" viewBox="0 0 ${W} ${H}">${svgParts.join('')}</svg>`,
	);

	return sharp(baseSvg)
		.composite(composites)
		.png({ compressionLevel: 6 })
		.toBuffer();
}

function buildEmbedFields(build) {
	const fields = [];

	if (build.steps.length > 0) {
		const chain = build.steps
			.map((s) => (s.alt ? `\`${s.primary.name}\` ${s.altJoin || '/'} \`${s.alt.name}\`` : `\`${s.primary.name}\``))
			.join(' → ');
		fields.push({ name: 'Items', value: chain, inline: false });
	}

	if (build.runes?.keystone) {
		const primaryLines = [
			`**${build.runes.keystone.name}**`,
			...build.runes.primaryRunes.filter(Boolean).map((r) => r.name),
		];
		fields.push({
			name: build.runes.primaryTree.name,
			value: primaryLines.join('\n'),
			inline: true,
		});

		const secLines = build.runes.secondaryRunes.filter(Boolean).map((r) => r.name);
		if (secLines.length > 0) {
			fields.push({
				name: build.runes.secondaryTree.name,
				value: secLines.join('\n'),
				inline: true,
			});
		}
	}

	return fields;
}

async function formatBuildReply(build) {
	const cardKey = `${build.champion.value}|${build.role.id}|${build.patch}|${build.steps.length}`;
	let cardBuffer = getCachedCard(cardKey);
	if (!cardBuffer) {
		cardBuffer = await renderBuildCard(build);
		setCachedCard(cardKey, cardBuffer);
	}
	const files = [new AttachmentBuilder(cardBuffer, { name: 'build.png' })];

	const keystonePath = getKeystoneAssetPath(build.runes?.keystone?.id);
	if (keystonePath) {
		files.push(new AttachmentBuilder(keystonePath, { name: 'keystone.png' }));
	}

	const treeColor = TREE_COLORS[build.runes?.primaryTree?.id]?.int ?? 0xc89b3c;
	const footerParts = [`Patch ${build.patch}`, build.tierLabel];
	if (build.notes.length > 0) footerParts.push(build.notes.join(' • '));

	const fields = buildEmbedFields(build);
	const embed = new EmbedBuilder()
		.setColor(treeColor)
		.setAuthor({
			name: `${build.champion.name} · ${build.role.label}`,
			iconURL: keystonePath ? 'attachment://keystone.png' : undefined,
			url: build.coachlessUrl,
		})
		.setThumbnail(build.championIconUrl)
		.setImage('attachment://build.png')
		.setFooter({ text: footerParts.join(' · ') });

	if (fields.length > 0) {
		embed.addFields(fields);
	}
	else {
		embed.setDescription('Not enough Coachless data for this champion & lane.');
	}

	return { embeds: [embed], files };
}

async function createBuildReply(championInput, laneInput = 'all') {
	const build = await fetchBuild(championInput, laneInput);
	return formatBuildReply(build);
}

async function createRandomBuildReply(laneInput = null) {
	const { champion, role, isWildRandom } = await pickRandomBuildTarget(laneInput);
	const build = await fetchBuild(champion, role, { fallbackItemsToAllRoles: isWildRandom });
	return formatBuildReply(build);
}

module.exports = {
	renderBuildCard,
	createBuildReply,
	createRandomBuildReply,
};
