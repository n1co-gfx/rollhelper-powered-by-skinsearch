importScripts(
	'../shared/config.js',
	'../shared/names.js',
	'../shared/pricing.js',
	'../shared/settings.js',
	'prices.js',
	'roll.js',
	'steam.js',
	'notify.js',
);

const PRICE_ALARM = 'prices';
const PRICE_MINUTES = 5;

/** What tabs and the popup can ask for. `host` is the CSGORoll address of the asking tab. */
const HANDLERS = {
	'prices.refresh': () => RH.refreshPrices(),
	'prices.ifOld': () => RH.refreshPricesIfOld(),
	notify: ({ note }) => RH.sendNotification(note),

	'roll.me': (_, host) => RH.roll.me(host),
	'roll.inventory': ({ userId }, host) => RH.roll.inventory(host, userId),
	'roll.listedTrades': ({ userId }, host) => RH.roll.listedTrades(host, userId),
	'roll.accept': ({ tradeId }, host) => RH.roll.accept(host, tradeId),
	'roll.cancel': ({ tradeId }, host) => RH.roll.cancel(host, tradeId),
	'roll.list': ({ item }, host) => RH.roll.list(host, item),
	'roll.applyReferral': (_, host) => RH.roll.applyReferral(host),
	'steam.updateToken': async ({ steamId }, host) => RH.roll.saveSteamToken(host, steamId, await RH.steam.token(steamId)),
	'steam.sendOffer': ({ offer }) => RH.steam.sendOffer(offer),
	'steam.cancelOffer': ({ offerId }) => RH.steam.cancelOffer(offerId),
	'steam.account': () => RH.steam.account(),
	'steam.offers': ({ steamId, cursor }) => RH.steam.offers(steamId, cursor),
	'steam.trades': ({ steamId, before }) => RH.steam.trades(steamId, before),
	'steam.items': ({ steamId, classes }) => RH.steam.items(steamId, classes),
	'roll.session': () => RH.roll.session(),
	'roll.trades': ({ rollHost, userId, before }) => RH.roll.trades(rollHost, userId, before),

	/** Is another tab (maybe on another CSGORoll address) already handling this account's trades? */
	'tabs.otherActive': async ({ userId }, _, sender) => {
		const tabs = (await chrome.tabs.query({ url: RH.ROLL_PAGES })).filter((t) => t.id !== sender.tab?.id);
		const answers = await Promise.all(tabs.map((t) => chrome.tabs.sendMessage(t.id, { type: 'active?', userId }).catch(() => false)));
		return answers.includes(true);
	},
	'roll.sessionCookie': async () => {
		const cookie = (await chrome.cookies.getAll({ domain: 'csgoroll.com', name: 'session' }))[0];
		return cookie ? `session=${cookie.value}` : null;
	},
};

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
	const handler = Object.hasOwn(HANDLERS, msg?.type) ? HANDLERS[msg.type] : null;
	if (!handler) return false;
	const host = sender.tab && sender.url ? new URL(sender.url).hostname : null;
	Promise.resolve()
		.then(() => handler(msg, host, sender))
		.then(
			(result) => respond({ ok: true, result }),
			(err) => respond({ ok: false, error: err?.message ?? String(err) }),
		);
	return true; // answers later
});

// Prices: every few minutes, when the browser starts, and when the key changes.
chrome.alarms.get(PRICE_ALARM).then((a) => a ?? chrome.alarms.create(PRICE_ALARM, { periodInMinutes: PRICE_MINUTES }));
chrome.alarms.onAlarm.addListener((a) => {
	if (a.name === PRICE_ALARM) void RH.refreshPrices();
});
chrome.runtime.onStartup.addListener(() => void RH.refreshPrices());
chrome.runtime.onInstalled.addListener(() => {
	void RH.refreshPrices();
	void forgetOldHistory();
});
/** What the trade history of 2.1 and 2.2 kept, from CSGORoll. Nothing reads it any more. */
async function forgetOldHistory() {
	const keys = Object.keys(await chrome.storage.local.get(null)).filter((k) => /^(history|steamOffers|offerLinks):/.test(k));
	if (keys.length) await chrome.storage.local.remove(keys);
}
chrome.storage.onChanged.addListener((changes, area) => {
	if (area !== 'local' || !changes.settings) return;
	const a = RH.cleanSettings(changes.settings.oldValue);
	const b = RH.cleanSettings(changes.settings.newValue);
	if (a.apiKey !== b.apiKey) void RH.refreshPrices({ changed: true });
});
