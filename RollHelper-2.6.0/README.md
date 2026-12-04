# RollHelper for Skin Search

Chrome extension for CSGORoll: handles your sales, lists items again, lowers markups step by step, sends alerts, and
shows Skin Search prices on the item cards and your trade history. Version 2.6.0, a rewrite of [RollHelper](https://rollhelper.cspricebase.com) 1.5.0
by 0xM14N / maintrades.

## Install

1. Open https://skinsearch.eu, sign in, open **My account** and create a key under **RollHelper connection**. You need Trader+ access.
2. Open `chrome://extensions` and **switch the old RollHelper off**. Both together would do everything twice, so this one does nothing while it sees the old one.
3. Turn on **Developer mode**, click **Load unpacked**, choose this folder.
4. Click the RollHelper icon, paste the key on the **API Connection** page, then reload CSGORoll.

Everything that touches trades is off at first. "Keep the Steam token fresh" is the only exception, as in 1.x.
A config exported from the old RollHelper can be imported on the **API Connection** page.

After changing a file: click the reload arrow on the extension in `chrome://extensions`, then reload CSGORoll.

## Changes from 1.5.0

* Prices come from Skin Search (`GET /api/v1/prices`) with the user's own key, not from CSPricebase.
* Left out: the CSPricebase banner, its update check and trade tracking to its dashboard.
* The safeguard stops a sale it cannot check (no price, or only prices marked as wrong). 1.x accepted it.
* A purchase is never taken for a sale when CSGORoll leaves the seller out.
* A Steam offer that was still being sent when its trade fell through is cancelled too.
* The Steam token comes from the browser's Steam sign-in (the `steamLoginSecure` cookie), renewed when less than 2 hours are left.
  Steam emptied the address 1.x used. Only the token of the Steam account linked to CSGORoll is ever sent there.
* Only one tab handles trades, markup decay and the Steam token. When it closes, the next one takes over.
* It keeps reconnecting; failed accepts are reported; new Steam items are found without reloading the page.

## Trade history

RollHelper icon, then **Trade history**. It shows the trade offers of the Steam account this browser is signed in to, incoming and sent,
and for each one the CSGORoll sale or purchase behind it, and whether it was reversed. It only reads; no button changes anything.

* **The list is Steam's:** `IEconService/GetTradeOffers`, with the token from the browser's own Steam sign-in. The token goes only to
  `api.steampowered.com` and is not stored. The names of trade partners come from Steam's public mini profiles.
* **Names and pictures:** Steam sends many past offers without them. They are taken from `GetTradeHistory`, then from Steam's item list
  (`ISteamEconomy/GetAssetClassInfo`, 100 at a time), then from the item's public page (`steamcommunity.com/economy/itemclasshover`, only for
  offers on screen, without the sign-in), and last from the matched CSGORoll trade.
* **CSGORoll adds** price, markup, fee, payout, profit, float, pattern, stickers, buyer or seller, times and status. It is asked with the
  browser's own CSGORoll sign-in, 50 trades at a time, at most 4 requests per visit, back to the oldest offer shown and up to half a year
  (for the purchase behind a sale). What CSGORoll does not send is left out, never shown as 0.
* **Which trade belongs to which offer** (`pair` in `src/shared/roll-trades.js`, in this order, each used once):
  1. CSGORoll names the Steam offer.
  2. The same Steam item ID, the same direction, the same people, and the offer came after the buyer.
  3. Without an item ID: same partner, same skins, within a day, and only one offer and one trade fit.

  4. For your purchases CSGORoll hides the seller and the item ID: same Steam account, same skins, the offer at most two hours after
     joining, and only one offer and one trade fit.

  Anything less certain stays unmatched. A completed trade is never matched with an offer that was not accepted.
* **Reversed:** an offer stays "accepted" on Steam when its trade is reversed. So `GetTradeHistory` is asked too (status 12: reversed; 5 to 7:
  by Steam Support), again and again until the seven days of trade protection are over. A trade CSGORoll lists as `REVERTED` is marked as
  well. Steam does not say who reversed it.
* **Profit:** only when the same physical item (pattern and full float) was bought and sold on CSGORoll and both amounts are final.
* **A click on a skin** opens exactly that skin on skinsearch.eu: wear, StatTrak, Souvenir and Doppler
  phase. Steam leaves the phase out of the name, so it is read from the picture's address (`src/shared/offers.js`). If Steam ever changes
  those addresses, the link leads to the Doppler without a phase.
* **Kept in the browser profile:** the latest 500 offers per Steam account (`tradeOffers:<id>`) and 1000 trades per CSGORoll account
  (`rollTrades:<id>`), so they show at once and stay when Steam drops them.

## Where things are

| Folder | What |
| --- | --- |
| `src/shared` | Addresses, names, price maths, settings. No browser code except loading the settings |
| `src/background` | Everything that talks to Skin Search, CSGORoll's API, Steam, Pushover and Discord |
| `src/content` | Runs in CSGORoll: live connection, trades, decay, prices on cards |
| `src/popup` | The popup: settings (`popup.js`) and trade history (`history.js`, logic in `src/shared/offers.js` and `roll-trades.js`) |

No build step and no dependencies. The API key is sent only to `https://skinsearch.eu` (`SITE` in `src/shared/config.js`).
Settings and keys are stored unencrypted in the browser profile, like those of any extension.

## Tests

* `node --test tests/shared.test.mjs`: names, links, price maths, safeguard, settings.
* `node --test tests/offers.test.mjs`: Doppler phases, sent and incoming, items, merging, filters, reversals.
* `node --test tests/roll-trades.test.mjs`: CSGORoll trades, matching them with offers, profit.
* `tests/history.test.mjs`: the trade history in the popup, in Chromium with made-up Steam offers and CSGORoll trades. Needs no Skin Search and no key.
* `tests/browser.test.mjs`: the whole extension in Chromium against a fake CSGORoll and Steam (how to run: top of the file).
  Real trades are not covered; CSGORoll and Steam can answer differently than the fake ones.

## Before giving it to anybody

* `REFERRAL_CODE` in `src/shared/config.js` is still the one of the original authors (`RLHLPR`); it is applied on CSGORoll automatically, as in 1.x.

## Licence

GPL v3 (see `LICENSE`), like the original. The icons are from Lucide (ISC licence). Whoever gets the extension may have the source and pass it on.
