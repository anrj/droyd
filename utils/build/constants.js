const fs = require('node:fs');
const path = require('node:path');
const axiosPkg = require('axios');

const axios = axiosPkg.default || axiosPkg;
const http = axios.create({ timeout: 15000 });

const COACHLESS_API = 'https://api.coachless.gg/api';
const COACHLESS_CDN = 'https://cdn.coachless.gg';
const DDRAGON_BASE = 'https://ddragon.leagueoflegends.com';
const MERAKI_RATES_URL = 'https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/championrates.json';

const MEDIA_DIR = path.resolve(__dirname, '..', 'media');
const RUNES_ASSETS_DIR = path.join(MEDIA_DIR, 'assets', 'build', 'runes');
const ROLES_ASSETS_DIR = path.join(MEDIA_DIR, 'assets', 'build', 'roles');
const CACHE_DIR = path.join(MEDIA_DIR, 'outputs', 'build-cache');
const ITEM_CACHE_DIR = path.join(CACHE_DIR, 'items');
const SPELL_CACHE_DIR = path.join(CACHE_DIR, 'spells');

fs.mkdirSync(RUNES_ASSETS_DIR, { recursive: true });
fs.mkdirSync(ROLES_ASSETS_DIR, { recursive: true });
fs.mkdirSync(ITEM_CACHE_DIR, { recursive: true });
fs.mkdirSync(SPELL_CACHE_DIR, { recursive: true });

const ROLES = [
	{ key: 'top', id: 0, label: 'Top', meraki: 'TOP', aliases: ['top', 'toplane'] },
	{ key: 'jungle', id: 1, label: 'Jungle', meraki: 'JUNGLE', aliases: ['jungle', 'jg', 'jng', 'jung'] },
	{ key: 'mid', id: 2, label: 'Mid', meraki: 'MIDDLE', aliases: ['mid', 'middle', 'midlane'] },
	{ key: 'adc', id: 3, label: 'ADC', meraki: 'BOTTOM', aliases: ['adc', 'bot', 'bottom', 'carry', 'marksman'] },
	{ key: 'support', id: 4, label: 'Support', meraki: 'UTILITY', aliases: ['support', 'sup', 'supp', 'utility'] },
	{ key: 'all', id: 5, label: 'Auto (Main Role)', meraki: null, aliases: ['all', 'auto', 'any', 'main'] },
];

const ROLE_BY_ID = new Map(ROLES.map((r) => [r.id, r]));

const TIERS_EMERALD_PLUS = [5, 6, 7];
const TIERS_GOLD_PLUS = [3, 4, 5, 6, 7];

const MERC_TREADS_ID = 3111;
const STEELCAPS_ID = 3047;
const SMITE_ID = 11;

const TREE_COLORS = {
	8000: { hex: '#c89b3c', int: 0xc89b3c, name: 'Precision' },
	8100: { hex: '#c94a5a', int: 0xc94a5a, name: 'Domination' },
	8200: { hex: '#8b6cd9', int: 0x8b6cd9, name: 'Sorcery' },
	8300: { hex: '#499ab0', int: 0x499ab0, name: 'Inspiration' },
	8400: { hex: '#4fa85c', int: 0x4fa85c, name: 'Resolve' },
};

const SHARD_NAMES = {
	5001: 'Health Scaling',
	5005: 'Attack Speed',
	5007: 'Ability Haste',
	5008: 'Adaptive Force',
	5010: 'Move Speed',
	5011: 'Flat Health',
	5013: 'Tenacity',
};

const SHARD_ICON_URLS = {
	5001: `${COACHLESS_CDN}/stat-icons/healthscaling.png`,
	5005: `${COACHLESS_CDN}/stat-icons/as.png`,
	5007: `${COACHLESS_CDN}/stat-icons/ah.png`,
	5008: `${COACHLESS_CDN}/stat-icons/adaptiveforce.png`,
	5010: `${COACHLESS_CDN}/stat-icons/ms.png`,
	5011: `${COACHLESS_CDN}/stat-icons/health.png`,
	5013: `${COACHLESS_CDN}/stat-icons/tenacity.png`,
};

const KAYN_FORMS = [
	{ form: 1, label: 'Kayn (Rhaast / Red)', search: 'kayn rhaast red slayer' },
	{ form: 3, label: 'Kayn (Shadow / Blue)', search: 'kayn shadow assassin blue' },
];

module.exports = {
	http,
	COACHLESS_API,
	COACHLESS_CDN,
	DDRAGON_BASE,
	MERAKI_RATES_URL,
	RUNES_ASSETS_DIR,
	ROLES_ASSETS_DIR,
	ITEM_CACHE_DIR,
	SPELL_CACHE_DIR,
	ROLES,
	ROLE_BY_ID,
	TIERS_EMERALD_PLUS,
	TIERS_GOLD_PLUS,
	MERC_TREADS_ID,
	STEELCAPS_ID,
	SMITE_ID,
	TREE_COLORS,
	SHARD_NAMES,
	SHARD_ICON_URLS,
	KAYN_FORMS,
};
