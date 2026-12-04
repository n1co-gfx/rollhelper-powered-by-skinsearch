// Skin Search prices on CSGORoll's item cards.
(function () {
	const RH = globalThis.RH;
	const CARD = '[class~="group/card"]';
	/** Over the cards while paying or depositing: prices must not show through. */
	const COVER = '.deposit-section-promo, [class*="payment-anim"]';
	const SUPPRESS_MS = 900;

	// Rarity dot colours that tell sticker and patch finishes apart; the card does not say them in words.
	const FINISH = {
		Sticker: { 'rgb(156,102,255)': 'Holo', 'rgb(216,92,230)': 'Foil', 'rgb(230,92,92)': 'Gold' },
		Patch: { 'rgb(156,102,255)': 'Gold' },
	};

	const text = (el) => (el?.textContent ?? '').trim();
	const el = (tag, className, content) => {
		const node = document.createElement(tag);
		node.className = className;
		if (content !== undefined) node.textContent = content;
		return node;
	};

	/** Lucide icons (ISC licence): copy, check, x. */
	const ICONS = {
		copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
		done: ['M20 6 9 17l-5-5'],
		failed: ['M18 6 6 18', 'm6 6 12 12'],
	};
	function icon(name) {
		const make = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
		const svg = make('svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('aria-hidden', 'true');
		for (const d of ICONS[name]) {
			const path = make('path');
			path.setAttribute('d', d);
			svg.append(path);
		}
		return svg;
	}

	// The cards of the active trades do not always show the item's name. Then the user's own trades are asked:
	// after a minute again, then after two, four … up to half an hour, as long as a name is missing.
	const ACTIVE = new Set(['JOINED', 'PROCESSING', 'PENDING_COMPLETE', 'PENDING_STEAM_EXTERNAL_ASSETS', 'COMPLETED_PROTECTED', 'COOLDOWN']);
	let active = [];
	let askAfter = 0;
	let pause = 60_000;
	function loadActive() {
		if (!RH.state.me || Date.now() < askAfter) return;
		askAfter = Date.now() + pause;
		pause = Math.min(pause * 2, 1_800_000);
		RH.call('roll.trades', { rollHost: location.hostname, userId: RH.state.me.id }).then(
			({ nodes }) => {
				active = nodes.filter((t) => ACTIVE.has(t.status) && t.tradeItems?.length === 1 && t.tradeItems[0].marketName).map((t) => ({ name: RH.feedName(t.tradeItems[0].marketName), prices: [t.totalValue, t.tradeItems[0].value] }));
				found.clear();
				schedule();
			},
			(err) => RH.log('note', `Active trades: ${err.message}`),
		);
	}
	/** The item of the one active trade with this price, or null. */
	function fromTrades(coins) {
		const names = new Set(active.filter((t) => t.prices.some((p) => Math.abs(p - coins) < 0.006)).map((t) => t.name));
		if (names.size === 1) {
			pause = 60_000;
			return [...names][0];
		}
		if (coins > 0) loadActive();
		return null;
	}

	const found = new Map(); // what a card shows → its name, for cards that do not show it the usual way
	/** `name`: put together from the usual places, null when there was none. */
	function realName(card, { name, alt, wear, coins }) {
		const { items } = RH.state;
		if (name && (!items || Object.hasOwn(items, RH.feedName(name)))) return name;
		const texts = [...card.querySelectorAll('span, p, div, h3, h4')].filter((e) => !e.childElementCount && !e.closest('.rh-overlay, .rh-usd')).map(text).filter(Boolean);
		const low = isLow(card);
		const key = JSON.stringify([name, alt, wear, coins, low, texts]);
		if (!found.has(key)) {
			if (found.size > 500) found.clear();
			const better = (items && RH.findName(items, { alt, texts, wear })) ?? (low ? fromTrades(coins) : null);
			// without Skin Search's names, the picture's text is good enough when it looks like a name
			const rest = name ?? (alt.includes(' | ') ? alt : null);
			if (!better) return rest; // asked again: the trades may still be loading
			found.set(key, better);
		}
		return found.get(key);
	}

	/** { name, coins } as the card shows them, or null when it is not an item card. `name` is null when it cannot be told. */
	function readCard(card) {
		const image = card.querySelector('img[class~="drop-shadow-lg"]');
		const coin = card.querySelector('img[data-testid="currency-image"]');
		if (!image || !coin) return null;
		// in the active trades the first of these can be the markup, "+4.5%"
		const category = [...card.querySelectorAll('span.text-2xs[class~="text-gray-100"]')].map(text).find((t) => t && !RH.isNumber(t)) ?? '';
		const skin = text(card.querySelector('span[class~="min-h-5"]'));
		// "(Field-Tested)" at the end of the picture's text; on the deposit page only "FT - 0.251" under the picture
		const alt = (image.getAttribute('alt') ?? '').trim();
		let wear = alt.match(/\(([^)]+)\)\s*$/)?.[1].trim();
		if (!wear) {
			const short = [...card.querySelectorAll('span')].map((s) => text(s).match(/^(FN|MW|FT|WW|BS)\b/)?.[1]).find(Boolean);
			wear = RH.WEAR[short];
		}
		const dot = FINISH[category] && card.querySelector('[class~="w-1.75"]');
		const variant = dot ? FINISH[category][getComputedStyle(dot).backgroundColor.replace(/\s+/g, '')] : null;
		const coins = parseFloat(text(coin.parentElement).replace(/[+\-−]?[\d.,]+\s*%/g, '').replace(/[^\d.]/g, '')) || 0;
		const name = category ? RH.cardName({ category, skin, wear, variant }) : null;
		return { name: realName(card, { name, alt, wear, coins }), coins, priceEl: coin.parentElement };
	}

	function isCovered(card) {
		const r = card.getBoundingClientRect();
		const x = r.left + r.width / 2;
		const y = r.top + r.height / 2;
		if (!r.width || !r.height || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
		const top = document.elementFromPoint(x, y);
		return !!top && !card.contains(top) && !!top.closest(COVER);
	}

	function remove(card) {
		card.querySelectorAll('.rh-overlay, .rh-usd').forEach((n) => n.remove());
		delete card.dataset.rollhelper;
	}

	function marketRow(market, quote, coins, rate, url) {
		const delta = RH.delta(coins, quote.usd, rate);
		const row = el('a', `rh-row ${delta === null || delta === 0 ? '' : delta > 0 ? 'rh-above' : 'rh-below'}`);
		row.href = url;
		row.target = '_blank';
		row.rel = 'noopener';
		row.title = `${market.label}: ${RH.fmtUsd(quote.usd)} (${(quote.usd / rate).toFixed(2)} coins at ${rate})${quote.flagged ? '\nSkin Search thinks this price is wrong.' : ''}`;
		const logo = el('img', 'rh-market');
		logo.src = chrome.runtime.getURL(market.icon);
		logo.alt = market.label;
		row.append(logo, el('span', 'rh-price', RH.fmtUsd(quote.usd)), el('span', 'rh-delta', RH.fmtDelta(delta)));
		if (quote.flagged) row.append(el('span', 'rh-flag', '⚠'));
		return row;
	}

	/** Where the text of this element really is; a block can be much wider than its text. */
	function textBoxes(root) {
		const boxes = [];
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		while (walker.nextNode()) {
			if (!walker.currentNode.data.trim() || walker.currentNode.parentElement.closest('.rh-overlay')) continue;
			range.selectNodeContents(walker.currentNode);
			boxes.push(...range.getClientRects());
		}
		return boxes;
	}
	const shared = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

	/** On the right, the first that covers nothing wins: a row or a column, from the bottom up. */
	const RIGHT = ['rh-right', 'rh-right rh-column', 'rh-right rh-middle', 'rh-right rh-column rh-middle', 'rh-right rh-top', 'rh-right rh-column rh-top'];
	const sizes = new WeakMap();
	const sizeOf = (card) => `${card.offsetWidth}x${card.offsetHeight}`;
	/** A card in the list of active trades: wider than high, unlike those on the market and the deposit page. */
	const isLow = (card) => card.offsetWidth > card.offsetHeight || card.offsetHeight < 170;
	/** The bar is in the bottom middle. Where it would cover the price there, as in the active trades, it goes to the right. */
	function place(card) {
		sizes.set(card, sizeOf(card));
		const bar = card.querySelector(':scope > .rh-overlay > .rh-bar');
		const prices = [...card.querySelectorAll('img[data-testid="currency-image"]')].flatMap((coin) => [coin.getBoundingClientRect(), ...textBoxes(coin.parentElement)]);
		for (const usd of card.querySelectorAll('.rh-usd')) prices.push(...textBoxes(usd));
		// the trade is already made: the markets' prices are not needed there (owner, 2026-12-04)
		const stack = card.querySelector('.rh-stack');
		if (stack) stack.hidden = isLow(card);
		if (stack && !stack.hidden) prices.push(stack.getBoundingClientRect());
		const covered = (boxes) => boxes.reduce((sum, b) => sum + shared(bar.getBoundingClientRect(), b), 0);

		bar.className = 'rh-box rh-bar';
		if (!covered(prices)) return;
		const own = [...card.querySelectorAll('button, svg')].filter((e) => !e.closest('.rh-overlay')).map((e) => e.getBoundingClientRect());
		const others = [...textBoxes(card), ...own.filter((b) => b.width < card.offsetWidth * 0.9)];
		let best = null;
		for (const where of RIGHT) {
			bar.className = `rh-box rh-bar ${where}`;
			const cost = covered(prices) * 10 + covered(others);
			if (!best || cost < best.cost) best = { where, cost };
			if (!cost) break;
		}
		bar.className = `rh-box rh-bar ${best.where}`;
	}

	function draw(card, { name, coins, priceEl }) {
		remove(card);
		const { settings, items } = RH.state;
		const show = settings.overlay;
		const full = name && RH.feedName(name);
		const price = name ? RH.readPrice(items, name) : null;
		const url = full ? RH.itemUrl(RH.SITE, full) : RH.SITE; // also without a price here: the item's page may still exist
		const rate = RH.coinRate(name ?? '');

		const overlay = el('div', 'rh-overlay');
		const stack = el('div', 'rh-box rh-stack');
		if (!items) stack.append(el('span', 'rh-info', 'not connected'));
		else if (!price) stack.append(el('span', 'rh-info', 'no price'));
		else {
			const quotes = RH.MARKETS.filter((m) => show[m.id] && price.markets[m.id]).map((m) => [m, price.markets[m.id]]);
			const visible = quotes.filter(([, q]) => show.flagged || !q.flagged);
			stack.append(...visible.map(([m, q]) => marketRow(m, q, coins, rate, url)));
			if (quotes.length && !visible.length) stack.append(el('span', 'rh-info', '⚠ hidden'));
		}

		const copy = el('button', 'rh-copy');
		copy.type = 'button';
		copy.title = `Copy: ${full}`;
		copy.setAttribute('aria-label', copy.title);
		copy.append(icon('copy'));
		let back;
		copy.addEventListener('click', async () => {
			const done = await navigator.clipboard.writeText(full).then(
				() => 'done',
				() => 'failed',
			);
			copy.replaceChildren(icon(done));
			copy.dataset.result = done;
			clearTimeout(back);
			back = setTimeout(() => {
				copy.replaceChildren(icon('copy'));
				delete copy.dataset.result;
			}, 1100);
		});

		const link = el('a', 'rh-link');
		link.href = url;
		link.target = '_blank';
		link.rel = 'noopener';
		link.title = full ? `Open on Skin Search: ${full}` : 'Open Skin Search';
		const mark = el('img', '');
		mark.src = chrome.runtime.getURL('assets/skinsearch.png');
		mark.alt = 'Skin Search';
		link.append(mark);

		if (stack.childElementCount) overlay.append(stack);
		const bar = el('div', 'rh-box rh-bar');
		if (show.liquidity && price && price.liquidity !== null) {
			const l = price.liquidity;
			const liq = el('span', `rh-liq ${l >= 80 ? 'rh-l4' : l >= 50 ? 'rh-l3' : l >= 20 ? 'rh-l2' : 'rh-l1'}`, `${l}`);
			liq.title = `Liquidity ${l} of 100`;
			bar.append(liq);
		}
		if (full) bar.append(copy);
		bar.append(link);
		overlay.append(bar);
		// the card itself is a link or button
		overlay.addEventListener('click', (e) => {
			e.stopPropagation();
			if (!e.target.closest('.rh-row, .rh-link')) e.preventDefault();
		});
		if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
		card.append(overlay);

		if (show.usd && coins > 0) {
			const usd = el('span', 'rh-usd', RH.fmtUsd(coins * show.rate));
			usd.title = `${coins.toFixed(2)} coins × ${show.rate}`;
			(priceEl.parentElement?.parentElement ?? priceEl.parentElement).append(usd);
		}
		place(card);
	}

	let version = 0; // goes up when settings or prices change, so every card is drawn again
	let suppressedUntil = 0;
	let lastUrl = location.href;
	let hadDrawer = false;

	/** Makes the overlays match the page. Cheap when nothing changed, so it can run often. */
	function sync() {
		const drawer = !!document.querySelector('.deposit-section-promo');
		if (location.href !== lastUrl || drawer !== hadDrawer) {
			lastUrl = location.href;
			hadDrawer = drawer;
			suppressedUntil = Date.now() + SUPPRESS_MS;
		}
		const hide = !RH.state.settings.overlay.on || Date.now() < suppressedUntil || !/^\/(\w\w\/)?trade(\/|$)/.test(location.pathname);
		for (const card of document.querySelectorAll(CARD)) {
			const info = hide || isCovered(card) ? null : readCard(card);
			if (!info) {
				if (card.dataset.rollhelper) remove(card);
				continue;
			}
			// CSGORoll reuses cards: the same element can become another item
			const now = `${version}|${info.name}|${info.coins}`;
			if (card.dataset.rollhelper === now && card.querySelector(':scope > .rh-overlay')) {
				if (sizes.get(card) !== sizeOf(card)) place(card); // a panel that was still opening, or another window size
				continue;
			}
			draw(card, info);
			card.dataset.rollhelper = now;
		}
	}

	let scheduled = false;
	const schedule = () => {
		if (scheduled) return;
		scheduled = true;
		requestAnimationFrame(() => {
			scheduled = false;
			sync();
		});
	};

	RH.overlay = {
		refresh() {
			version++;
			found.clear();
			schedule();
		},
		start() {
			new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
			document.addEventListener(
				'animationstart',
				(e) => {
					if (!(e.target instanceof HTMLElement) || ![...e.target.classList].some((c) => c.startsWith('payment-anim'))) return;
					suppressedUntil = Date.now() + SUPPRESS_MS;
					schedule();
				},
				true,
			);
			setInterval(sync, 300);
			sync();
		},
	};
})();
