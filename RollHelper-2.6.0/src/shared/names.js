// Item names: from how CSGORoll writes them to how Skin Search does, and links to Skin Search.
(function () {
	const RH = (globalThis.RH ??= {});

	const KNIVES = /knife|karambit|bayonet|daggers/i;
	const GEM = /Ruby|Sapphire|Black Pearl|Emerald/;

	RH.WEAR = { FN: 'Factory New', MW: 'Minimal Wear', FT: 'Field-Tested', WW: 'Well-Worn', BS: 'Battle-Scarred' };

	RH.isDoppler = (name) => /Doppler|Emerald|Ruby|Black Pearl|Sapphire/.test(name) && (KNIVES.test(name) || name.includes('Glock'));

	/**
	 * "★ Karambit | Doppler Phase 2 (Factory New)" → "★ Karambit | Doppler (Factory New) - Phase 2"
	 * "★ Karambit | Ruby (Factory New)"            → "★ Karambit | Doppler (Factory New) - Ruby"
	 * Every other name is the same on both sites.
	 */
	RH.feedName = (name) => {
		if (!RH.isDoppler(name) || / - (Phase \d|Ruby|Sapphire|Black Pearl|Emerald)$/.test(name)) return name;
		const phase = name.match(/Phase \d/)?.[0];
		if (phase) return `${name.replace(`${phase} `, '')} - ${phase}`;
		const gem = name.match(GEM)?.[0];
		if (!gem) return name;
		return `${name.replace(gem, gem === 'Emerald' ? 'Gamma Doppler' : 'Doppler')} - ${gem}`;
	};

	/** The market name from the parts an item card shows. `variant` is a sticker or patch finish (Holo, Foil, Gold). */
	RH.cardName = ({ category, skin, wear, variant }) => {
		if (!skin) return category;
		let name = `${category} | ${skin}`;
		if (wear) name += ` (${wear})`;
		if (variant) {
			const parts = name.split(' | ');
			parts[1] += ` (${variant})`;
			name = parts.join(' | ');
		}
		return name;
	};

	/** "+4.5%", "12.50", "x2": never a name. */
	RH.isNumber = (text) => /^[^\p{L}\p{N}]*x?[\d.,\s]+[^\p{L}\p{N}]*$/iu.test(text);

	const letters = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
	const indexes = new WeakMap();
	/** Skin Search's names without spaces and signs → the name. Null where two names would be the same. */
	function index(items) {
		if (!indexes.has(items)) {
			const all = new Map();
			for (const name of Object.keys(items)) {
				const key = letters(name);
				all.set(key, all.has(key) ? null : name);
			}
			indexes.set(items, all);
		}
		return indexes.get(items);
	}
	/**
	 * The Skin Search name of a card that does not show its name the usual way. `alt`: the picture's text, `texts`: every text
	 * on the card, `wear`: in words. Only a name that Skin Search has, or null.
	 */
	RH.findName = (items, { alt = '', texts = [], wear = null }) => {
		const parts = texts.filter((t) => !RH.isNumber(t)).slice(0, 12);
		const names = [alt, ...parts.flatMap((a) => parts.filter((b) => b !== a).map((b) => `${a} | ${b}`)), ...parts].filter(Boolean);
		for (const n of names) {
			for (const full of wear && !n.includes(`(${wear})`) ? [`${n} (${wear})`, n] : [n]) {
				const name = RH.feedName(full);
				if (Object.hasOwn(items, name)) return name;
				const same = index(items).get(letters(name));
				if (same) return same;
			}
		}
		return null;
	};

	// The next two must match slugify() and itemKey() in Skin Search (src/lib/items.ts); tests/shared.test.mjs checks them.
	function itemKey(str) {
		let h1 = 0xdeadbeef;
		let h2 = 0x41c6ce57;
		for (let i = 0; i < str.length; i++) {
			const ch = str.charCodeAt(i);
			h1 = Math.imul(h1 ^ ch, 2654435761);
			h2 = Math.imul(h2 ^ ch, 1597334677);
		}
		h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
		h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
		return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
	}
	const slug = (name) =>
		name
			.replace(/★/g, '')
			.replace(/StatTrak™/g, 'stattrak')
			.normalize('NFKD')
			.replace(/[̀-ͯ]/g, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 80);

	/** The item's page on Skin Search, by its Skin Search name. */
	RH.itemUrl = (siteUrl, name) => `${siteUrl}/skins/${slug(name)}--${itemKey(name)}`;
})();
