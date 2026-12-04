// Prices from Skin Search. Kept in chrome.storage.local, where the CSGORoll tabs and the popup read them:
//   feed        { site, etag, retrievedAt, items }   only while the key works
//   feedStatus  { state, message, checkedAt, retrievedAt, count }   state: ok | no-key | refused | error
(function () {
	const RH = (globalThis.RH ??= {});
	const TIMEOUT_MS = 30_000;
	let running = null;

	async function load() {
		const settings = await RH.loadSettings();
		const { feed: old } = await chrome.storage.local.get('feed');
		// up to 2.5 the prices could come from a Skin Search on the same PC: those are of no use
		const kept = old?.site === RH.SITE ? old : null;

		const finish = async (state, message, feed) => {
			const status = { state, message, checkedAt: Date.now(), retrievedAt: feed?.retrievedAt ?? null, count: feed ? Object.keys(feed.items).length : 0 };
			if (!feed) await chrome.storage.local.remove('feed');
			else if (feed !== old) await chrome.storage.local.set({ feed });
			await chrome.storage.local.set({ feedStatus: status });
			return status;
		};

		if (!settings.apiKey) return finish('no-key', 'Not connected yet.', null);

		let res;
		try {
			res = await fetch(`${RH.SITE}/api/v1/prices`, {
				headers: { Authorization: `Bearer ${settings.apiKey}`, ...(kept && { 'If-None-Match': kept.etag }) },
				cache: 'no-store',
				credentials: 'omit',
				redirect: 'error',
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			return finish('error', 'skinsearch.eu did not answer.', kept);
		}

		if (res.status === 304 && kept) return finish('ok', '', kept);
		if (res.status === 401) return finish('refused', 'Skin Search does not accept this API key. It may have been revoked.', null);
		if (res.status === 403) {
			const code = (await res.json().catch(() => null))?.code;
			// anything else with 403 is Cloudflare, not an answer about the key
			return code === 'no_access'
				? finish('refused', 'Your Skin Search account has no Trader+ access.', null)
				: finish('error', 'skinsearch.eu blocked the request.', kept);
		}
		if (res.status === 429) return finish('error', 'Too many downloads. RollHelper tries again in a few minutes.', kept);
		if (!res.ok) return finish('error', `Skin Search has no prices right now (${res.status}).`, kept);

		const data = await res.json().catch(() => null);
		if (data?.version !== 1 || typeof data.items !== 'object') return finish('error', 'Skin Search sent something this version of RollHelper cannot read.', kept);
		return finish('ok', '', { site: RH.SITE, etag: res.headers.get('etag') ?? '', retrievedAt: data.retrievedAt, items: data.items });
	}

	/** One download at a time. `changed`: the key is new, so a running download does not count. */
	RH.refreshPrices = async ({ changed = false } = {}) => {
		if (running && changed) await running.catch(() => {});
		running ??= load().finally(() => (running = null));
		return running;
	};

	/** For a CSGORoll tab that just opened: only asks Skin Search when the last check is a while ago. */
	RH.refreshPricesIfOld = async () => {
		const { feedStatus } = await chrome.storage.local.get('feedStatus');
		return feedStatus && Date.now() - feedStatus.checkedAt < 4 * 60_000 ? feedStatus : RH.refreshPrices();
	};
})();
