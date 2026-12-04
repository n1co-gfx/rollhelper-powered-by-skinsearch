// The user's CSGORoll trades, and which Steam offer belongs to which of them. No browser or network code; tests/roll-trades.test.mjs runs it.
// A value CSGORoll did not send is null here and not shown, never 0.
(function () {
	const RH = (globalThis.RH ??= {});
	const MINUTE = 60_000;
	const DAY = 86_400_000;

	const DONE = new Set(['COMPLETED', 'COMPLETED_PRIVATE', 'COMPLETED_PROTECTED', 'COMPLETED_WITH_STORAGE_UNIT']);
	/** CSGORoll's statuses, as its own history page words them. */
	const STATUS = {
		JOINED: 'Joined',
		PROCESSING: 'Processing',
		PENDING_COMPLETE: 'Pending complete',
		PENDING_STEAM_EXTERNAL_ASSETS: 'Checking Steam items',
		COMPLETED: 'Completed',
		COMPLETED_PROTECTED: 'Completed, protected',
		COMPLETED_PRIVATE: 'Completed, private',
		COMPLETED_WITH_STORAGE_UNIT: 'Completed, storage unit',
		COOLDOWN: 'Cooldown',
		CANCELLED: 'Cancelled',
		DISPUTED: 'Disputed',
		FROZEN: 'Frozen',
	};
	const words = (s) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replaceAll('_', ' ') : null);

	const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
	const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
	const round = (n) => Math.round(n * 100) / 100;
	const steamId = (v) => (/^\d{17}$/.test(v ?? '') ? v : null);
	const time = (v) => {
		const t = Date.parse(v ?? '');
		return Number.isNaN(t) ? null : t;
	};
	/** "VHJhZGU6ODYyOTI3MDA" → "86292700" */
	function shortId(id) {
		try {
			return atob(id).match(/^Trade:(\d+)$/)?.[1] ?? id;
		} catch {
			return id;
		}
	}
	/** Steam's numbers for offers and items. Two different ones are none. */
	function steamNumber(...values) {
		const given = [...new Set(values.filter((v) => v !== null && v !== undefined && v !== '').map(String))];
		return given.length === 1 && /^[1-9]\d{4,19}$/.test(given[0]) ? given[0] : null;
	}

	/**
	 * One side of a trade. CSGORoll users can have several Steam accounts: the one used in the trade counts, then the
	 * trade link. The one on the profile may be another one, so it is not `sure`.
	 */
	function party(used, user, tradeUrl) {
		const account = { name: text(used?.account?.displayName), id: steamId(used?.account?.steamId64) };
		const partner = text(tradeUrl)?.match(/[?&]partner=(\d{1,10})(?:&|$)/)?.[1];
		const id = account.id ?? (partner ? (76561197960265728n + BigInt(partner)).toString() : null);
		const profile = { name: text(user?.steamDisplayName), id: steamId(user?.steamId) };
		if (id) return { id, name: account.name ?? (id === profile.id ? profile.name : null), sure: true };
		return { id: profile.id, name: account.name ?? profile.name, sure: false };
	}

	/** Pattern and full float: they stay with an item when it changes hands. Steam's item id does not. */
	function fingerprint({ defIndex, paintIndex, paintSeed, paintWear } = {}) {
		if (![defIndex, paintIndex, paintSeed].every(Number.isInteger)) return null;
		// "0.25" would fit many items
		if (number(paintWear) === null || (String(paintWear).split('.')[1] ?? '').length < 8) return null;
		return [defIndex, paintIndex, paintSeed, Math.fround(paintWear)].join('/');
	}
	function item(node) {
		const asset = node.steamExternalAsset;
		const inspect = asset?.steamInspectItem ?? {};
		const name = text(node.marketName) ?? text(node.itemVariant?.externalId);
		return {
			name: name && RH.feedName(name),
			/** the end of a Steam picture's address, as in offers.js */
			icon: text(node.itemVariant?.iconUrl)?.match(/\/economy\/image\/([\w-]+)(?:\/|$)/)?.[1] ?? null,
			assetId: steamNumber(asset?.assetId),
			record: text(node.steamExternalAssetId),
			fingerprint: fingerprint(inspect),
			wear: number(inspect.paintWear),
			pattern: Number.isInteger(inspect.paintSeed) ? inspect.paintSeed : null,
			/** what CSGORoll says it is worth now, without markup */
			worth: number(node.itemVariant?.value),
			value: number(node.value),
			markup: number(node.markupPercent),
			stickers: (Array.isArray(node.stickers) ? node.stickers : []).map((s) => text(s?.name)).filter(Boolean),
		};
	}

	/**
	 * What the trade did to the user's balance, from CSGORoll's own bookings. Null unless they are complete and in one
	 * currency. The other side's bookings do not count.
	 */
	function booked(changes, me, currency) {
		const all = Array.isArray(changes?.edges) ? changes.edges.map((e) => e?.node).filter(Boolean) : [];
		const mine = all.filter((c) => (c.userId ?? c.wallet?.userId) === me);
		const clear = mine.length && !changes.pageInfo?.hasNextPage && mine.every((c) => number(c.valueChange) !== null && c.currency === currency);
		return { types: mine.map((c) => c.type), balance: clear ? round(mine.reduce((s, c) => s + c.valueChange, 0)) : null, reversed: all.some((c) => /^TRADE_REVERSAL_/.test(c.type)) };
	}

	/** One trade as the history needs it, or null when it cannot have a Steam offer. `me`: the CSGORoll user's id. */
	function normalize(node, me) {
		const seller = node.depositorUserId ?? node.depositor?.id;
		const buyer = node.withdrawerUserId ?? node.withdrawer?.id;
		const side = seller === me && buyer !== me ? 'sale' : buyer === me && seller !== me ? 'purchase' : null;
		const items = (node.tradeItems ?? []).filter(Boolean).map(item);
		const from = party(node.depositorUserAccount, node.depositor, null);
		const to = party(node.withdrawerUserAccount, node.withdrawer, node.withdrawerSteamTradeUrl);
		const joined = time(node.joinedAt);
		if (!side || !items.length || (!joined && !buyer)) return null;

		const currency = text(node.currency) ?? text(node.tradeItems[0]?.itemVariant?.currency);
		const price = number(node.totalValue);
		const { types, balance, reversed: bookedBack } = booked(node.walletChanges, me, currency);
		const reversed = node.cancelReason === 'REVERTED' || bookedBack;
		const done = DONE.has(node.status) && !reversed;
		// a sale is paid out for good only after Steam's trade protection
		const final = done && node.status !== 'COMPLETED_PROTECTED';
		const complete = done && balance !== null && types.includes(side === 'sale' ? 'TRADE_DEPOSIT' : 'TRADE_JOIN') && (final || side === 'purchase');
		const net = complete && (side === 'sale' ? balance > 0 : balance < 0) ? Math.abs(balance) : null;
		const fee = net === null || price === null ? null : round(side === 'sale' ? price - net : net - price);
		return {
			id: node.id,
			shortId: shortId(node.id),
			offerId: steamNumber(node.steamTradeOfferId, node.steamOfferId),
			status: node.status ?? null,
			cancelReason: node.status === 'CANCELLED' ? text(node.cancelReason) : null,
			side,
			done,
			final,
			reversed,
			items,
			me: side === 'sale' ? from : to,
			partner: side === 'sale' ? to : from,
			currency,
			price,
			markup: number(node.markupPercent),
			balance,
			/** Coins received for a sale or paid for a purchase, once that is final. */
			net,
			// more than the price is something else than a fee
			fee: fee !== null && fee >= 0 ? fee : null,
			created: time(node.createdAt),
			joined,
			updated: time(node.updatedAt),
		};
	}

	const statusLabel = (t) => (t.reversed ? 'Reversed' : (STATUS[t.status] ?? words(t.status) ?? 'Not known') + (t.cancelReason ? ` (${words(t.cancelReason).toLowerCase()})` : ''));

	// ───────── which offer belongs to which trade ─────────

	/** The side an offer can be on CSGORoll: only CS2 items, and only one way. */
	function sideOf(offer) {
		const [list, side] = offer.gave.length && !offer.got.length ? [offer.gave, 'sale'] : offer.got.length && !offer.gave.length ? [offer.got, 'purchase'] : [[], null];
		return side && list.every((i) => i.cs2) ? { side, list } : { side: null, list: [] };
	}
	const key = (ids) => (ids.length && ids.every(Boolean) ? [...ids].sort().join() : null);
	const plain = (name) => name?.replace(/ - (Phase \d|Ruby|Sapphire|Black Pearl|Emerald)$/, '') ?? null;
	/** Steam cannot always tell a Doppler's phase; then the name without it has to do. */
	function sameNames(a, b) {
		if (a.length !== b.length || [...a, ...b].some((n) => !n)) return false;
		const left = [...b];
		return a.every((n) => {
			let i = left.indexOf(n);
			if (i < 0) i = left.findIndex((m) => plain(m) === plain(n) && (m === plain(m) || n === plain(n)));
			return i >= 0 && left.splice(i, 1).length > 0;
		});
	}

	/**
	 * Offer id → { trade, by }. `account`: the Steam account of the offers. Each offer and each trade is used once.
	 * by 'offer': CSGORoll names the offer. 'item': it is the same item (Steam's item id), between the same people.
	 * 'partner': the same partner, the same skins and the same day, when only one offer and one trade fit.
	 * 'time': for the user's purchases CSGORoll hides the seller and the item id. Then the same Steam account, the same skins
	 * and an offer within two hours after joining, accepted before the trade last changed; again only when nothing else fits.
	 */
	function pair(offers, trades, account) {
		const found = new Map();
		const used = new Set();
		const take = (o, trade, by) => {
			found.set(o.id, { trade, by });
			used.add(trade.id);
		};
		const open = offers
			.map((o) => ({ o, ...sideOf(o) }))
			.filter((x) => x.side)
			.map((x) => ({ ...x, went: RH.offers.went(x.o.state), key: key(x.list.flatMap((i) => i.assets)), names: x.list.flatMap((i) => Array(i.amount).fill(i.name)) }));
		const other = (known, id) => known.sure && known.id !== id;
		const start = (t) => t.joined ?? t.created;
		const samePeople = (x, t) => x.side === t.side && !other(t.me, account) && !other(t.partner, x.o.partner);
		/** A completed trade needs an accepted offer. */
		const possible = (x, t) => samePeople(x, t) && (x.went || !(t.done || t.reversed));

		const byOffer = new Map(open.map((x) => [x.o.id, x]));
		for (const t of trades) {
			const x = t.offerId && byOffer.get(t.offerId);
			if (x && !found.has(x.o.id) && possible(x, t)) take(x.o, t, 'offer');
		}

		const byItem = new Map();
		for (const t of trades) {
			const k = key(t.items.map((i) => i.assetId));
			if (k) byItem.set(k, [...(byItem.get(k) ?? []), t]);
		}
		const fits = [];
		for (const x of open) {
			for (const t of byItem.get(x.key) ?? []) {
				// the same item can be listed, sold and offered again: the offer comes after the buyer
				const after = x.o.created - start(t);
				if (possible(x, t) && after > -10 * MINUTE) fits.push({ x, t, odd: x.went !== (t.done || t.reversed), after: Math.abs(after) });
			}
		}
		for (const { x, t } of fits.sort((a, b) => a.odd - b.odd || a.after - b.after)) if (!found.has(x.o.id) && !used.has(t.id)) take(x.o, t, 'item');

		/** The same skins at a fitting time, when neither the offer nor the trade has a second candidate. */
		const only = (by, fit) => {
			const near = [];
			for (const x of open) {
				if (found.has(x.o.id) || !x.went) continue;
				for (const t of trades) {
					if (used.has(t.id) || t.offerId || !(t.done || t.reversed) || !samePeople(x, t)) continue;
					const k = key(t.items.map((i) => i.assetId));
					if ((k && x.key && k !== x.key) || !fit(x.o, t, x.o.created - start(t))) continue;
					if (sameNames(x.names, t.items.map((i) => i.name))) near.push({ x, t });
				}
			}
			for (const { x, t } of near) if (near.filter((n) => n.x === x || n.t === t).length === 1) take(x.o, t, by);
		};
		only('partner', (o, t, after) => t.partner.id === o.partner && after > -10 * MINUTE && after < DAY);
		only('time', (o, t, after) => !t.partner.id && t.me.sure && t.me.id === account && t.joined !== null && after > -2 * MINUTE && after < 120 * MINUTE && o.updated < t.updated + 10 * MINUTE);
		return found;
	}

	// ───────── bought and sold ─────────

	const sameItem = (a, b) => a.name === b.name && (a.fingerprint && b.fingerprint ? a.fingerprint === b.fingerprint : a.record !== null && a.record === b.record);

	/**
	 * Purchase and sale of the same physical item: trade id → the other trade. Only when it is certain: the item's last move
	 * before the sale was a purchase, and not a second one in a row. Amounts of several items cannot be split.
	 */
	function link(trades) {
		const at = (t) => t.joined ?? t.created;
		const moves = new Map();
		for (const t of trades) {
			if (!t.done || at(t) === null) continue;
			for (const it of t.items) for (const k of [it.fingerprint && `f ${it.fingerprint}`, it.record && `r ${it.record}`]) if (k) moves.set(k, [...(moves.get(k) ?? []), { t, it }]);
		}
		const links = new Map();
		for (const sale of trades) {
			if (sale.side !== 'sale' || !sale.done || at(sale) === null || sale.items.length !== 1) continue;
			const [it] = sale.items;
			const same = [...(moves.get(`f ${it.fingerprint}`) ?? []), ...(moves.get(`r ${it.record}`) ?? [])].filter((m) => m.t !== sale && at(m.t) < at(sale) && sameItem(m.it, it));
			const [last, earlier] = [...new Set(same.map((m) => m.t))].sort((a, b) => at(b) - at(a));
			if (last?.side !== 'purchase' || last.items.length !== 1 || earlier?.side === 'purchase') continue;
			links.set(sale.id, last);
			links.set(last.id, sale);
		}
		return links;
	}
	/** Coins won or lost with the item, after fees; null until both amounts are final. */
	function profit(trade, other) {
		const [sale, purchase] = trade.side === 'sale' ? [trade, other] : [other, trade];
		return sale?.final && sale.net !== null && purchase?.net != null && sale.currency === purchase.currency ? round(sale.net - purchase.net) : null;
	}

	/** "1,234.50 coins", or null. CSGORoll calls its coins TKN; other units stay as they are. */
	function money(value, currency, { sign = false } = {}) {
		if (value === null || value === undefined) return null;
		const n = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		const s = value < 0 ? '−' : sign && value > 0 ? '+' : '';
		return `${s}${n} ${currency === 'TKN' ? 'coins' : (currency ?? '')}`.trim();
	}

	RH.rollTrades = { normalize, pair, link, profit, money, statusLabel, sideOf };
})();
