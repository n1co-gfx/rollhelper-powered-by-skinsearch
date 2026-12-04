(async function () {
	const RH = globalThis.RH;
	const $ = (id) => document.getElementById(id);
	let settings = await RH.loadSettings();

	const call = async (type, args = {}) => {
		const answer = await chrome.runtime.sendMessage({ type, ...args });
		if (!answer?.ok) throw new Error(answer?.error ?? 'RollHelper did not answer');
		return answer.result;
	};

	// ───────── pages ─────────

	const tabs = [...document.querySelectorAll('nav button[data-page]')];
	const open = (page) => {
		for (const t of tabs) {
			t.toggleAttribute('aria-current', t.dataset.page === page);
			if (t.dataset.page === page) {
				t.setAttribute('aria-current', 'page');
				$('pill').style.transform = `translateY(${t.offsetTop}px)`;
			}
			$(`page-${t.dataset.page}`).hidden = t.dataset.page !== page;
		}
		document.querySelector('main').scrollTop = 0;
		if (page === 'history') void RH.openHistory();
	};
	tabs.forEach((t) => t.addEventListener('click', () => open(t.dataset.page)));
	$('version').textContent = `v${chrome.runtime.getManifest().version}`;

	// ───────── settings: every field saves itself ─────────

	const read = (path) => path.split('.').reduce((o, k) => o[k], settings);
	let savedTimer;
	async function save(next) {
		settings = RH.cleanSettings(next);
		await chrome.storage.local.set({ settings });
		show();
		$('saved').textContent = 'Saved';
		$('saved').classList.add('on');
		clearTimeout(savedTimer);
		savedTimer = setTimeout(() => $('saved').classList.remove('on'), 1200);
	}
	function write(path, value) {
		const next = structuredClone(settings);
		const keys = path.split('.');
		const last = keys.pop();
		keys.reduce((o, k) => o[k], next)[last] = value;
		return save(next);
	}

	const fields = [...document.querySelectorAll('[data-setting]')];
	const secrets = [...document.querySelectorAll('[data-secret]')];
	for (const f of fields) {
		f.addEventListener('change', () => write(f.dataset.setting, f.type === 'checkbox' ? f.checked : f.value));
	}
	// Saved keys are not shown again. Typing a new one replaces it, a single space removes it.
	for (const f of secrets) {
		f.addEventListener('change', async () => {
			if (f.value === '') return;
			await write(f.dataset.secret, f.value);
			f.value = '';
		});
	}

	function show() {
		for (const f of fields) {
			if (f.type === 'checkbox') f.checked = read(f.dataset.setting);
			else if (f !== document.activeElement || f.type === 'number' || f.tagName === 'SELECT') f.value = read(f.dataset.setting);
		}
		for (const f of secrets) f.placeholder = read(f.dataset.secret) ? 'Saved. Type to replace it' : 'Not set';
		$('keyForm').hidden = !!settings.apiKey;
		$('connected').hidden = !settings.apiKey;
	}

	// ───────── connection ─────────

	const ago = (iso) => {
		const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
		return min < 2 ? 'just now' : min < 120 ? `${min} minutes ago` : min < 48 * 60 ? `${Math.round(min / 60)} hours ago` : `${Math.round(min / 1440)} days ago`;
	};
	function showStatus(status, oldVersionSeen) {
		const s = settings.apiKey ? status : { state: 'no-key' };
		const state = s?.state ?? 'checking';
		const title = { ok: 'Connected', 'no-key': 'Not connected', refused: 'Not connected', error: s?.retrievedAt ? 'Using the last prices' : 'No prices yet', checking: 'Checking…' }[state];
		const prices = s?.retrievedAt ? `${s.count.toLocaleString('en-US')} items, prices from ${ago(s.retrievedAt)}.` : '';
		$('status').className = `status ${state}`;
		$('dot').className = state;
		$('statusTitle').textContent = title;
		$('statusText').textContent = state === 'no-key' ? 'Paste your Skin Search API key to load prices.' : [s?.message, prices].filter(Boolean).join(' ');
		// seen in the last ten minutes
		$('oldVersion').hidden = !(Date.now() - (oldVersionSeen ?? 0) < 600_000);
	}
	const loadStatus = async () => {
		const { feedStatus, oldVersionSeen } = await chrome.storage.local.get(['feedStatus', 'oldVersionSeen']);
		showStatus(feedStatus, oldVersionSeen);
	};
	chrome.storage.onChanged.addListener((changes, area) => {
		if (area === 'local' && (changes.feedStatus || changes.settings || changes.oldVersionSeen)) void loadStatus();
	});

	async function check(button) {
		button.disabled = true;
		showStatus(null);
		try {
			await call('prices.refresh');
		} finally {
			button.disabled = false;
			await loadStatus();
		}
	}

	$('keyForm').addEventListener('submit', async (e) => {
		e.preventDefault();
		const key = $('apiKey').value.trim();
		if (!/^ss_[A-Za-z0-9_-]{43}$/.test(key)) {
			$('status').className = 'status refused';
			$('statusTitle').textContent = 'That is not a Skin Search key';
			$('statusText').textContent = 'It starts with ss_ and has 46 characters. Copy it again from My account.';
			return;
		}
		$('apiKey').value = '';
		await chrome.storage.local.remove('feedStatus');
		await write('apiKey', key);
		// the background sees the new key and starts checking; wait for its answer
		await check($('refresh'));
	});
	$('refresh').addEventListener('click', () => check($('refresh')));
	$('disconnect').addEventListener('click', () => write('apiKey', ''));

	// ───────── alerts ─────────

	$('testAlert').addEventListener('click', async () => {
		const { pushover, discord } = settings;
		if (!pushover.on && !discord.on) return void ($('testResult').textContent = 'Switch on Pushover or Discord first.');
		$('testResult').textContent = 'Sending…';
		const note = { title: 'RollHelper test', text: 'Alerts work.', priority: 0, color: 0x2f7bff };
		const problems = await call('notify', { note }).catch((err) => [err.message]);
		$('testResult').textContent = problems.length ? problems.join('. ') : 'Sent.';
	});

	$('copySession').addEventListener('click', async () => {
		const cookie = await call('roll.sessionCookie').catch(() => null);
		if (cookie) await navigator.clipboard.writeText(cookie);
		$('sessionResult').textContent = cookie ? 'Copied.' : 'No session found. Sign in to CSGORoll first.';
	});

	// ───────── more ─────────

	$('export').addEventListener('click', () => {
		const file = { app: 'rollhelper-skinsearch', version: chrome.runtime.getManifest().version, exportedAt: new Date().toISOString(), settings };
		const a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
		a.download = `rollhelper-config-${file.exportedAt.slice(0, 10)}.json`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	});
	$('import').addEventListener('click', () => $('file').click());
	$('file').addEventListener('change', async () => {
		const file = $('file').files[0];
		if (!file) return;
		try {
			await save(RH.importConfig(await file.text(), settings));
			$('importResult').textContent = 'Imported. Check the switches on the other pages.';
		} catch (err) {
			$('importResult').textContent = err instanceof SyntaxError ? 'This file is not a RollHelper config.' : err.message;
		}
		$('file').value = '';
	});

	show();
	await loadStatus();
})();
