// What happens when one of the user's trades changes on CSGORoll.
(function () {
	const RH = globalThis.RH;
	const RELIST_AFTER_COOLDOWN = 45 * 60_000;

	/** The last status per trade, and the last one acted on (trade id → status): a repeated message does nothing. */
	const status = new Map();
	const handled = new Map();
	/** Trades being accepted or sent right now, so a message repeated after a reconnect cannot start it a second time. */
	const busy = new Set();
	const once = async (key, fn) => {
		if (busy.has(key)) return;
		busy.add(key);
		try {
			await fn();
		} finally {
			busy.delete(key);
		}
	};
	/** true: the user sells, false: the user buys, null: somebody else's trade. */
	RH.isSelling = (trade, myId) => {
		if (trade.withdrawer.id === myId) return false;
		// CSGORoll leaves the seller out of some of the user's own sales
		return !trade.depositor || trade.depositor.id === myId ? true : null;
	};
	const on = (name) => RH.state.settings[name];

	async function accept(trade, item) {
		const { safeguard, acceptDeposits } = RH.state.settings;
		if (safeguard.on) {
			const check = RH.checkSafeguard({
				items: RH.state.items,
				rollName: item.marketName,
				baseCoins: item.itemVariant?.value,
				market: safeguard.market,
				threshold: safeguard.threshold,
			});
			if (!check.ok) {
				const why =
					check.reason === 'low'
						? `Worth ${RH.fmtUsd(check.rollUsd)} on CSGORoll, ${RH.fmtUsd(check.marketUsd)} on ${RH.marketLabel(check.market)} (${RH.fmtDelta(check.delta)})`
						: `No usable ${check.market === 'lowest' ? 'Skin Search' : RH.marketLabel(check.market)} price to check it with`;
				const what = acceptDeposits ? 'Not accepted. Accept it yourself if you want to sell.' : '';
				RH.log('error', `Safeguard: ${item.marketName}. ${why}. ${what}`);
				RH.alert('safeguard', 'error', 'Safeguard stopped a sale', [item.marketName, why, what].filter(Boolean).join('\n'), { image: item.itemVariant?.iconUrl || undefined });
				return;
			}
		}
		if (!acceptDeposits || !RH.mayAct()) return;
		const movedOn = () => status.get(trade.id) !== 'JOINED';
		try {
			await RH.retry('Accept', () => RH.call('roll.accept', { tradeId: trade.id }), { stop: movedOn });
			RH.log('deposit', `Accepted ${item.marketName}`);
		} catch (err) {
			if (!movedOn()) RH.alarm('Sale not accepted', `${item.marketName}\n${err.message}`);
		}
	}

	async function sendOffer(trade, item) {
		if (!on('sendOffers') || !RH.mayAct()) return;
		try {
			if (await RH.pendingOffers.get(trade.id)) return;
			const own = await RH.inventory.find(item.steamExternalAssetId, item.itemVariant?.itemId);
			if (!own) throw new Error('The item is not in the Steam inventory');
			const offer = { assetId: own.assetId, tradeUrl: trade.withdrawerSteamTradeUrl, message: on('offerMessage') };
			const offerId = await RH.retry('Steam offer', () => RH.call('steam.sendOffer', { offer }), { stop: () => status.get(trade.id) !== 'PROCESSING' });
			await RH.pendingOffers.set(trade.id, offerId);
			RH.log('steam', `Steam offer ${offerId} sent for ${item.marketName}`);
			// the trade fell through while the offer was on its way: nobody pays for this item any more
			if (['CANCELLED', 'EXPIRED', 'COOLDOWN'].includes(status.get(trade.id))) await cancelOffer(trade, item.marketName);
		} catch (err) {
			RH.alarm('Steam offer not sent', `${item.marketName}\n${err.message}`);
		}
	}

	async function cancelOffer(trade, name) {
		// forgotten either way: the next buyer of this trade gets an offer of their own
		const offerId = await RH.pendingOffers.take(trade.id);
		if (!offerId || !on('cancelOffers') || !RH.mayAct()) return;
		try {
			const cancelled = await RH.retry('Cancel offer', () => RH.call('steam.cancelOffer', { offerId }));
			RH.log('steam', cancelled ? `Steam offer ${offerId} cancelled for ${name}` : `Steam offer ${offerId} for ${name} was already closed`);
			if (cancelled) RH.alert('cancel', 'steam', 'Steam offer cancelled', name);
		} catch (err) {
			RH.alarm('Steam offer not cancelled', `${name}\n${err.message}\nCancel it on Steam yourself.`);
		}
	}

	async function relist(item, reason) {
		if (!on('autoRelist') || !RH.mayAct()) return;
		const name = item.marketName;
		try {
			const own = await RH.inventory.find(item.steamExternalAssetId);
			if (!own) throw new Error('The item is not in the Steam inventory');
			if (!item.itemVariant?.id || !item.itemVariant.value) throw new Error('CSGORoll did not say what the item is worth');
			const value = item.itemVariant.value * (1 + item.markupPercent / 100);
			await RH.retry('Relist', () => RH.call('roll.list', { item: { assetId: own.assetId, itemVariantId: item.itemVariant.id, value } }));
			RH.log('steam', `Listed again after ${reason}: ${name} at ${item.markupPercent}% (${value.toFixed(2)} coins)`);
			RH.alert('relist', 'steam', 'Listed again', `${name}\n${value.toFixed(2)} coins (${item.markupPercent}%)\nAfter ${reason}`);
		} catch (err) {
			RH.alarm('Not listed again', `${name}\n${err.message}`);
		}
	}

	/** One alert with the trade's numbers, also in the console. */
	function report(type, kind, title, trade, item, rate) {
		const d = RH.describeTrade(trade, item, rate);
		RH.log(kind, `${title}\n${d.text}`);
		RH.logItemLink(item.marketName);
		if (type) RH.alert(type, kind, title, d.text, { fields: d.fields, image: d.image });
	}

	const HANDLERS = {
		JOINED(trade, item, selling) {
			if (selling) {
				void once(`accept ${trade.id}`, () => accept(trade, item));
				report('deposit', 'deposit', 'Somebody wants to buy your item', trade, item, RH.COIN_USD);
			} else {
				report(null, 'note', 'Waiting for the seller', trade, item, RH.coinRate(item.marketName));
			}
		},
		PROCESSING(trade, item, selling) {
			if (selling) void once(`send ${trade.id}`, () => sendOffer(trade, item));
			else report('withdraw', 'withdraw', 'The seller accepted', trade, item, RH.coinRate(item.marketName));
		},
		COMPLETED(trade, item, selling) {
			report('completed', 'done', 'Trade completed', trade, item, selling ? RH.COIN_USD : RH.coinRate(item.marketName));
			void RH.pendingOffers.take(trade.id);
		},
		COMPLETED_PROTECTED(trade, item, selling) {
			if (!selling) return;
			report('protected', 'deposit', 'Sold, now trade protected', trade, item, RH.COIN_USD);
			void RH.pendingOffers.take(trade.id);
		},
		COOLDOWN(trade, item, selling) {
			const text = `${item.marketName}\n${item.value} coins (${item.markupPercent}%)`;
			RH.log('error', `Trade in cooldown\n${text}`);
			RH.alert('cooldown', 'error', 'Trade in cooldown', text);
			void cancelOffer(trade, item.marketName);
			if (selling && on('autoRelist')) {
				RH.log('note', `${item.marketName} is listed again in 45 minutes. Keep this tab open.`);
				setTimeout(() => void relist(item, 'the cooldown'), RELIST_AFTER_COOLDOWN);
			}
		},
		CANCELLED(trade, item, selling) {
			RH.log('error', `Trade cancelled: ${item.marketName}`);
			void cancelOffer(trade, item.marketName);
			if (selling && trade.cancelReason !== 'USER_CANCELLED') void relist(item, 'a cancelled trade');
		},
		EXPIRED(trade, item, selling) {
			RH.log('error', `Trade expired: ${item.marketName}`);
			void cancelOffer(trade, item.marketName);
			if (selling) void relist(item, 'an expired trade');
		},
	};

	RH.trades = {
		/** A new connection: messages may have been missed, so a status handled before can be a new one. */
		reset: () => handled.clear(),
		onUpdate(trade) {
			const now = trade.status;
			if (now === 'LISTED') RH.decay.onListed(trade);
			else RH.decay.onGone(trade.id);

			if (status.has(trade.id)) status.set(trade.id, now);
			// back on the market: the next buyer starts from the beginning
			if (now === 'LISTED') handled.delete(trade.id);
			const item = trade.tradeItems?.[0];
			if (!trade.withdrawer || !item) return;
			const selling = RH.isSelling(trade, RH.state.me.id);
			if (selling === null) return;
			status.set(trade.id, now);
			if (handled.get(trade.id) === now) return;
			handled.set(trade.id, now);
			if (Object.hasOwn(HANDLERS, now)) HANDLERS[now](trade, item, selling);
			else RH.log('note', `${now}: ${item.marketName}`);
		},
	};
})();
