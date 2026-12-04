// Shared by the scripts below: state of this tab, calls to the background, the console log.
(function () {
	const RH = globalThis.RH;

	/** `active`: this tab is the one that handles trades. `items`: the Skin Search price rows, null without a working key. */
	RH.state = { settings: RH.defaultSettings(), items: null, me: null, active: false };

	RH.call = async (type, args = {}) => {
		const answer = await chrome.runtime.sendMessage({ type, ...args });
		if (!answer) throw new Error('RollHelper did not answer. Reload this page.');
		if (!answer.ok) throw new Error(answer.error);
		return answer.result;
	};

	RH.wait = (ms) => new Promise((r) => setTimeout(r, ms));

	/** Tries again after 5, 10, 15 and 20 seconds. `stop` can end it early, when the reason to try is gone. */
	RH.retry = async (what, fn, { stop = () => false, tries = 5 } = {}) => {
		for (let n = 1; ; n++) {
			try {
				return await fn();
			} catch (err) {
				if (n === tries || stop()) throw err;
				RH.log('note', `${what}: ${err.message}. Trying again in ${n * 5} s`);
				await RH.wait(n * 5000);
				if (stop()) throw err;
			}
		}
	};

	const COLORS = { note: '#7dd3fc', deposit: '#fde047', withdraw: '#86efac', done: '#ffffff', steam: '#5eead4', error: '#f87171' };
	RH.log = (kind, text) => {
		const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
		console.log(`%c[${time}] RollHelper | ${text}`, `color:${COLORS[kind]};background:#0b1220;font-weight:600;font-size:12px;padding:1px 4px`);
	};

	/**
	 * RollHelper 1.x in the same page would accept, send and relist everything a second time.
	 * It shows itself by its banner and its price styles.
	 */
	RH.oldVersionRunning = () => !!document.querySelector('#cspricebase-sell-banner, #rollhelper-extension-styles');
	let warned = false;
	/** Checked before every step that changes something on CSGORoll or Steam. */
	RH.mayAct = () => {
		if (!RH.oldVersionRunning()) return true;
		if (!warned) {
			warned = true;
			RH.log('error', 'The old RollHelper is switched on too. This one does nothing until you switch the old one off in chrome://extensions and reload the page.');
			void chrome.storage.local.set({ oldVersionSeen: Date.now() });
		}
		return false;
	};

	// Steam offers that belong to open CSGORoll trades (trade id → offer id), so a cancelled trade can cancel its offer.
	// Changes run one after the other: two at once would overwrite each other.
	let offers = Promise.resolve();
	const changeOffers = (fn) => {
		const run = offers.then(async () => {
			const { pendingOffers = {} } = await chrome.storage.local.get('pendingOffers');
			const result = fn(pendingOffers);
			await chrome.storage.local.set({ pendingOffers });
			return result;
		});
		offers = run.catch(() => {});
		return run;
	};
	RH.pendingOffers = {
		get: (tradeId) => changeOffers((all) => all[tradeId]),
		set: (tradeId, offerId) => changeOffers((all) => void (all[tradeId] = offerId)),
		take: (tradeId) =>
			changeOffers((all) => {
				const offerId = all[tradeId];
				delete all[tradeId];
				return offerId;
			}),
	};
})();
