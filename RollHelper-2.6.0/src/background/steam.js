// Steam: trade offers and the web API token, with the cookies of the signed-in browser.
(function () {
	const RH = (globalThis.RH ??= {});
	const ORIGIN = 'https://steamcommunity.com';
	const RULE_ID = 9999;
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));

	async function session() {
		const cookies = await chrome.cookies.getAll({ domain: 'steamcommunity.com' });
		const sessionId = cookies.find((c) => c.name === 'sessionid')?.value;
		if (!sessionId) throw new Error('Not signed in to Steam in this browser');
		return { sessionId, cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') };
	}

	// Steam checks the Referer, which only a network rule can set. One request at a time: they share the rule.
	let queue = Promise.resolve();
	function post(path, { referer, cookie, body }) {
		const run = async () => {
			const url = ORIGIN + path;
			await chrome.declarativeNetRequest.updateSessionRules({
				removeRuleIds: [RULE_ID],
				addRules: [
					{
						id: RULE_ID,
						priority: 1,
						action: {
							type: 'modifyHeaders',
							requestHeaders: [
								{ header: 'Cookie', operation: 'set', value: cookie },
								{ header: 'Referer', operation: 'set', value: ORIGIN + referer },
							],
						},
						condition: { urlFilter: `|${url}`, resourceTypes: ['xmlhttprequest'], tabIds: [chrome.tabs.TAB_ID_NONE] },
					},
				],
			});
			try {
				const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
				return { status: res.status, text: await res.text() };
			} finally {
				await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE_ID] });
			}
		};
		const result = queue.then(run);
		queue = result.catch(() => {});
		return result;
	}

	// ───────── web API token ─────────
	// Steam's old address for it (pointssummary/ajaxgetasyncconfig) has been empty since November 2026. The token is the
	// second half of the sign-in cookie, "<steam id>||<token>", and lasts about 24 hours.

	const STORE = 'https://store.steampowered.com/';
	/** Gives the store a fresh sign-in cookie, as long as this browser is still signed in to Steam. */
	const RENEW = `https://login.steampowered.com/jwt/refresh?redir=${encodeURIComponent(STORE)}`;
	const RENEW_BELOW_MS = 2 * 3_600_000;

	/** { token, steamId, expiresAt } from the cookie's value, or null when it is missing, malformed or expired. */
	RH.parseSteamLogin = (value, now = Date.now()) => {
		try {
			const token = decodeURIComponent(value).split('||')[1];
			const { sub, exp } = JSON.parse(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
			return /^\d{17}$/.test(sub) && exp * 1000 > now ? { token, steamId: sub, expiresAt: exp * 1000 } : null;
		} catch {
			return null;
		}
	};

	/** The sign-ins of the store and the community that still work, the store's first. */
	async function logins() {
		const cookies = await Promise.all([STORE, `${ORIGIN}/`].map((url) => chrome.cookies.get({ url, name: 'steamLoginSecure' })));
		return cookies.map((c) => RH.parseSteamLogin(c?.value)).filter(Boolean);
	}

	/** The token of this Steam account. Never another account's: the browser may be signed in to a different one. */
	async function token(steamId) {
		const find = async (minMs) => (await logins()).find((l) => l.steamId === steamId && l.expiresAt - Date.now() > minMs)?.token;

		const good = await find(RENEW_BELOW_MS);
		if (good) return good;

		await fetch(RENEW, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(20_000) }).catch(() => {});
		const renewed = await find(RENEW_BELOW_MS);
		if (renewed) return renewed;

		// the same as a page, in a background tab that closes itself
		const tab = await chrome.tabs.create({ url: RENEW, active: false });
		try {
			for (let i = 0; i < 40; i++) {
				await wait(500);
				const opened = await find(RENEW_BELOW_MS);
				if (opened) return opened;
				if ((await chrome.tabs.get(tab.id)).status === 'complete' && i > 5) break;
			}
		} finally {
			chrome.tabs.remove(tab.id).catch(() => {});
		}

		// not renewed, but still good for a while
		const rest = await find(0);
		if (rest) return rest;
		throw new Error(
			(await logins()).length
				? 'This browser is signed in to another Steam account than the one on CSGORoll.'
				: 'This browser is not signed in to Steam. Sign in on store.steampowered.com.',
		);
	}

	// ───────── trade offers, for the trade history ─────────

	/** The sign-in to read offers with: the community's, else the store's. Renewed by a request only, never in a tab. */
	async function reader(steamId = null) {
		const find = async () => (await logins()).reverse().find((l) => !steamId || l.steamId === steamId) ?? null;
		const now = await find();
		if (now) return now;
		await fetch(RENEW, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(20_000) }).catch(() => {});
		return find();
	}

	/** Asks Steam as this account. Only a GET: nothing can change an offer here. */
	async function read(method, steamId, params, { service = 'IEconService', field = 'response' } = {}) {
		const login = await reader(steamId);
		if (!login) throw new Error('This browser is no longer signed in to that Steam account. Refresh to try again.');
		const query = new URLSearchParams({ access_token: login.token, ...params });
		let res;
		let data = null;
		// the address holds the token: it must not get into a message
		try {
			res = await fetch(`https://api.steampowered.com/${service}/${method}/v1/?${query}`, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30_000) });
			data = await res.json().catch(() => null);
		} catch {
			throw new Error('Steam did not answer. Try again.');
		}
		if (res.status === 401 || res.status === 403) throw new Error('Steam did not accept the sign-in of this browser. Open steamcommunity.com, then refresh.');
		if (res.status === 429) throw new Error('Steam wants a short break. Try again in a few minutes.');
		const result = res.headers.get('x-eresult');
		const failed = result && result !== '1' && !Object.keys(data?.[field] ?? {}).length;
		if (!res.ok || !data?.[field] || failed) throw new Error(`Steam could not send your trades (${res.ok ? `result ${result ?? 'unknown'}` : res.status}).`);
		return data[field];
	}

	/** One page of the account's offers, incoming and sent, of every status. */
	const offers = (steamId, cursor = 0) =>
		read('GetTradeOffers', steamId, {
			get_sent_offers: '1',
			get_received_offers: '1',
			get_descriptions: '1',
			language: 'english',
			active_only: '0',
			historical_only: '0',
			time_historical_cutoff: String(Math.floor(Date.now() / 1000) + 31_536_000),
			cursor: String(Number(cursor) || 0),
		});

	/**
	 * Up to 100 finished trades, the newest before `before` (seconds) first. An offer stays "accepted" when its trade is
	 * reversed; only this list says so. Steam allows it about four times a minute.
	 */
	const trades = (steamId, before) =>
		read('GetTradeHistory', steamId, {
			max_trades: '100',
			get_descriptions: '1',
			language: 'english',
			include_failed: '1',
			include_total: '0',
			...(Number(before) > 0 && { start_after_time: String(Math.floor(before)) }),
		});

	/** Names and pictures of up to 100 kinds of items of one game, as Steam's descriptions. `classes`: "730_310777185". */
	async function items(steamId, classes) {
		const ids = classes.map((c) => c.split('_')).filter(([app]) => app === classes[0].split('_')[0]);
		const params = { appid: ids[0][0], language: 'english', class_count: String(ids.length) };
		ids.forEach(([, id], i) => (params[`classid${i}`] = id));
		const result = await read('GetAssetClassInfo', steamId, params, { service: 'ISteamEconomy', field: 'result' });
		return Object.values(result)
			.filter((d) => d?.classid)
			.map((d) => ({ appid: ids[0][0], classid: d.classid, market_hash_name: d.market_hash_name, name: d.name, icon_url: d.icon_url }));
	}

	RH.steam = {
		token,
		offers,
		trades,
		items,
		/** The Steam account this browser is signed in to, or null. */
		account: async () => (await reader())?.steamId ?? null,

		/** Offers one item to the buyer's trade link; returns the offer's id. */
		async sendOffer({ assetId, tradeUrl, message }) {
			const link = new URL(tradeUrl);
			const partner = link.searchParams.get('partner');
			const token = link.searchParams.get('token');
			if (!/^\d+$/.test(partner ?? '') || !token) throw new Error('The trade link is not valid');
			const { sessionId, cookie } = await session();
			const res = await post('/tradeoffer/new/send', {
				cookie,
				referer: `/tradeoffer/new/?partner=${partner}&token=${encodeURIComponent(token)}`,
				body: new URLSearchParams({
					sessionid: sessionId,
					serverid: '1',
					partner: (76561197960265728n + BigInt(partner)).toString(),
					tradeoffermessage: message ?? '',
					json_tradeoffer: JSON.stringify({
						newversion: true,
						version: 4,
						me: { assets: [{ appid: 730, contextid: '2', amount: 1, assetid: assetId }], currency: [], ready: false },
						them: { assets: [], currency: [], ready: false },
					}),
					captcha: '',
					trade_offer_create_params: JSON.stringify({ trade_offer_access_token: token }),
				}),
			});
			let data = null;
			try {
				data = JSON.parse(res.text);
			} catch {
				// Steam's error pages are not JSON
			}
			if (!data?.tradeofferid) throw new Error(data?.strError || `Steam refused the offer (${res.status})`);
			return data.tradeofferid;
		},

		/** False when the offer was already accepted, cancelled or declined. */
		async cancelOffer(offerId) {
			const { sessionId, cookie } = await session();
			const res = await post(`/tradeoffer/${encodeURIComponent(offerId)}/cancel`, { cookie, referer: `/tradeoffer/${offerId}/`, body: new URLSearchParams({ sessionid: sessionId }) });
			if (res.status === 200) return true;
			if (res.status === 500 || res.text.includes('"success"')) return false;
			throw new Error(`Steam did not cancel the offer (${res.status})`);
		},
	};
})();
