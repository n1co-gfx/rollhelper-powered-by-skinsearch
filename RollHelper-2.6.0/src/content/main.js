// Starts everything in a CSGORoll tab. Prices show in every tab; trades are handled by one tab only.
(async function () {
	const RH = globalThis.RH;
	const { state } = RH;
	const MINUTE = 60_000;

	chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
		if (msg?.type === 'active?') respond(state.active && state.me?.id === msg.userId);
	});

	chrome.storage.onChanged.addListener((changes, area) => {
		if (area !== 'local') return;
		if (changes.settings) {
			const before = state.settings;
			state.settings = RH.cleanSettings(changes.settings.newValue);
			const restart = ['craft', 'item'].filter((t) => state.settings[`${t}Decay`].on && !before[`${t}Decay`].on);
			if (state.active && restart.length) RH.decay.sync({ restart }).catch((err) => RH.log('error', `Markup decay: ${err.message}`));
		}
		if (changes.feed) state.items = changes.feed.newValue?.items ?? null;
		if (changes.settings || changes.feed) RH.overlay.refresh();
	});

	state.settings = await RH.loadSettings();
	state.items = (await chrome.storage.local.get('feed')).feed?.items ?? null;
	RH.overlay.start();
	RH.call('prices.ifOld').catch((err) => RH.log('error', `Prices: ${err.message}`));

	// ───────── trades ─────────

	async function signedInUser() {
		for (;;) {
			try {
				const me = await RH.call('roll.me');
				if (me) return me;
			} catch (err) {
				RH.log('error', `CSGORoll account: ${err.message}`);
			}
			// not signed in (yet)
			await RH.wait(MINUTE);
		}
	}

	let tokenRetryAt = 0;
	async function keepSteamToken() {
		if (!state.settings.updateSteamToken || Date.now() < tokenRetryAt || !RH.mayAct()) return;
		const me = await RH.call('roll.me').catch(() => null);
		if (!me?.steamId || (me.tokenExpiresAt && Date.now() < Date.parse(me.tokenExpiresAt))) return;
		// after a failure: not again every minute
		tokenRetryAt = Date.now() + 10 * MINUTE;
		try {
			await RH.call('steam.updateToken', { steamId: me.steamId });
			tokenRetryAt = 0;
			RH.log('steam', 'Steam token updated on CSGORoll');
		} catch (err) {
			RH.alarm('Steam token not updated', err.message);
		}
	}

	state.me = await signedInUser();
	// The lock belongs to one tab until it closes; the next open tab then takes over by itself.
	await navigator.locks.request(`rollhelper-${state.me.id}`, async () => {
		while (await RH.call('tabs.otherActive', { userId: state.me.id })) await RH.wait(15_000);
		state.active = true;
		await RH.inventory.load().catch((err) => RH.alarm('Steam inventory not loaded', err.message));
		await RH.decay.start().catch((err) => RH.log('error', `Markup decay: ${err.message}`));
		RH.call('roll.applyReferral').catch(() => {});
		RH.connect();
		void keepSteamToken();
		setInterval(() => void RH.decay.check(), MINUTE);
		setInterval(() => void keepSteamToken(), 70_000);
		await new Promise(() => {}); // until the tab closes
	});
})().catch((err) => console.error('RollHelper:', err));
