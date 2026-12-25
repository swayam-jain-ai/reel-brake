# Reel Brake 🥔🚂

A Chrome extension that makes Instagram Reels worse, in funny stages, once you've watched the number of reels you said you would.

When you open Reels it asks **"How many reels this time?"** Pick 5, 10, 15, 20, 30 or type your own number. Then:

| Reel | What happens |
|---|---|
| your number | 🥔 144p potato mode: blurry, washed-out video |
| +5 | 🚂 a train chugs across the screen (or ✈️ a plane takes off for Real Life) |
| +10 | 📞 fake incoming call (Mummy, Papa, Future You…). Pick up and get roasted, or decline and get texted. Video goes grey, audio goes slow and deep |
| +20 | credits roll, then a stats card (reels, minutes, metres of scrolling, today, this week) |
| after that | every new reel hides for 2 seconds |

If you don't pick, it's 10, so you get the potato at 10, the train at 15, the call at 20 and credits at 30. A break of 20+ minutes starts a new session, and it asks again.

Nothing leaves your browser. No server, no analytics. The only permission is `storage`.

> 🔊 The train, plane and call play sounds (made in code, no audio files). Set `SOUND_ON: false` if you scroll in class.

**Alt+Shift+R** (Option+Shift+R on Mac) on Instagram restarts your session: count goes back to 0 and it asks your number again.

## Install (about 3 minutes)

Easiest: on this page click the green **Code** button, then **Download ZIP**, and unzip it. GitHub ZIPs unzip into a folder inside a folder, so pick the folder that has `manifest.json` in it.

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and pick the `reel-brake` folder
4. Open instagram.com/reels

If Chrome later asks you to "disable developer mode extensions", click the X / Keep. It's just Chrome being careful.

This also works in Brave, Edge and Arc, using the same steps on their extensions page.

**Update:** download the ZIP again (or `git pull`), then hit the ↻ reload button on the Reel Brake card in `chrome://extensions`, then refresh Instagram.

## Settings

Everything lives in one place: `CONFIG` at the top of `logic.js`.

```js
STAGES_ON: true,      // false = only count, no stages (for the baseline, see below)
DEBUG: false,         // logs "[reel-brake] reel …" to the console
DEV: false,           // every stage in 4 reels, for testing
SOUND_ON: true,       // whistle, ringtone, booms
VOICE_ON: false,      // robot voice reads the roast during the call
DEFAULT_BUDGET: 10,
OFFSETS: [0, 5, 10, 20],  // potato, train/plane, call, credits = your number + this
IDLE_MIN: 20,         // this long without a reel = new session
```

After changing anything, reload the extension and refresh the tab.

### Baseline (did it actually help?)

For the first 3 days set `STAGES_ON: false`. It just counts. Then turn it back on and compare. To see your daily numbers, open DevTools on Instagram, choose **Reel Brake** in the console's context dropdown (it says "top" by default), and run:

```js
chrome.storage.local.get('rb').then(r => console.table(r.rb.history))
```

Start fresh (wipes all counts):

```js
chrome.storage.local.clear()
```

## Develop

Needs Node 20+.

```sh
node --test
```

The logic (counting, sessions, stages, time, midnight, history, conversions) is in `logic.js` and has no browser code, so it's all tested. `content.js` only watches the page and draws things. The copy is in `packs.js`. Rule for new lines: roast the scrolling, never the person.

To click through every stage quickly, set `DEV: true` and `DEBUG: true`, reload the extension, pick 1, then scroll 4 reels. Press Alt+Shift+R to go again, no reinstall needed.

## Troubleshooting

Warnings show in the DevTools console as `[reel-brake] CODE`.

| Code | What it means | Fix |
|---|---|---|
| `RB_CTX_INVALID` | You reloaded or removed the extension while Instagram was open | Refresh the Instagram tab |
| `RB_NO_VIDEO` | On a Reels page but no video found for 30 s. Instagram probably changed its page | Update the extension; if it's still there, open an issue with the URL path |
| `RB_STORAGE_FAIL` | Chrome couldn't save. It'll retry on the next reel | Usually harmless. If it keeps happening, restart Chrome |
| nothing happens at all | Only the Reels tab counts (`/reels/…` or `/reel/…` in the address bar), not reels in the home feed | Open instagram.com/reels |

## Known limits

- Only reels on the Reels tab and reel links count, not reels autoplaying in the feed.
- Reels you skip in under half a second may not count, so the count is a minimum.
- Two Instagram tabs at once: counts merge, but stages can fire a bit late or twice.
- Laptop only for now. Android comes if people like it.
