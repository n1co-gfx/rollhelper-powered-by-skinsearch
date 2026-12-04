// The live connection to CSGORoll (graphql-transport-ws).
(function () {
	const RH = globalThis.RH;
	const URL = 'wss://router.csgoroll.com/ws';
	const FIELDS = `trade { ...SimpleTrade __typename } __typename`;
	const TRADE = `fragment SimpleTrade on Trade { id depositorLastActiveAt markupPercent totalValue avgPaintWear hasStickers tradeItems { ...SimpleTradeItem __typename } trackingType avgPaintWearRange { min max __typename } canJoinAfter depositor { id steamDisplayName steamId __typename } suspectedTraderCanJoinAfter status steamAppName customValue createdAt updatedAt canJoin expiresAt withdrawer { id steamId steamDisplayName steamLevel avatar steamRegistrationDate name __typename } joinedAt cancelReason withdrawerSteamTradeUrl __typename } fragment SimpleTradeItem on TradeItem { id marketName markupPercent customValue steamExternalAssetId itemVariant { ...SimpleTradeItemVariant __typename } stickers { ...SimpleTradeItemSticker __typename } value patternPercentage __typename } fragment SimpleTradeItemVariant on ItemVariant { brand color name iconUrl rarity depositable itemId id value currency externalId __typename } fragment SimpleTradeItemSticker on TradeItemSticker { imageUrl id name color wear brand __typename }`;
	// No userId, as in RollHelper 1.x (its id was never filled in): the trades of everybody arrive, and trades.js picks the user's own.
	const SUBSCRIPTIONS = [
		{
			operationName: 'OnUpdateUserTrade',
			query: `subscription OnUpdateUserTrade($status: TradeStatus, $userId: ID, $maxAvgPaintWear: UnsignedFloat, $minAvgPaintWear: UnsignedFloat, $activeSince: SequelizeDate, $activeUntil: SequelizeDate, $trackingTypeGroup: TradeTrackingTypeGroup, $categoryIds: [ID!], $stickersAppliedCount: Int, $rarities: [String!]) { updateTrade( status: $status userId: $userId maxAvgPaintWear: $maxAvgPaintWear minAvgPaintWear: $minAvgPaintWear activeSince: $activeSince activeUntil: $activeUntil trackingTypeGroup: $trackingTypeGroup categoryIds: $categoryIds stickersAppliedCount: $stickersAppliedCount rarities: $rarities ) { ${FIELDS} } } ${TRADE}`,
		},
		{
			operationName: 'OnCreateTrade',
			query: `subscription OnCreateTrade { createTrades { trades { ...SimpleTrade __typename } __typename } } ${TRADE}`,
		},
	];
	const RETRY_MS = 60_000;
	const RETRY_MAX_MS = 85_000;

	let failures = 0;

	function connect() {
		const socket = new WebSocket(URL, 'graphql-transport-ws');
		let ping = null;
		const send = (msg) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(msg));

		socket.onopen = () => {
			send({ type: 'connection_init' });
			ping = setInterval(() => send({ type: 'ping' }), 30_000);
		};
		socket.onmessage = async ({ data }) => {
			let msg;
			try {
				msg = JSON.parse(data);
			} catch {
				return;
			}
			if (msg.type === 'ping') return void send({ type: 'pong' });
			if (msg.type === 'connection_ack') {
				failures = 0;
				RH.trades.reset();
				for (const s of SUBSCRIPTIONS) {
					send({ id: crypto.randomUUID(), type: 'subscribe', payload: { variables: {}, extensions: {}, ...s } });
					await RH.wait(1000);
				}
				RH.log('note', 'Connected to CSGORoll. This tab handles your trades; keep it open.');
				return;
			}
			if (msg.type === 'error') return RH.log('error', `CSGORoll refused a subscription: ${JSON.stringify(msg.payload)}`);
			const { createTrades, updateTrade } = msg.payload?.data ?? {};
			for (const trade of createTrades?.trades ?? []) if (trade.status === 'LISTED') RH.decay.onListed(trade);
			if (updateTrade?.trade) RH.trades.onUpdate(updateTrade.trade);
		};
		// an error is always followed by close
		socket.onclose = ({ code }) => {
			clearInterval(ping);
			const delay = Math.min(RETRY_MS * 2 ** failures++, RETRY_MAX_MS);
			RH.log('error', `Connection to CSGORoll closed (${code}). Connecting again in ${delay / 1000} s`);
			setTimeout(connect, delay);
		};
	}
	RH.connect = connect;
})();
