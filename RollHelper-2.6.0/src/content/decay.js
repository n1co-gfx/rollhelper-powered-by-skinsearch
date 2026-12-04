// Markup decay: lowers the markup of the user's listings step by step, by listing them again.
// Crafts (above 15% when first seen) and standard items have their own settings.
(function () {
	const RH = globalThis.RH;
	const HOUR = 3_600_000;

	/** trade id → { marketName, markup, baseValue, itemVariantId, steamExternalId, lastAt, type } */
	let tracked = {};
	let checking = false;
	const save = () => chrome.storage.local.set({ decay: tracked });
	const settingsFor = (type) => RH.state.settings[type === 'craft' ? 'craftDecay' : 'itemDecay'];
	const label = (type) => (type === 'craft' ? 'Craft decay' : 'Item decay');
	const anyOn = () => settingsFor('craft').on || settingsFor('item').on;

	function track(trade) {
		const item = trade.tradeItems?.[0];
		if (!item || tracked[trade.id] || !(item.markupPercent > 0) || !item.itemVariant) return false;
		// everyone's listings come by here: only the user's own count
		if (trade.depositor?.id !== RH.state.me.id && !RH.inventory.has(item.steamExternalAssetId)) return false;
		const type = item.markupPercent > RH.CRAFT_MARKUP ? 'craft' : 'item';
		if (!settingsFor(type).on) return false;
		tracked[trade.id] = {
			marketName: item.marketName,
			markup: item.markupPercent,
			baseValue: item.itemVariant.value,
			itemVariantId: item.itemVariant.id,
			steamExternalId: item.steamExternalAssetId,
			lastAt: Date.now(),
			type,
		};
		return true;
	}

	async function lower(tradeId, entry, markup) {
		const name = label(entry.type);
		const steps = `${entry.markup}% → ${markup}%`;
		try {
			await RH.retry(name, () => RH.call('roll.cancel', { tradeId }));
			delete tracked[tradeId];
			await save();
			await RH.wait(3000);
			const item = await RH.inventory.find(entry.steamExternalId);
			if (!item) throw new Error('the item is not in the Steam inventory');
			const value = entry.baseValue * (1 + markup / 100);
			const trade = await RH.retry(name, () => RH.call('roll.list', { item: { assetId: item.assetId, itemVariantId: entry.itemVariantId, value } }));
			tracked[trade.id] = { ...entry, markup, lastAt: Date.now() };
			await save();
			RH.log('steam', `${name}: ${entry.marketName} ${steps} (${value.toFixed(2)} coins)`);
			RH.alert('decay', 'note', name, `${entry.marketName}\n${steps}\n${value.toFixed(2)} coins`);
		} catch (err) {
			const listed = tracked[tradeId] ? 'It is still listed at the old price.' : 'It is NOT listed any more.';
			RH.alarm(`${name} failed`, `${entry.marketName} ${steps}\n${err.message}\n${listed}`);
			// try again after the next interval, not every minute
			if (tracked[tradeId]) {
				tracked[tradeId].lastAt = Date.now();
				await save();
			}
		}
	}

	/** The markup a listing should have now, or null when it stays as it is. */
	RH.decayedMarkup = (entry, { drop, hours, floor }, now) => {
		const steps = Math.floor((now - entry.lastAt) / (hours * HOUR));
		if (steps < 1 || entry.markup <= floor) return null;
		return Number(Math.max(entry.markup - steps * drop, floor).toFixed(2));
	};

	RH.decay = {
		async start() {
			tracked = (await chrome.storage.local.get('decay')).decay ?? {};
			await RH.decay.sync();
		},
		/** Match the list with what is listed on CSGORoll right now. */
		async sync({ restart = [] } = {}) {
			if (!anyOn()) return;
			// just switched on: the hours it was off do not count
			for (const entry of Object.values(tracked)) if (restart.includes(entry.type)) entry.lastAt = Date.now();
			const listed = await RH.call('roll.listedTrades', { userId: RH.state.me.id });
			const ids = new Set(listed.map((t) => t.id));
			for (const id of Object.keys(tracked)) if (!ids.has(id)) delete tracked[id];
			const added = listed.filter((t) => t.status === 'LISTED' && track(t)).length;
			await save();
			RH.log('note', `Markup decay: ${Object.keys(tracked).length} listings${added ? `, ${added} new` : ''}`);
		},
		onListed(trade) {
			if (track(trade)) void save();
		},
		onGone(tradeId) {
			if (!tracked[tradeId]) return;
			delete tracked[tradeId];
			void save();
		},
		async check() {
			if (checking || !anyOn() || !RH.mayAct()) return;
			checking = true;
			try {
				for (const [tradeId, entry] of Object.entries({ ...tracked })) {
					if (!tracked[tradeId] || !settingsFor(entry.type).on) continue;
					// at its lowest: the time there does not count if the user lowers the limit later
					if (entry.markup <= settingsFor(entry.type).floor) tracked[tradeId].lastAt = Date.now();
					const markup = RH.decayedMarkup(entry, settingsFor(entry.type), Date.now());
					if (markup !== null) await lower(tradeId, entry, markup);
				}
			} finally {
				checking = false;
			}
		},
	};
})();
