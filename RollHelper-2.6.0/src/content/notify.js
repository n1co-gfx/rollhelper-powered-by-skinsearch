// What the user is told, and when.
(function () {
	const RH = globalThis.RH;
	const COLOR = { deposit: 0x3b82f6, withdraw: 0x22c55e, done: 0xe2e8f0, steam: 0x14b8a6, note: 0x7dd3fc, error: 0xef4444 };

	async function send(note) {
		const { pushover, discord } = RH.state.settings;
		if (!pushover.on && !discord.on) return;
		try {
			for (const problem of await RH.call('notify', { note })) RH.log('error', `Notification not sent. ${problem}`);
		} catch (err) {
			RH.log('error', `Notification not sent. ${err.message}`);
		}
	}

	/** One of the alerts the user can switch on or off (settings.alerts). */
	RH.alert = (type, kind, title, text, extra = {}) => {
		const { on, priority } = RH.state.settings.alerts[type];
		if (on) void send({ title, text, priority, color: COLOR[kind], ...extra });
	};

	/** Something went wrong that costs money when it is missed. Always sent; "Emergency" makes the phone ring until it is confirmed. */
	RH.alarm = (title, text) => {
		RH.log('error', `${title}: ${text.replaceAll('\n', ' · ')}`);
		void send({ title, text, priority: RH.state.settings.emergency ? 2 : 1, color: COLOR.error });
	};

	/** The numbers of one trade, from its item and the Skin Search prices. `rate`: USD per coin. */
	RH.describeTrade = (trade, item, rate) => {
		const usd = item.value * rate;
		const price = RH.readPrice(RH.state.items, item.marketName);
		const range = trade.avgPaintWearRange;
		const lines = [`${item.value} coins (${item.markupPercent}%, max ${RH.maxMarkup(item)}%) = ${RH.fmtUsd(usd)} at ${rate}`];
		const fields = [
			{ name: 'Item', value: item.marketName, inline: false },
			{ name: 'Price', value: `${item.value} coins · ${RH.fmtUsd(usd)}`, inline: true },
			{ name: 'Markup', value: `${item.markupPercent}% (max ${RH.maxMarkup(item)}%)`, inline: true },
		];
		if (range) fields.push({ name: 'Float', value: `${range.min} – ${range.max}`, inline: true });
		for (const m of RH.MARKETS) {
			const q = price?.markets[m.id];
			if (!q) continue;
			const value = `${RH.fmtUsd(q.usd)} (${RH.fmtDelta(RH.delta(item.value, q.usd, rate))})${q.flagged ? ' ⚠' : ''}`;
			lines.push(`${m.label}: ${value}`);
			fields.push({ name: m.label, value, inline: true });
		}
		if (!price) lines.push('No Skin Search price');
		else if (price.liquidity !== null) lines.push(`Liquidity: ${price.liquidity}`);
		return { text: [item.marketName, ...lines].join('\n'), fields, image: item.itemVariant?.iconUrl || undefined };
	};

	RH.logItemLink = (rollName) => {
		if (RH.state.settings.logLinks) RH.log('note', RH.itemUrl(RH.SITE, RH.feedName(rollName)));
	};
})();
