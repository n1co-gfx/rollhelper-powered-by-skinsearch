// The Trade history page of the popup: the trade offers of the signed-in Steam account, incoming and sent, whether their trades
// were reversed, and the CSGORoll sale or purchase behind each one. It only reads.
// What it has read is kept in this browser, one list per Steam and per CSGORoll account, so it shows at once the next time.
(function () {
	const RH = globalThis.RH;
	const { offers: O, rollTrades: R } = RH;
	const $ = (id) => document.getElementById(id);
	const VERSION = 3;
	const KEEP = 500;
	const KEEP_ROLL = 1000;
	const ROWS = 25;
	/** Items of one side that are shown before "more". */
	const ITEMS = 4;
	/** "Show older" skips pages that were already known, at most this many. */
	const SKIP_PAGES = 5;
	/** Requests per load: 50 CSGORoll trades each, 100 Steam trades each. The rest comes with the next load. */
	const ROLL_PAGES = 4;
	const STEAM_PAGES = 3;
	const HOUR = 3_600_000;
	const PROFIT_DAYS = 180;

	let account = null; // Steam id
	let offers = [];
	let names = {}; // Steam id → name
	let cursor = 0; // where Steam's older offers start; 0 at the end
	let shown = ROWS;
	let phase = 'loading'; // loading, ready, signedOut or error
	let problem = null;
	let busy = false;
	let direction = '';

	/** `oldest`: without a gap back to this time (ms); 0 is everything, null nothing yet. phase as above. */
	const noRoll = (phase) => ({ phase, id: null, host: null, name: null, trades: new Map(), oldest: null, limited: false, problem: null });
	let roll = noRoll('loading');
	let reversals = null; // why they could not be checked
	let pairs = new Map(); // offer id → { trade, by }
	let links = new Map(); // CSGORoll trade id → the purchase or sale of the same item
	const opened = new Set(); // offers whose details are open

	const call = async (type, args = {}) => {
		const answer = await chrome.runtime.sendMessage({ type, ...args });
		if (!answer?.ok) throw new Error(answer?.error ?? 'RollHelper did not answer');
		return answer.result;
	};

	// ───────── loading ─────────

	const key = () => `tradeOffers:${account}`;
	function save() {
		const latest = offers.slice(0, KEEP);
		const partners = new Set(latest.map((o) => o.partner));
		const known = Object.fromEntries(Object.entries(names).filter(([id]) => partners.has(id)));
		// without it everything still works, it only starts empty next time
		chrome.storage.local.set({ [key()]: { version: VERSION, offers: latest, names: known } }).catch(() => {});
	}

	async function page(from) {
		const answer = await call('steam.offers', { steamId: account, cursor: from });
		const before = offers.length;
		offers = O.merge(offers, O.normalize(answer));
		cursor = Number(answer.next_cursor) || 0;
		save();
		return offers.length > before;
	}

	// ───────── reversed? ─────────

	/** An offer stays accepted when its trade is reversed, so Steam's list of trades is asked about the recent and the new ones. */
	async function checkReversals() {
		reversals = null;
		const seen = new Set();
		try {
			for (let n = 0; n < STEAM_PAGES; n++) {
				const next = O.unsettled(offers).find((o) => !seen.has(o.id));
				if (!next) return;
				seen.add(next.id);
				const from = next.updated + HOUR / 6;
				const answer = await call('steam.trades', { steamId: account, before: from < Date.now() ? from / 1000 : 0 });
				const result = O.settle(offers, answer, from);
				offers = result.offers;
				for (const id of result.answered) seen.add(id);
				save();
				render();
			}
		} catch (err) {
			reversals = err.message;
		}
	}

	// ───────── CSGORoll ─────────

	const rollKey = () => `rollTrades:${roll.id}`;
	function saveRoll() {
		const all = [...roll.trades.values()].sort((a, b) => b.updated - a.updated);
		const trades = all.slice(0, KEEP_ROLL);
		const oldest = all.length > KEEP_ROLL ? trades.at(-1).updated : roll.oldest;
		chrome.storage.local.set({ [rollKey()]: { version: VERSION, trades, oldest } }).catch(() => {});
	}
	/** How far back CSGORoll's trades are needed: to the oldest offer that can be one, and for the profit to when a sold item was bought. */
	const needed = () => {
		const bought = roll.trades.size < KEEP_ROLL ? Date.now() - PROFIT_DAYS * 24 * HOUR : Infinity;
		return offers.reduce((t, o) => (R.sideOf(o).side ? Math.min(t, o.created - HOUR) : t), bought);
	};

	/** From the newest trade back, or on from the oldest one known. They come last changed first. */
	async function rollPages(from) {
		let edge = from;
		// what was known before; the new pages have to reach it, or there would be a gap
		let known = from === null ? roll.oldest : null;
		for (let n = 0; n < ROLL_PAGES; n++) {
			const { nodes, more, limited } = await call('roll.trades', { rollHost: roll.host, userId: roll.id, before: edge });
			const loaded = nodes.map((node) => R.normalize(node, roll.id)).filter(Boolean);
			const joined = loaded.some((t) => roll.trades.get(t.id)?.updated === t.updated);
			for (const t of loaded) roll.trades.set(t.id, t);
			const done = [...roll.trades.values()].filter((t) => t.done);
			roll.limited = limited || (done.length > 0 && done.every((t) => t.balance === null));
			const last = Date.parse(nodes.at(-1)?.updatedAt);
			// CSGORoll counts finer than milliseconds: one more, so a trade at the edge comes twice rather than never
			edge = !more || !last ? 0 : last + 1 === edge ? last : last + 1;
			if (known !== null && joined) [edge, known] = [Math.min(edge, known), null];
			roll.oldest = edge;
			saveRoll();
			render();
			if (!edge || edge <= needed()) return;
		}
	}

	async function loadRoll({ refresh }) {
		try {
			if (refresh || !roll.id) {
				const me = await call('roll.session');
				if (me?.id !== roll.id) {
					roll = { ...noRoll('loading'), id: me?.id ?? null };
					const saved = me && (await chrome.storage.local.get(rollKey()))[rollKey()];
					if (saved?.version === VERSION) Object.assign(roll, { trades: new Map(saved.trades.map((t) => [t.id, t])), oldest: saved.oldest });
				}
				Object.assign(roll, { host: me?.host, name: me?.name, problem: null });
				if (!me) return void (roll.phase = 'signedOut');
				render();
				await rollPages(null);
			} else {
				roll.problem = null;
			}
			if (roll.oldest > needed() && !refresh) await rollPages(roll.oldest);
			roll.phase = 'ready';
		} catch (err) {
			roll.problem = err.message;
			roll.phase = roll.trades.size ? 'ready' : 'error';
		}
	}

	async function run(work) {
		if (busy) return;
		busy = true;
		problem = null;
		render();
		try {
			await work();
			phase = account ? 'ready' : 'signedOut';
			render();
		} catch (err) {
			problem = err.message;
			phase = offers.length ? 'ready' : 'error';
		} finally {
			busy = false;
			render();
		}
	}

	const refresh = () =>
		run(async () => {
			const id = await call('steam.account');
			if (id !== account) {
				[account, offers, names, cursor, shown] = [id, [], {}, 0, ROWS];
				const saved = id && (await chrome.storage.local.get(key()))[key()];
				if (saved?.version === VERSION) ({ offers, names } = saved);
				render();
			}
			if (!id) return;
			await page(0);
			render();
			await Promise.all([checkReversals(), loadRoll({ refresh: true })]);
		});

	const older = () => {
		const all = filtered().length;
		shown += ROWS;
		if (shown <= all || !cursor) return render();
		return run(async () => {
			for (let n = 0; n < SKIP_PAGES && cursor; n++) if (await page(cursor)) break;
			render();
			await Promise.all([checkReversals(), loadRoll({ refresh: false })]);
		});
	};

	/** Four at a time, until the list is empty or Steam has had enough. */
	async function each(list, work) {
		let stop = false;
		const worker = async () => {
			while (!stop && list.length) {
				try {
					if ((await work(list.shift())) === 429) stop = true;
				} catch {
					// this one stays as it is
				}
			}
		};
		await Promise.all([worker(), worker(), worker(), worker()]);
	}
	const open = (path) => fetch(`https://steamcommunity.com/${path}`, { credentials: 'omit', signal: AbortSignal.timeout(10_000) });

	/** Offers only have the partner's id. Their names are public, one small request each, only for what is on screen. */
	let naming = false;
	const asked = new Set();
	async function loadNames(visible) {
		if (naming) return;
		const left = [...new Set(visible.map((o) => o.partner))].filter((id) => !names[id] && !asked.has(id));
		if (!left.length) return;
		naming = true;
		const of = account;
		await each(left, async (id) => {
			asked.add(id);
			const res = await open(`miniprofile/${BigInt(id) - 76561197960265728n}/json`);
			const name = res.ok ? (await res.json())?.persona_name : null;
			if (of === account && typeof name === 'string' && name.trim()) names[id] = name.trim();
			return res.status;
		});
		naming = false;
		if (of === account) save();
		render();
	}

	/**
	 * Steam sends many past offers without the names and pictures of their items. Its item list has them, a hundred at a time;
	 * what is missing there is on the public page of the item, one request each, only for what is on screen.
	 */
	let describing = false;
	const listed = new Set();
	const looked = new Set();
	async function loadItems(visible) {
		if (describing || !account) return;
		const classes = new Map();
		const found = () => {
			if (!classes.size) return;
			offers = O.describe(offers, classes);
			classes.clear();
			save();
			render();
		};
		const inList = O.missing(offers).filter((c) => !listed.has(c));
		if (!inList.length && O.missing(visible).every((c) => looked.has(c))) return;
		describing = true;
		while (inList.length) {
			const app = inList[0].split('_')[0];
			const some = inList.filter((c) => c.startsWith(`${app}_`)).slice(0, 100);
			for (const c of some) listed.add(inList.splice(inList.indexOf(c), 1)[0]);
			const list = await call('steam.items', { steamId: account, classes: some }).catch(() => []);
			for (const d of list) classes.set(`${d.appid}_${d.classid}`, d);
			found();
		}
		const shownNow = new Set(visible.map((o) => o.id));
		const left = O.missing(offers.filter((o) => shownNow.has(o.id))).filter((c) => !looked.has(c));
		await each(left, async (c) => {
			looked.add(c);
			const res = await open(`economy/itemclasshover/${c.replace('_', '/')}/0?content_only=1&l=english`);
			if (!res.ok) return res.status;
			// before this the page names the game, not the item
			const html = (await res.text()).split('BuildHover(')[1] ?? '';
			const read = (field) => JSON.parse(html.match(new RegExp(`"${field}":("(?:[^"\\\\]|\\\\.)*")`))?.[1] ?? 'null');
			const d = { market_hash_name: read('market_hash_name'), name: read('name'), icon_url: read('icon_url') };
			if (d.market_hash_name || d.name) classes.set(c, d);
		});
		found();
		describing = false;
		render();
	}

	// ───────── showing ─────────

	/** Text always goes in as text: names come from other people. */
	function el(tag, className, ...children) {
		const e = document.createElement(tag);
		if (className) e.className = className;
		e.append(...children.filter((c) => c !== null));
		return e;
	}
	/** "1,250.50 coins" with the coin icon in place of the word; every other text as it is. */
	const withIcon = (text) =>
		text.split(/([+−]?[\d,]+\.\d\d coins)/).map((part, i) => (i % 2 ? el('span', 'amount', $('coins').content.cloneNode(true), part.slice(0, -6), el('i', '', ' coins')) : part));
	function link(className, href, ...children) {
		const a = el('a', className, ...children);
		a.href = href;
		a.target = '_blank';
		a.rel = 'noopener noreferrer';
		return a;
	}
	const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
	const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
	/** Pictures that were shown before do not fade in again. */
	const pictures = new Set();
	const percent = (n) => `${n > 0 ? '+' : ''}${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

	function item(it, side) {
		const thumb = el('span', 'thumb');
		if (it.icon) {
			const img = el('img');
			img.loading = 'lazy';
			img.alt = '';
			img.onerror = () => img.remove();
			if (!pictures.has(it.icon)) img.className = 'wait';
			img.onload = () => {
				pictures.add(it.icon);
				img.className = '';
			};
			img.src = `https://community.steamstatic.com/economy/image/${it.icon}/96fx96f`;
			thumb.append(img);
		}
		const label = el('span', 'text', el('strong', it.name ? '' : 'unnamed', it.name ?? (describing && !looked.has(it.cls) ? 'Loading the name…' : 'Name not available')), el('small', '', `${side}${it.amount > 1 ? ` · ${it.amount} pieces` : ''}`));
		if (!it.name || !it.cs2) return el('div', 'item', thumb, label);
		const a = link('item', RH.itemUrl(RH.SITE, it.name), thumb, label);
		a.title = 'Open on Skin Search';
		return a;
	}
	/** When Steam has no name at all, CSGORoll's will do, if there is no doubt which item it is. */
	const named = (it, list, trade) => {
		const [other] = trade?.items ?? [];
		return it.name || list.length > 1 || !other?.name || trade.items.some((i) => i.name !== other.name) ? it : { ...it, name: other.name, icon: it.icon ?? other.icon };
	};
	function side(list, label, trade) {
		const rows = list.map((it) => item(named(it, list, trade), label));
		if (rows.length <= ITEMS) return rows;
		return [...rows.slice(0, ITEMS), el('details', '', el('summary', '', `${rows.length - ITEMS} more`), ...rows.slice(ITEMS))];
	}

	/** Everything CSGORoll says about the trade. What it did not send is left out. */
	function details(o, { trade: t }) {
		const coins = (n, options) => R.money(n, t.currency, options);
		const other = links.get(t.id);
		const sale = t.side === 'sale';
		const rows = [
			['Status', R.statusLabel(t)],
			['Price', coins(t.price)],
			['Markup', t.markup === null ? null : percent(t.markup)],
			[sale ? 'Fee' : 'Extra cost', coins(t.fee)],
			[sale ? 'You were paid' : 'You paid', coins(t.net)],
			['Left on your balance', t.net === null ? coins(t.balance, { sign: true }) : null],
			[sale ? 'Bought for' : 'Sold for', other ? `${R.money(other.net ?? other.price, other.currency)} on ${day.format(other.joined ?? other.created)}` : null],
			['Profit', coins(R.profit(t, other), { sign: true })],
			...t.items.flatMap((i) => {
				const of = t.items.length > 1 ? `${i.name}: ` : '';
				return [
					['Item price', of ? `${of}${coins(i.value) ?? ''}` : null],
					['Worth on CSGORoll now', i.worth === null ? null : of + coins(i.worth)],
					['Float', i.wear === null ? null : of + i.wear],
					['Pattern', i.pattern === null ? null : of + i.pattern],
					['Stickers', i.stickers.length ? of + i.stickers.join(', ') : null],
				];
			}),
			[sale ? 'Buyer' : 'Seller', t.partner.name ?? (t.partner.sure ? t.partner.id : null)],
			['Listed', t.created && dateTime.format(t.created)],
			[sale ? 'Buyer joined' : 'You joined', t.joined && dateTime.format(t.joined)],
			['Last change', t.updated && dateTime.format(t.updated)],
			['Trade number', t.shortId],
		];
		const d = el('details', 'data', el('summary', '', 'All CSGORoll data'), el('dl', '', ...rows.filter(([, v]) => v).flatMap(([k, v]) => [el('dt', '', k), el('dd', '', ...(k === 'Stickers' ? [v] : withIcon(v)))])));
		d.open = opened.has(o.id);
		d.addEventListener('toggle', () => opened[d.open ? 'add' : 'delete'](o.id));
		return d;
	}
	/** The CSGORoll part of a row: the sale or purchase, or why there is none. */
	function rollPart(o) {
		const pair = pairs.get(o.id);
		if (!pair) {
			if (!O.went(o.state) || !R.sideOf(o).side || roll.phase !== 'ready' || roll.oldest === null) return null;
			return el('small', 'noroll', roll.oldest <= o.created ? 'No matching CSGORoll trade found' : 'CSGORoll trades from this time are not loaded yet');
		}
		const { trade: t } = pair;
		const sale = t.side === 'sale';
		const title = t.done || t.reversed ? (sale ? 'Sold on CSGORoll' : 'Bought on CSGORoll') : `${sale ? 'Sale' : 'Purchase'} on CSGORoll: ${R.statusLabel(t).toLowerCase()}`;
		const won = R.profit(t, links.get(t.id));
		const box = el(
			'div',
			`roll ${t.reversed ? 'reversed' : ''}`,
			el('div', 'deal', el('span', '', title), el('strong', 'price', ...withIcon(R.money(t.price, t.currency) ?? '')), won === null ? null : el('span', `profit ${won < 0 ? 'loss' : 'gain'}`, ...withIcon(`${R.money(won, t.currency, { sign: true })} profit`))),
		);
		if (t.status === 'CANCELLED' && !t.reversed && O.went(o.state)) box.append(el('small', 'odd', 'CSGORoll cancelled this trade, but Steam exchanged the items. Check it.'));
		box.append(details(o, pair));
		return box;
	}

	function row(o) {
		const trade = pairs.get(o.id)?.trade ?? null;
		const { label, group, until } = O.state(o, trade);
		const back = group === 'reversed' && !label.startsWith('Partly');
		const verb = (word) => (!O.went(o.state) ? `You would ${word === 'gave' ? 'give' : 'receive'}` : back ? (word === 'gave' ? 'You gave, then got back' : 'You received, then gave back') : `You ${word}`);
		const time = el('time', '', o.updated ? dateTime.format(o.updated) : '');
		if (o.created) time.title = `Offer made ${dateTime.format(o.created)}`;
		const mark = el('span', `state ${group ?? ''}`, label);
		if (until) mark.title = `Can be reversed until ${dateTime.format(until)}`;
		const li = el(
			'li',
			`offer ${group === 'reversed' ? 'undone' : ''}`,
			el('div', 'head', el('span', `direction ${o.sent ? 'sent' : 'in'}`, o.sent ? '↑ Sent' : '↓ Incoming'), mark, time),
			...side(o.got, verb('received'), trade),
			...side(o.gave, verb('gave'), trade),
			until ? el('small', '', `Protected: can be reversed until ${dateTime.format(until)}`) : null,
			rollPart(o),
			el('small', 'foot', o.sent ? 'To ' : 'From ', link('', `https://steamcommunity.com/profiles/${o.partner}`, names[o.partner] ?? trade?.partner.name ?? o.partner), ` · Offer ${o.id}`),
		);
		li.dataset.offer = o.id;
		return li;
	}

	const filtered = () => O.filter(offers, { direction, status: $('offerStatus').value, source: $('offerSource').value, search: $('offerSearch').value }, names, pairs);
	const EMPTY = {
		loading: 'Loading your Steam trade offers…',
		signedOut: 'You are not signed in to Steam in this browser.',
		error: 'Your trade offers could not be loaded.',
		none: 'No trade offers on this Steam account.',
		filtered: 'No offer matches.',
	};
	/** Offer id → its row and what that was made from. */
	let rows = new Map();
	const known = new Set();

	/** Only rows that changed are made again: the others keep their focus, selected text and motion. New ones come in one after the other. */
	function showRows(visible) {
		let fresh = 0;
		const next = new Map();
		for (const o of visible) {
			const pair = pairs.get(o.id);
			const unnamed = [...o.gave, ...o.got].filter((i) => !i.name).map((i) => describing && !looked.has(i.cls));
			const from = JSON.stringify([o, names[o.partner], pair, links.get(pair?.trade.id), roll.phase, roll.oldest !== null && roll.oldest <= o.created, O.state(o).until, unnamed]);
			const old = rows.get(o.id);
			const li = old?.from === from ? old.li : row(o);
			if (!known.has(o.id)) {
				known.add(o.id);
				li.classList.add('enter');
				li.style.setProperty('--i', Math.min(fresh++, 8));
				li.addEventListener('animationend', () => li.classList.remove('enter'), { once: true });
			}
			next.set(o.id, { from, li });
		}
		const list = $('offers');
		const keep = new Set([...next.values()].map((r) => r.li));
		for (const li of [...list.children]) if (!keep.has(li)) li.remove();
		let at = list.firstElementChild;
		for (const li of keep) {
			if (li === at) at = at.nextElementSibling;
			else list.insertBefore(li, at);
		}
		rows = next;
	}

	function rollStatus() {
		if (roll.phase === 'loading') return 'CSGORoll: loading your trades…';
		if (roll.phase === 'signedOut') return 'You are not signed in to CSGORoll in this browser, so there are no prices.';
		if (roll.phase === 'error') return 'CSGORoll: your trades could not be loaded, so there are no prices.';
		return `CSGORoll${roll.name ? ` (${roll.name})` : ''}: ${pairs.size} ${pairs.size === 1 ? 'offer' : 'offers'} matched.${roll.limited ? ' Fees and profit are missing: CSGORoll did not send them.' : ''}`;
	}

	function render() {
		const trades = [...roll.trades.values()];
		pairs = R.pair(offers, trades, account);
		links = R.link(trades);
		const all = filtered();
		const visible = all.slice(0, shown);
		showRows(visible);

		const empty = visible.length ? null : offers.length ? 'filtered' : busy ? 'loading' : phase === 'ready' ? 'none' : phase;
		$('offersEmpty').hidden = !empty;
		$('offersEmpty').textContent = empty ? EMPTY[empty] : '';
		$('steamSignIn').hidden = empty !== 'signedOut';
		const problems = [problem, reversals && `Reversals could not be checked: ${reversals}`, roll.problem].filter(Boolean);
		$('offersProblem').hidden = !problems.length;
		$('offersProblem').textContent = problems.join('\n');
		$('rollStatus').hidden = !offers.length;
		$('rollStatus').textContent = rollStatus();
		$('rollSignIn').hidden = !offers.length || roll.phase !== 'signedOut';
		$('offersRefresh').disabled = busy;
		$('offersRefresh').textContent = busy ? 'Loading…' : 'Refresh';
		$('offersRefresh').classList.toggle('busy', busy);
		$('offersOlder').hidden = !offers.length || (all.length <= shown && !cursor);
		$('offersOlder').disabled = busy;
		for (const b of document.querySelectorAll('[data-direction]')) b.setAttribute('aria-pressed', String(b.dataset.direction === direction));
		void loadItems(visible);
		if (!busy) void loadNames(visible);
	}

	// ───────── start ─────────

	const filterChanged = () => {
		shown = ROWS;
		render();
	};
	for (const b of document.querySelectorAll('[data-direction]')) {
		b.addEventListener('click', () => {
			direction = b.dataset.direction;
			filterChanged();
		});
	}
	$('offerSearch').addEventListener('input', filterChanged);
	for (const id of ['offerStatus', 'offerSource']) $(id).addEventListener('change', filterChanged);
	$('offersRefresh').addEventListener('click', refresh);
	$('offersOlder').addEventListener('click', older);

	let started = false;
	RH.openHistory = async () => {
		if (started) return render();
		started = true;
		await refresh();
	};
})();
