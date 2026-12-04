// Messages to the user's phone (Pushover) and Discord channel.
(function () {
	const RH = (globalThis.RH ??= {});

	async function pushover({ user, token }, { title, text, priority }) {
		if (!user || !token) throw new Error('Pushover needs both the user key and the app token');
		const body = new URLSearchParams({ token, user, title, message: text, priority: String(priority) });
		if (priority === 2) {
			body.set('retry', '30');
			body.set('expire', '3600');
		}
		const res = await fetch('https://api.pushover.net/1/messages.json', { method: 'POST', body });
		if (!res.ok) throw new Error(`Pushover: ${(await res.json().catch(() => null))?.errors?.join(', ') ?? res.status}`);
	}

	async function discord({ webhook }, { title, text, color, fields, image }) {
		if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) throw new Error('The Discord webhook address is not valid');
		const embed = { title, description: text, color, fields, footer: { text: 'RollHelper · prices by Skin Search' }, ...(image && { thumbnail: { url: image } }) };
		const res = await fetch(webhook, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: 'RollHelper', embeds: [embed], allowed_mentions: { parse: [] } }),
		});
		if (!res.ok) throw new Error(`Discord answered ${res.status}`);
	}

	/**
	 * { title, text, priority, color, fields, image }: fields replace the text on Discord when given.
	 * Returns the problems, one line each; an empty list means everything that is switched on was sent.
	 */
	RH.sendNotification = async (note) => {
		const { pushover: p, discord: d } = await RH.loadSettings();
		const jobs = [];
		if (p.on) jobs.push(pushover(p, note));
		if (d.on) jobs.push(discord(d, { ...note, text: note.fields ? undefined : note.text }));
		return (await Promise.allSettled(jobs)).filter((r) => r.status === 'rejected').map((r) => r.reason.message);
	};
})();
