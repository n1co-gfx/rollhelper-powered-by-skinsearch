// The user's tradable Steam items, needed to send or list one again.
(function () {
	const RH = globalThis.RH;
	let items = [];

	RH.inventory = {
		async load() {
			items = await RH.retry('Steam inventory', () => RH.call('roll.inventory', { userId: RH.state.me.id }));
			RH.log('note', `${items.length} tradable items in the Steam inventory`);
		},
		has: (steamExternalId) => items.some((i) => i.steamExternalId === steamExternalId),
		/** The item, looked up again on CSGORoll when it is not known yet (it may be newer than this page). */
		async find(steamExternalId, itemId) {
			const known = () => items.find((i) => i.steamExternalId === steamExternalId && (itemId === undefined || i.itemId === itemId)) ?? null;
			if (known()) return known();
			await RH.inventory.load();
			return known();
		},
	};
})();
