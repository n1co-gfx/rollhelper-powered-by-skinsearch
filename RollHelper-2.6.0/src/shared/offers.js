// Trade history: Steam's trade offers, and what became of their trades. No browser or network code; tests/offers.test.mjs runs it.
// What CSGORoll knows about them is in roll-trades.js.
(function () {
	const RH = (globalThis.RH ??= {});
	const CS2 = 730;
	const DAY = 86_400_000;

	/** Steam's ETradeOfferState. group: done, open or closed (nothing changed hands). */
	const STATES = {
		2: ['Open', 'open'],
		3: ['Accepted', 'done'],
		4: ['Countered', 'closed'],
		5: ['Expired', 'closed'],
		6: ['Cancelled', 'closed'],
		7: ['Declined', 'closed'],
		8: ['Items no longer available', 'closed'],
		9: ['Waiting for confirmation', 'open'],
		10: ['Cancelled', 'closed'],
		11: ['Accepted, on hold', 'done'],
		12: ['Reversed', 'reversed'],
	};
	/** Steam's ETradeStatus, where it says more than the offer: an offer stays accepted when its trade is undone. */
	const UNDONE = {
		4: ['Trade failed', 'closed'],
		5: ['Partly reversed by Steam Support', 'reversed'],
		6: ['Reversed by Steam Support', 'reversed'],
		7: ['Partly reversed by Steam Support', 'reversed'],
		8: ['Trade failed', 'closed'],
		9: ['Trade failed', 'closed'],
		11: ['Trade hold cancelled', 'closed'],
		12: ['Reversed', 'reversed'],
	};
	/** Did the other side accept it, whatever happened later? */
	const went = (n) => n === 3 || n === 11 || n === 12;

	/** What to show. `until`: the end of Steam's trade protection, while it runs. `rollTrade`: the CSGORoll trade, if any. */
	function state(offer, rollTrade = null, now = Date.now()) {
		const undone = went(offer.state) ? UNDONE[offer.trade?.status] : null;
		let [label, group] = undone ?? STATES[offer.state] ?? ['Status not known', null];
		if (group === 'done' && rollTrade?.reversed) [label, group] = ['Reversed on CSGORoll', 'reversed'];
		const ends = offer.trade?.settles ?? offer.settles;
		const until = group === 'done' && ends > now ? ends : null;
		return { label: until && offer.state === 3 ? 'Accepted, protected' : label, group, until };
	}

	// Steam calls every Doppler phase by the same name; only the picture differs. A picture's address is the game's file path
	// ("econ/default_generated/weapon_knife_karambit_am_doppler_phase2_light…") behind a fixed XOR key. This is the key from byte
	// 64 on, where the weapon's name starts. Found and checked on 2026-12-04 with 5,783 pictures, among them every Doppler.
	const PICTURE = /^i0CoZ/;
	const KEY_START = 64;
	const KEY = 'e7948a3987217d91fef6809d423b8f92ce08c40d4090f36e07f0a18e16d081092f49d3f57d47d35de5faef99414ba75e36103aa2'.match(/../g).map((h) => parseInt(h, 16));
	const GEMS = { ruby: 'Ruby', sapphire: 'Sapphire', blackpearl: 'Black Pearl', emerald: 'Emerald' };

	/** "Phase 2", "Ruby" … or null when the picture does not say. */
	function phase(icon) {
		if (!PICTURE.test(icon ?? '')) return null;
		let bytes;
		try {
			bytes = atob(icon.replaceAll('-', '+').replaceAll('_', '/'));
		} catch {
			return null;
		}
		const path = KEY.map((k, i) => String.fromCharCode(bytes.charCodeAt(KEY_START + i) ^ k)).join('');
		const m = path.match(/_am_(?:(?:gamma_)?doppler_phase([1-4])|(ruby|sapphire|blackpearl|emerald)_)/);
		return m ? (m[1] ? `Phase ${m[1]}` : GEMS[m[2]]) : null;
	}

	/** The item's name on Skin Search: Steam's, and for a Doppler the phase behind it. */
	function skinName(name, icon) {
		const p = / Doppler \(/.test(name) ? phase(icon) : null;
		return p ? `${name} - ${p}` : name;
	}

	const steamId = (accountId) => (76561197960265728n + BigInt(accountId)).toString();
	const time = (seconds) => (Number(seconds) > 0 ? Number(seconds) * 1000 : null);

	/** Name and picture from one of Steam's descriptions. */
	function look(d, cs2) {
		const steamName = d?.market_hash_name || d?.name || null;
		const icon = /^[\w\-/.]+$/.test(d?.icon_url ?? '') ? d.icon_url : null;
		return { name: steamName && cs2 ? skinName(steamName, icon) : steamName, icon };
	}
	/** The same items become one line with an amount and Steam's item ids. */
	function group(lines) {
		const all = new Map();
		for (const l of lines) {
			const key = l.name ? `${l.cs2} ${l.name}` : l.cls;
			const same = all.get(key);
			if (same) all.set(key, { ...same, icon: same.icon ?? l.icon, amount: same.amount + l.amount, assets: [...same.assets, ...l.assets] });
			else all.set(key, l);
		}
		return [...all.values()];
	}
	/** `cls`: Steam's number for the kind of item, "730_310777185". The instance (stickers, trade lock) never changes the name. */
	const items = (assets, descriptions) =>
		group(
			(assets ?? []).map((a) => {
				const cls = `${a.appid}_${a.classid}`;
				const cs2 = Number(a.appid) === CS2;
				return { ...look(descriptions.get(cls), cs2), cls, cs2, amount: Math.max(1, Number(a.amount) || 1), assets: [String(a.assetid ?? '')] };
			}),
		);
	const byClass = (descriptions) => new Map((descriptions ?? []).map((d) => [`${d.appid}_${d.classid}`, d]));

	// Steam leaves the descriptions of many past offers out. They are looked up by the items' class and added here.
	const nameless = (lines) => lines.filter((l) => !l.name).length;
	const missing = (offers) => [...new Set(offers.flatMap((o) => [...o.gave, ...o.got]).filter((l) => !l.name && /^\d+_\d+$/.test(l.cls)).map((l) => l.cls))];
	/** `classes`: class → Steam's description. */
	function describe(offers, classes) {
		const fill = (lines) => (lines.some((l) => !l.name && classes.has(l.cls)) ? group(lines.map((l) => (l.name ? l : { ...l, ...look(classes.get(l.cls), l.cs2) }))) : lines);
		return offers.map((o) => {
			const [gave, got] = [fill(o.gave), fill(o.got)];
			return gave === o.gave && got === o.got ? o : { ...o, gave, got };
		});
	}

	/** Steam's answer to GetTradeOffers → offers. Whoever made the offer decides: sent or incoming. */
	function normalize(response) {
		const descriptions = byClass(response.descriptions);
		const read = (list, sent) =>
			(list ?? []).map((o) => ({
				id: String(o.tradeofferid),
				sent,
				state: Number(o.trade_offer_state),
				partner: steamId(o.accountid_other),
				gave: items(o.items_to_give, descriptions),
				got: items(o.items_to_receive, descriptions),
				created: time(o.time_created),
				updated: time(o.time_updated) ?? time(o.time_created),
				tradeId: o.tradeid ? String(o.tradeid) : null,
				settles: time(o.settlement_date),
			}));
		return [...read(response.trade_offers_sent, true), ...read(response.trade_offers_received, false)];
	}

	/** Every offer once, the newer answer wins. Item names Steam has forgotten since and the trade's result are kept. Newest first. */
	function merge(known, loaded) {
		const all = new Map(known.map((o) => [o.id, o]));
		for (const o of loaded) {
			const old = all.get(o.id);
			const keep = (side) => (old?.[side].length && nameless(old[side]) < nameless(o[side]) ? old[side] : o[side]);
			all.set(o.id, { ...o, gave: keep('gave'), got: keep('got'), ...(old?.trade && { trade: old.trade }) });
		}
		return [...all.values()].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0) || (BigInt(b.id) > BigInt(a.id) ? 1 : -1));
	}

	// ───────── reversed or not ─────────

	/** Accepted offers whose trade can still change or was never looked at, newest first; the never seen ones first. */
	const unsettled = (offers) => offers.filter((o) => went(o.state) && o.tradeId && !o.trade?.final).sort((a, b) => !!a.trade - !!b.trade || b.updated - a.updated);

	/**
	 * Puts a page of GetTradeHistory on the offers. `from`: the time it was asked for (ms), so offers between there and its
	 * end are answered, even when Steam left one out. Item names the offer came without are taken from there too.
	 */
	function settle(offers, page, from, now = Date.now()) {
		const trades = new Map((page.trades ?? []).map((t) => [String(t.tradeid), t]));
		const last = page.more && page.trades?.length ? time(page.trades.at(-1).time_init) : 0;
		const answered = new Set();
		const descriptions = byClass(page.descriptions);
		const better = (lines, assets) => {
			const other = items(assets, descriptions);
			return other.length && (!lines.length || nameless(other) < nameless(lines)) ? other : lines;
		};
		const next = offers.map((o) => {
			if (!went(o.state) || !o.tradeId || o.trade?.final) return o;
			const t = trades.get(o.tradeId);
			if (!t && (o.updated > from || o.updated < last)) return o;
			answered.add(o.id);
			// Steam did not list it; after a month nothing changes any more
			if (!t) return o.updated < now - 30 * DAY ? { ...o, trade: { ...o.trade, final: true } } : o;
			const status = Number(t.status);
			const settles = time(t.time_settlement) ?? o.settles;
			// trades can be reversed for seven days
			const over = status === 3 && now > (settles ?? Math.max(o.updated, time(t.time_init) ?? 0) + 8 * DAY) + DAY / 24;
			return { ...o, gave: better(o.gave, t.assets_given), got: better(o.got, t.assets_received), trade: { status, settles, final: over || status in UNDONE } };
		});
		return { offers: next, answered };
	}

	/**
	 * direction: '', 'in' or 'sent'. status: '' or a group. source: '', 'sale', 'purchase' or 'other' (not from CSGORoll).
	 * Every word has to be in an item, the partner, or the id of the offer or the CSGORoll trade.
	 */
	function filter(offers, { direction = '', status = '', source = '', search = '' }, names = {}, pairs = new Map()) {
		const words = search.toLowerCase().split(/\s+/).filter(Boolean);
		return offers.filter((o) => {
			const trade = pairs.get(o.id)?.trade;
			if (direction && o.sent !== (direction === 'sent')) return false;
			if (status && state(o, trade).group !== status) return false;
			if (source && (trade?.side ?? 'other') !== source) return false;
			const all = [...o.gave, ...o.got].map((i) => i.name).concat(names[o.partner], o.partner, o.id, trade?.partner.name, trade?.shortId, trade?.items.map((i) => i.name)).flat().filter(Boolean).join('\n').toLowerCase();
			return words.every((w) => all.includes(w));
		});
	}

	RH.offers = { normalize, merge, missing, describe, filter, state, went, unsettled, settle, phase, skinName };
})();
