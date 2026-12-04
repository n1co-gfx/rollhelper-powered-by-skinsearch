// Addresses and fixed values. Everything hangs on one global, RH: content scripts cannot be ES modules.
(function () {
	const RH = (globalThis.RH ??= {});

	/** Where prices come from. The API key is only ever sent there (manifest: host_permissions). */
	RH.SITE = 'https://skinsearch.eu';

	RH.ROLL_PAGES = ['https://www.csgoroll.com/*', 'https://www.csgoroll.gg/*', 'https://www.csgorolltr.com/*'];
	/** The referral code the README tells users about. */
	RH.REFERRAL_CODE = 'RLHLPR';

	/** USD per coin, unless rates.js says otherwise. */
	RH.COIN_USD = 0.66;
	RH.DOPPLER_COIN_USD = 0.65;
	/** Markup above this is a craft (stickers), at or below it a standard item. */
	RH.CRAFT_MARKUP = 15;
	/** CSGORoll lets you list an item this far above its value without stickers. */
	RH.MAX_PLAIN_MARKUP = 12;
})();
