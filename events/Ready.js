const { Events } = require('discord.js');
const { getMetadata } = require('../utils/build');

module.exports = {
	name: Events.ClientReady,
	once: true,
	execute(client) {
		console.log(`POWERING ON ${client.user.tag}`);
		getMetadata().catch((err) => {
			console.error('[BUILD METADATA PREWARM]', err.message);
		});
	},
};
