// Price maths. No browser APIs here, so tests/shared.test.mjs can run it.
(function () {
	const RH = (globalThis.RH ??= {});

	/** Markets in the order of the price feed's columns. */
	RH.MARKETS = [
		{ id: 'buff163', label: 'BUFF163', icon: 'assets/buff_logo.png' },
		{ id: 'csfloat', label: 'CSFloat', icon: 'assets/csfloat_logo.png' },
		{ id: 'youpin', label: 'YouPin', icon: 'assets/uu_logo.png' },
	];
	RH.marketLabel = (id) => RH.MARKETS.find((m) => m.id === id)?.label ?? id;

	/**
	 * One item from the feed's rows ([buff163, csfloat, youpin, liquidity, flags], prices in US cents), or null.
	 * { markets: { buff163: { usd, flagged } | null, … }, liquidity }. `flagged`: Skin Search thinks the price is wrong.
	 */
	RH.readPrice = (items, rollName) => {
		const name = RH.feedName(rollName);
		const row = items && Object.hasOwn(items, name) ? items[name] : null;
		if (!row) return null;
		const markets = {};
		RH.MARKETS.forEach((m, i) => {
			markets[m.id] = row[i] > 0 ? { usd: row[i] / 100, flagged: (row[4] & (1 << i)) !== 0 } : null;
		});
		return { name, markets, liquidity: row[3] };
	};

	let exceptions = null;
	/** USD per coin for buying this item on CSGORoll. */
	RH.coinRate = (rollName) => {
		if (/Doppler|Sapphire|Ruby/.test(rollName)) return RH.DOPPLER_COIN_USD;
		exceptions ??= new Map(Object.entries(RH.RATE_EXCEPTIONS).flatMap(([rate, names]) => names.map((n) => [n, Number(rate)])));
		return exceptions.get(rollName) ?? RH.COIN_USD;
	};

	/** How far the CSGORoll price is above (+) or below (−) a market, in %, to one decimal. Null when unknown. */
	RH.delta = (coins, marketUsd, rate) => {
		if (!(coins > 0) || !(marketUsd > 0) || !(rate > 0)) return null;
		return Number((((coins * rate) / marketUsd - 1) * 100).toFixed(1));
	};

	/** The highest markup CSGORoll allows: stickers add a fifth of their value when unscraped, a twentieth when scraped. */
	RH.maxMarkup = (tradeItem) => {
		const base = tradeItem?.itemVariant?.value || 0;
		const added = (tradeItem?.stickers ?? []).reduce((sum, s) => sum + (s.wear == 0 ? s.value / 5 : s.value / 20), 0);
		if (!base || !added) return RH.MAX_PLAIN_MARKUP;
		const percent = (added / base) * 100;
		return percent <= RH.MAX_PLAIN_MARKUP ? RH.MAX_PLAIN_MARKUP : Number((percent + RH.MAX_PLAIN_MARKUP).toFixed(2));
	};

	/**
	 * Deposit safeguard: may this sale be accepted? Compares the item's CSGORoll value with a market.
	 *   { ok: true } or { ok: false, reason: 'low' | 'unknown', … }
	 * No price, or only prices that look wrong, is 'unknown': the safeguard never lets through what it could not check.
	 */
	RH.checkSafeguard = ({ items, rollName, baseCoins, market, threshold }) => {
		const price = RH.readPrice(items, rollName);
		const usable = (id) => {
			const m = price?.markets[id];
			return m && !m.flagged ? { id, usd: m.usd } : null;
		};
		const candidates = (market === 'lowest' ? RH.MARKETS.map((m) => m.id) : [market]).map(usable).filter(Boolean);
		if (!candidates.length || !(baseCoins > 0)) return { ok: false, reason: 'unknown', market };
		const ref = candidates.reduce((a, b) => (b.usd < a.usd ? b : a));
		const rollUsd = baseCoins * RH.COIN_USD;
		const delta = RH.delta(baseCoins, ref.usd, RH.COIN_USD);
		const result = { market: ref.id, marketUsd: ref.usd, rollUsd, delta };
		return (rollUsd / ref.usd - 1) * 100 < -threshold ? { ok: false, reason: 'low', ...result } : { ok: true, ...result };
	};

	RH.fmtUsd = (v) => (v == null || Number.isNaN(v) ? '–' : `$${v.toFixed(2)}`);
	RH.fmtDelta = (d) => (d == null || Number.isNaN(d) ? '–' : `${d > 0 ? '+' : ''}${d.toFixed(1)}%`);
})();
