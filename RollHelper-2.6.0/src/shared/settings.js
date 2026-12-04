// The settings: one object in chrome.storage.local, always complete and valid after cleanSettings().
(function () {
	const RH = (globalThis.RH ??= {});

	const alert = () => ({ on: false, priority: 0 });
	RH.defaultSettings = () => ({
		apiKey: '',

		acceptDeposits: false,
		autoRelist: false,
		updateSteamToken: true,
		sendOffers: false,
		cancelOffers: false,
		offerMessage: '',

		craftDecay: { on: false, drop: 10, hours: 4, floor: 50 },
		itemDecay: { on: false, drop: 1, hours: 6, floor: 5 },
		safeguard: { on: false, threshold: 5, market: 'buff163' },

		pushover: { on: false, user: '', token: '' },
		discord: { on: false, webhook: '' },
		emergency: false,
		alerts: {
			deposit: alert(),
			withdraw: alert(),
			completed: alert(),
			protected: alert(),
			cooldown: alert(),
			relist: alert(),
			cancel: alert(),
			safeguard: alert(),
			decay: alert(),
		},

		overlay: { on: true, buff163: true, csfloat: true, youpin: true, flagged: true, liquidity: true, usd: true, rate: 0.66 },
		logLinks: true,
	});

	/** [lowest, highest] for numbers, by the last part of their path. */
	const RANGES = { drop: [0.1, 100], hours: [0.1, 720], floor: [0, 1000], threshold: [0, 50], priority: [-2, 2], rate: [0.1, 1.5] };
	const CHOICES = { market: () => [...RH.MARKETS.map((m) => m.id), 'lowest'] };

	function clean(value, fallback, key) {
		if (typeof fallback === 'object') {
			return Object.fromEntries(Object.entries(fallback).map(([k, d]) => [k, clean(value?.[k], d, k)]));
		}
		if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
		if (typeof fallback === 'number') {
			const n = value === '' || value == null ? NaN : Number(value);
			if (!Number.isFinite(n)) return fallback;
			const [lo, hi] = RANGES[key];
			return Math.min(hi, Math.max(lo, key === 'priority' ? Math.round(n) : n));
		}
		if (typeof value !== 'string') return fallback;
		return CHOICES[key] && !CHOICES[key]().includes(value) ? fallback : value.trim();
	}
	RH.cleanSettings = (raw) => clean(raw, RH.defaultSettings(), '');

	RH.loadSettings = async () => RH.cleanSettings((await chrome.storage.local.get('settings')).settings);

	/** The settings of RollHelper 1.x (its "Export Config" file) in today's shape. The CSPricebase keys have no use here. */
	RH.fromOldConfig = (o) => {
		const d = RH.defaultSettings();
		const on = (v) => v === true;
		const decay = (want, drop, hours, floor, def) => ({ on: on(want), drop: drop ?? def.drop, hours: hours ?? def.hours, floor: floor ?? def.floor });
		return RH.cleanSettings({
			acceptDeposits: on(o.switchDepoState),
			autoRelist: on(o.wantAutoRelist),
			updateSteamToken: o.wantAutoTokenUpdate ?? true,
			sendOffers: on(o.wantSendOffers),
			cancelOffers: on(o.wantAutoCancelOffers),
			offerMessage: o.steamOfferMessage ?? '',
			craftDecay: decay(o.wantMarkupDecay, o.markupDecayPercent, o.markupDecayInterval, o.markupDecayFloor, d.craftDecay),
			itemDecay: decay(o.wantItemDecay, o.itemDecayPercent, o.itemDecayInterval, o.itemDecayFloor, d.itemDecay),
			safeguard: { on: on(o.wantDepositSafeguard), threshold: o.safeguardThresholdVal, market: o.safeguardMarketVal === 'buff' ? 'buff163' : o.safeguardMarketVal },
			pushover: { on: on(o.switchNotifyState), user: o.userkey, token: o.token },
			discord: { on: on(o.dcNotifyState), webhook: o.webhook },
			emergency: on(o.wantEmergencyAlerts),
			alerts: {
				deposit: { on: on(o.wantDepoAlert), priority: o.depoPushoverPriority },
				withdraw: { on: on(o.wantWithdrawalAlert), priority: o.withdrawPushoverPriority },
				completed: { on: on(o.wantCompletedAlert), priority: o.completedPushoverPriority },
				protected: { on: on(o.wantProtectedAlert), priority: o.protectedPushoverPriority },
				cooldown: { on: on(o.wantCooldownAlert), priority: o.cooldownPushoverPriority },
				// 1.x sent these with the deposit alert
				relist: { on: on(o.wantDepoAlert), priority: 0 },
				cancel: { on: on(o.wantCancelAlert), priority: o.cancelPushoverPriority },
				safeguard: { on: on(o.wantSafeguardAlert), priority: o.safeguardPushoverPriority },
				decay: { on: on(o.wantDecayAlert), priority: o.decayPushoverPriority },
			},
			overlay: {
				on: true,
				buff163: o.pricingShowBuff,
				csfloat: o.pricingShowCsf,
				youpin: o.pricingShowUu,
				flagged: o.pricingShowInflated,
				liquidity: o.pricingShowLiquidity,
				usd: o.pricingShowUsdPrice,
				rate: o.pricingUsdRate,
			},
			logLinks: o.logCspSkinLink,
		});
	};

	/** Settings from an exported file, old or new. The key stays as it is in `current` unless the file has one. */
	RH.importConfig = (text, current) => {
		const file = JSON.parse(text);
		const raw = file?.settings ?? file;
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('This is not a RollHelper config.');
		const isNew = 'acceptDeposits' in raw && 'overlay' in raw;
		if (!isNew && !['switchDepoState', 'wantSendOffers', 'wantDepoAlert', 'wantAutoRelist', 'wantMarkupDecay'].some((k) => k in raw)) {
			throw new Error('This is not a RollHelper config.');
		}
		const next = isNew ? RH.cleanSettings(raw) : RH.fromOldConfig(raw);
		return next.apiKey ? next : { ...next, apiKey: current.apiKey };
	};
})();
