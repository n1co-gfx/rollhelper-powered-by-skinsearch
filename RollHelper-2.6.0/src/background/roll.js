// CSGORoll's own API, called with the cookies of the signed-in browser.
(function () {
	const RH = (globalThis.RH ??= {});

	const TRADE = `fragment SimpleTrade on Trade { id depositorLastActiveAt markupPercent totalValue avgPaintWear hasStickers tradeItems { ...SimpleTradeItem __typename } trackingType avgPaintWearRange { min max __typename } canJoinAfter depositor { id steamDisplayName steamId __typename } suspectedTraderCanJoinAfter status steamAppName customValue createdAt updatedAt canJoin expiresAt withdrawer { id steamId steamDisplayName steamLevel avatar steamRegistrationDate name __typename } joinedAt cancelReason withdrawerSteamTradeUrl __typename } fragment SimpleTradeItem on TradeItem { id marketName markupPercent customValue steamExternalAssetId itemVariant { ...SimpleTradeItemVariant __typename } stickers { ...SimpleTradeItemSticker __typename } value patternPercentage __typename } fragment SimpleTradeItemVariant on ItemVariant { brand color name iconUrl rarity depositable itemId id value currency externalId __typename } fragment SimpleTradeItemSticker on TradeItemSticker { imageUrl id name color wear brand __typename }`;

	const ENDPOINTS = {
		'www.csgoroll.com': 'https://router.csgoroll.com/graphql',
		'www.csgoroll.gg': 'https://router.csgoroll.gg/graphql',
		'www.csgorolltr.com': 'https://router.csgorolltr.com/graphql',
	};

	async function post(host, operationName, query, variables, signal) {
		const url = ENDPOINTS[host];
		if (!url) throw new Error(`Not a CSGORoll address: ${host}`);
		const res = await fetch(url, {
			method: 'POST',
			headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json' },
			credentials: 'include',
			body: JSON.stringify({ operationName, variables, query }),
			signal,
		});
		const body = await res.json().catch(() => null);
		return { res, data: body?.data, message: body?.errors?.map((e) => e.message).join('; ') };
	}

	/** `host` is the CSGORoll address the request came from. Throws with CSGORoll's own message when it refuses. */
	async function query(host, operationName, query, variables) {
		const { res, data, message } = await post(host, operationName, query, variables);
		if (message) throw new Error(message);
		if (!res.ok || !data) throw new Error(`CSGORoll answered ${res.status}`);
		return data;
	}

	/** Every page of a list. */
	async function all(host, name, text, variables, field) {
		const nodes = [];
		for (let after = null; ; ) {
			const list = (await query(host, name, text, after ? { ...variables, after } : variables))[field];
			nodes.push(...list.edges.map((e) => e.node));
			if (!list.pageInfo.hasNextPage || !list.pageInfo.endCursor) return nodes;
			after = list.pageInfo.endCursor;
		}
	}

	// ───────── the user's own trades, for the trade history. Only queries: nothing here can change a trade. ─────────

	// The fields are those of CSGORoll's own pages (player/<id>/trades and the trade window).
	const ACCOUNT = 'account { ... on UserSteam { displayName steamId64 } }';
	const PAST_TRADE = `id status currency totalValue markupPercent createdAt updatedAt joinedAt cancelReason depositorUserId withdrawerUserId withdrawerSteamTradeUrl depositor { id steamId steamDisplayName } withdrawer { id steamId steamDisplayName } depositorUserAccount { ${ACCOUNT} } withdrawerUserAccount { ${ACCOUNT} }`;
	const PAST_ITEM = 'marketName value markupPercent itemVariant { id externalId iconUrl value currency }';
	const FULL = `${PAST_TRADE} steamTradeOfferId steamOfferId tradeItems { ${PAST_ITEM} steamExternalAssetId stickers { name } steamExternalAsset { assetId steamInspectItem { defIndex paintIndex paintSeed paintWear } } } walletChanges(first: 50) { pageInfo { hasNextPage } edges { node { type valueChange currency userId wallet { userId } } } }`;
	/** When CSGORoll refuses the full one: without fees, profit, pattern and offer ids. */
	const SHORT = `${PAST_TRADE} tradeItems { ${PAST_ITEM} steamExternalAsset { assetId steamInspectItem { paintWear } } }`;
	const pastTrades = (fields) =>
		`query P2PTrades($userId: ID!, $statuses: [TradeStatus!], $first: PaginationAmount, $orderBy: [TradeOrderBy], $updatedAtMaxDate: SequelizeDate) { currentUser { id } trades(userId: $userId, statuses: $statuses, first: $first, orderBy: $orderBy, updatedAtMaxDate: $updatedAtMaxDate) { pageInfo { hasNextPage } edges { node { ${fields} } } } }`;
	/** Everything but LISTED: an item on the market has no Steam offer yet. */
	const STATUSES = ['JOINED', 'PROCESSING', 'PENDING_COMPLETE', 'PENDING_STEAM_EXTERNAL_ASSETS', 'COMPLETED', 'COMPLETED_PROTECTED', 'COMPLETED_PRIVATE', 'COMPLETED_WITH_STORAGE_UNIT', 'COOLDOWN', 'DISPUTED', 'FROZEN', 'CANCELLED'];

	async function read(host, name, text, variables) {
		let answer;
		try {
			answer = await post(host, name, text, variables, AbortSignal.timeout(30_000));
		} catch {
			throw new Error('CSGORoll did not answer. Try again.');
		}
		const { status } = answer.res;
		if (!answer.data && !answer.message) {
			throw new Error(
				status === 403
					? 'CSGORoll blocks requests from this browser or connection at the moment (403). Open CSGORoll and see what it says.'
					: status === 429
						? 'CSGORoll wants a short break. Try again in a few minutes.'
						: `CSGORoll answered with an error (${status}).`,
			);
		}
		return answer;
	}

	/** Where this browser is signed in to CSGORoll: { host, id, name }, or null. Open tabs first. */
	async function session() {
		const tabs = await chrome.tabs.query({ url: RH.ROLL_PAGES });
		const open = tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)).map((t) => new URL(t.url).hostname);
		let problem = null;
		for (const host of new Set([...open, ...Object.keys(ENDPOINTS)])) {
			try {
				// nobody can be signed in at an address this browser has no cookie of
				if (!(await chrome.cookies.getAll({ url: ENDPOINTS[host] })).length) continue;
				const { data } = await read(host, 'CurrentUser', 'query CurrentUser { currentUser { id name displayName } }', {});
				const me = data?.currentUser;
				if (me) return { host, id: me.id, name: me.displayName || me.name || null };
			} catch (err) {
				problem ??= err;
			}
		}
		if (problem) throw problem;
		return null;
	}

	/** Up to 50 of the user's trades, last changed first, from `before` (ms) back. `userId`: who was signed in when it was answered. */
	async function trades(host, userId, before) {
		const variables = { userId, statuses: STATUSES, first: 50, orderBy: ['UPDATED_AT_DESC'], updatedAtMaxDate: before ? new Date(before).toISOString() : undefined };
		let answer = await read(host, 'P2PTrades', pastTrades(FULL), variables);
		const limited = !answer.data?.trades;
		if (limited) answer = await read(host, 'P2PTrades', pastTrades(SHORT), variables);
		const { data, message } = answer;
		if (data && data.currentUser?.id !== userId) throw new Error('This browser is no longer signed in to that CSGORoll account. Refresh to try again.');
		if (!data?.trades) throw new Error(`CSGORoll did not send your trades${message ? `: ${message}` : '.'}`);
		return { nodes: data.trades.edges.map((e) => e?.node).filter((n) => n?.id), more: !!data.trades.pageInfo?.hasNextPage, limited };
	}

	RH.roll = {
		session,
		trades,
		async me(host) {
			const { currentUser } = await query(
				host,
				'CurrentUser',
				`query CurrentUser { currentUser { id steamId steamAccessToken steamAccessTokenExpiresAt __typename } }`,
				{},
			);
			if (!currentUser) return null;
			// the token itself stays here
			return { id: currentUser.id, steamId: currentUser.steamId, tokenExpiresAt: currentUser.steamAccessToken ? currentUser.steamAccessTokenExpiresAt : null };
		},

		/** The tradable items in the user's Steam inventory, as CSGORoll sees them. */
		async inventory(host, userId) {
			const nodes = await all(
				host,
				'steamInventoryItems',
				`query steamInventoryItems($after: String, $first: PaginationAmount, $steamAppName: SteamAppName = CSGO, $userId: ID) { steamInventoryItems(after: $after first: $first steamAppName: $steamAppName userId: $userId) { pageInfo { hasNextPage endCursor } edges { node { tradable steamExternalAssetId steamItemIdentifiers { assetId } itemVariant { externalId itemId } } } } }`,
				{ steamAppName: 'CSGO', first: 250, userId, after: '' },
				'steamInventoryItems',
			);
			return nodes
				.filter((n) => n.tradable === true)
				.map((n) => ({ steamExternalId: n.steamExternalAssetId, assetId: n.steamItemIdentifiers.assetId, itemId: n.itemVariant.itemId, marketName: n.itemVariant.externalId }));
		},

		listedTrades: (host, userId) =>
			all(
				host,
				'UserTradeList',
				`query UserTradeList($first: PaginationAmount, $after: String, $orderBy: [TradeOrderBy], $statuses: TradeStatus, $userId: ID) { trades(first: $first, after: $after, orderBy: $orderBy, status: $statuses, userId: $userId) { edges { node { ...SimpleTrade __typename } __typename } pageInfo { hasNextPage endCursor __typename } __typename } } ${TRADE}`,
				{ first: 250, orderBy: ['ID_DESC'], statuses: 'LISTED', userId },
				'trades',
			),

		async accept(host, tradeId) {
			const data = await query(
				host,
				'ProcessTrade',
				`mutation ProcessTrade($input: ProcessTradeInput!) { processTrade(input: $input) { trade { id status totalValue updatedAt expiresAt withdrawerSteamTradeUrl __typename } __typename } }`,
				{ input: { tradeId } },
			);
			return data.processTrade.trade;
		},

		async cancel(host, tradeId) {
			const data = await query(
				host,
				'CancelTrade',
				`mutation CancelTrade($input: CancelTradeInput!) { cancelTrade(input: $input) { trade { id cancelReason expiresAt status totalValue __typename } __typename } }`,
				{ input: { tradeId } },
			);
			return data.cancelTrade.trade;
		},

		async list(host, { assetId, itemVariantId, value }) {
			const data = await query(
				host,
				'createTrades',
				`mutation createTrades($input: CreateTradesInput!) { createTrades(input: $input) { trades { ...SimpleTrade __typename } __typename } } ${TRADE}`,
				{ input: { tradeItemsList: [[{ assetId, itemVariantId, value }]], trackByUniqueId: true, visualRecaptcha: null } },
			);
			const trade = data.createTrades.trades?.[0];
			if (!trade) throw new Error('CSGORoll did not list the item');
			return trade;
		},

		async saveSteamToken(host, steamId, accessToken) {
			const data = await query(
				host,
				'changeSteamAccessToken',
				`mutation changeSteamAccessToken($input: UpdateSteamAccessTokenInput!) { updateSteamAccessToken(input: $input) { success __typename } }`,
				{ input: { steamId, accessToken } },
			);
			if (!data.updateSteamAccessToken?.success) throw new Error('CSGORoll did not accept the Steam token');
		},

		applyReferral: (host) =>
			query(
				host,
				'applyPromoCodeTimer',
				`mutation applyPromoCodeTimer($input: ApplyPromoCodeInput!) { applyPromoCodeTimer(input: $input) { promoCode secondsLeft status __typename } }`,
				{ input: { code: RH.REFERRAL_CODE } },
			),
	};
})();
