# Partners

Partners is a four-seat, turn-based board game for two teams. Yellow plays with Blue, and Green plays with Red. Move all eight of your team's marbles home to win.

## Play online

1. Open the site and select **Create a room**.
2. Copy the invite link using the room-code button. Friends can open the link or enter the code on the home page.
3. Choose your seats. The host can fill any empty seats with bots, set a difficulty, and start the game once all four seats are filled.
4. At the start of each deal, choose a card to give your partner. When it is your turn, choose a card and a highlighted marble. If none of your cards are playable, drop your hand and pass.

The opening player moves one seat on with every deal. A swap trades the two marbles' track squares, not their colors. In your home lane, a marble can stop in any empty slot it can reach without jumping another marble. A **−4** can back the outermost marble out of the lane if its path is clear. Use the speaker button to mute or unmute the game's sound effects; they start after you interact with the page.

Rooms are unlisted: anyone with the link can watch or claim an available seat before play starts. There are no accounts or public matchmaking. Reopen the same room in the same browser to resume your seat. Bot turns advance while somebody is watching the room (the room's own timer plays them); matches pause when nobody is connected. Only the host can reset the room, which returns the existing seats to the lobby for a rematch.

## Develop and deploy (Cloudflare)

The site runs on Cloudflare's free plan: the pages are static files, and every room is one **Durable Object** (SQLite-backed) that
stores the room, plays the bots with a timer, and pushes every change to the players over a **WebSocket**, so nobody polls.

```sh
npm install
npm test           # rules, room, Durable Object, Worker and app tests (plain Node, no Cloudflare needed)
npm run dev        # wrangler dev: the whole site locally at http://localhost:8787
npx wrangler login # once
npm run deploy     # publishes to https://partners.<your-subdomain>.workers.dev
```

Deploys are free on Cloudflare (no per-deploy cost). The free plan caps each day (100,000 Worker requests, 100,000 Durable Object
requests, 13,000 GB-s of Durable Object time) and resets at 00:00 UTC. Past a cap, requests fail until the reset; nothing is billed.
To test multiplayer locally use a normal window and a private window so they get separate guest sessions.

Settings (Cloudflare dashboard → the Worker → Settings → Variables, or `vars` in `wrangler.jsonc`):

| Variable | Meaning |
| --- | --- |
| `PARTNERS_SHARED_LEARNING` | `off` (default) or `on`. On: bots learn how humans play and the Adaptive level climbs, shared by all rooms. It costs extra requests and CPU, so it is off for the free plan. |
| `PARTNERS_ICE_SERVERS` | Optional JSON array of ICE servers (add a TURN server for networks that block direct voice calls). |

## Project layout

| Path | Responsibility |
| --- | --- |
| `public/` | The static site: entry point, styles, art, and the browser game |
| `public/game/` | Browser controller, board renderer, rules shared with the server, and `live.js` (the WebSocket) |
| `public/app/` | The Android build and its update manifest (written by `scripts/release-android.mjs`) |
| `src/worker.js` | Cloudflare Worker: routes `/api/rooms/...` to the right room, serves `/install` and `/api/app/latest` |
| `src/room-do.js` | The room's Durable Object: storage, WebSocket pushes, voice relay, bot timer, clean-up |
| `game/` | Room actions, the HTTP API (still used as a fallback) and the bot's entry point |
| `game/ai/` | The bot's brain: features, neural net, play style, learning, simulator |
| `scripts/` | Training and benchmark scripts, the older brains they compare against, and the Android release helper |
| `wrangler.jsonc` | Cloudflare configuration |
| `test/` | Rule, permission, room, Durable Object and Worker tests |

Clients get each new version of the room pushed over their WebSocket and send action intents over plain HTTP. The room object
computes legal moves, sends every seat only its own hand, and uses a version check so two requests cannot overwrite one another.
If the WebSocket cannot connect, the page falls back to asking every couple of seconds (the HTTP API is unchanged). Guest sessions
use an HTTP-only cookie; the stored room contains only its hash. A room nobody touches for two weeks is deleted.

## Android app, haptics and replay

* `public/game/native.js` is the only place the page talks to the Android wrapper (`PartnersNative`). In a normal browser
  vibration uses `navigator.vibrate`, and notifications are skipped.
* A marble sent home plays the `capture` cue and vibrates: a long double-thump when it is one of your team's marbles,
  a short tap when your team sent one home, a tick if you are only watching.
* The ↺ button replays the last three plays on the board and centre pile (the server keeps them in `game.h`).
* The opening player moves on one seat with every deal (`starter()` in `rules.js`).

## Leaving a room

The room header has a back button (‹ Partners). In a lobby, at game over or as a spectator it goes straight home, where you can create a
room or enter another code. During a running game it asks first (tap twice; the phone's back key does the same), then a bot takes your
seat so nobody is left waiting. If the host leaves, host controls pass to the next human at the table. The server side is the `leave`
action in `game/room.js`.

## The bots

**Levels.** Normal, Hard and Master differ only in how often the bot deliberately plays a random legal move (6%, 1.5%, 0%).
**Adaptive** starts at Hard strength and only ever gets stricter: each time the team with more humans beats the bots, the room
climbs one rung (1.5% → 1% → 0.5% → 0.2% → 0%). It never eases off, however much the bots win or lose afterwards.

**Personalities.** Crazy and Tactical are variations of Master (no random slips) that lean the brain's own judgement toward a style.
*Crazy* hunts: it loves knocking marbles home (more for ones far along) and holding enemies behind its blocks and start-square holds.
*Tactical* reads the board: it weighs how exposed its marbles are, what it can hit, what its hand can do and what a swap is worth.
How hard each leans is `LEAN` in `game/ai/personality.js`; `node scripts/personalities.js 250` measures them against Master.
Measured (250 games): Crazy makes about 50% more kills than Master and holds enemies back more often, and beats Master 36% of the time
(reckless by design). Tactical plays on par with Master (51%) and takes fewer risks. Its difference from Master is subtle.

**How a bot thinks.** Every legal move is scored by a small neural net (`game/bot-model.json`, 67 inputs) that predicts the
chance the mover's team wins from the resulting position. The inputs cover progress, who can hit whom, blockades, marbles held back
by a blockade or by a marble sitting on its start square (and whose it is), what a swap card is worth to each side, and
card counting: what opponents can still hold, from the cards played, their hand sizes and the bot's own hand. No hidden information is used.

**What it learns, and when.** *(On this Cloudflare build the server does not train: the after-every-game training and its 128-game test are removed to stay inside the free CPU limit. Train offline, as in the last row, and deploy the new `game/bot-model.json`. The two small shared lessons, how humans play and the Adaptive level, are only active when `PARTNERS_SHARED_LEARNING` is `on`.)* Everything the bots learn is shared by **all rooms at once** and kept in the shared room object, so a brand-new room
(after every other room has closed) starts with all of it. Nothing is tied to a player's identity.

| When | What | Where it lives |
| --- | --- | --- |
| During a game, on every human move | How humans play, across all rooms: a small correction the bots add to their own scores once they have seen ~150 human moves. Rooms playing at the same time merge their lessons (changes are added on top of the latest copy, never overwritten) | A small stored row named `BRAIN-STYLE` in the shared Durable Object. Other servers pick it up within about 5 seconds |
| When humans beat the bots | The Adaptive level climbs a rung for everyone. It never comes back down | Same `BRAIN-STYLE` row |
| After every finished game | The shared brain trains on the whole game (humans' and bots' moves). After 8 games the trained copy must beat the live brain in 128 simulated games (at least 58%) before it replaces it | (Not used on this build.) |
| Offline, on your computer | The big improvements: `node scripts/train.js --minutes 30 --model game/bot-model.json --lr 0.0005`, then `node scripts/bench.js 300 game/bot-model.json scripts/bot-model.v2.json` before shipping a new model | `game/bot-model.json` |

Neither row can be opened as a room (their codes aren't valid room codes). Code updates keep everything the bots learned; shipping a new `bot-model.json`
resets the shared *brain* to that file (the learned style and the Adaptive rung stay).

Learning is best-effort: if the shared store is unavailable the bots keep playing with the shipped brain.

**Measured** (simulated games on these rules, 300 per row, ±5.5%): the shipped brain beats the previous version 62% at Master and 58%
at Hard, and beats the original brain 63% (vs its Hard) and 67% (vs its Master). Bot-vs-bot numbers only; nothing here has been measured against strong human players yet.

## Android app: install link, updates, voice and sharing

* The Android wrapper project (a WebView exposing `PartnersNative`) is **not** part of this repository: build and sign the APK from it.
* **Publish a build:** `node scripts/release-android.mjs app-release.apk <versionCode> <versionName> "note"`, then `npm run deploy`.
  The script copies the APK to `public/app/Partners.apk` and writes `public/app/latest.json` (it must stay under 24 MB, and the
  version code must go up).
* **Keyboard shortcuts (PC):** `1`–`4` pick a card (in the swap phase press it again, or Enter, to give it), then `1`–`4` pick one of your marbles (only valid ones respond). For a swap card, pick a marble, then `Tab` switches colour and `1`–`4` picks the marble to swap with. When one marble has several moves, `1`–`9` pick the move. `Esc` goes back; Enter confirms a split 7.
* **Viewing the web game on Android (developer bypass):** Android browsers are sent to the app page. Open `https://<your-site>/?web=1` once in that browser and it sets a cookie that lets it play the site normally; `?web=0` removes it. Setting the `ANDROID_GATE` variable to `off` disables the redirect for everyone.
* **`/install`** starts the download when tapped on an Android phone. **`/api/app/latest`** is the update manifest the app reads each
  time it opens (see `game/app-api.js`).
* **Voice chat** is peer to peer (WebRTC). The setup messages (offer, answer, ICE) travel over the room's WebSocket and are relayed by
  the room object without being stored; the host's two switches are part of the room. Without a WebSocket it falls back to
  `/api/rooms/<code>/voice` requests.
* **Share** on the win screen saves a picture of the result and final board.

## Google sign-in and leaderboards

**Sign-in is required to play.** Once a Google client id is set (and the `Stats` object exists), the home screen shows only the sign-in until the player is signed in: no *Create a room*, no room code box, no *Resume*, no leaderboards. The server enforces it too: every `/api/rooms/...` request (create, join, watch, WebSocket, voice) and the leaderboard answer `401 {signinRequired: true}` without a valid login, so an old page or a script cannot get around the screen. Suspending an account or signing out cuts it off within 30 seconds. Without a client id nothing could sign in, so the game stays open; `REQUIRE_SIGNIN` = `off` in `vars` switches the requirement off.

**Old app versions are locked out.** The app now reports `PartnersApp/<name> PartnersBuild/<code>` in its user agent. When the published release (`public/app/latest.json`) is marked `mandatory`, any app with a lower build (including every app from before this existed) gets an "Update Partners" page and `426` from the API, while `/install`, `/dl/` and `/api/app/latest` keep working so it can update. `MIN_APP_BUILD` in `vars` can raise the minimum by hand. Publish with `--mandatory` to turn this on.

1. In Google Cloud Console (APIs & Services → Credentials) create an **OAuth client ID** of type *Web application*. Under *Authorised JavaScript origins* add your site's address (for example `https://partnersonline.<you>.workers.dev`).
2. Put that client id in `wrangler.jsonc` under `vars` → `GOOGLE_CLIENT_ID` and push. (Set it in the file, not the dashboard: the file overrides dashboard variables on each deploy.) The first deploy also creates the `Stats` Durable Object that stores accounts and results.
3. Android app: see `docs/ANDROID_GOOGLE_SIGNIN.md`.

Rules: players are shown by their Google first name (up to 14 characters). Only games with at least two human players still seated at the end count. A seat counts for the leaderboards when the player was signed in at the moment they sat down. Pairs are two signed-in partners on the same team.

**More on accounts.** Signed-in players can rename themselves (2–14 characters) from the home screen. A **Bots** leaderboard ranks players who are the only human at the table (you and a bot partner against two bots), per bot level. **Saved games:** the 💾 button (or *Save game* on the win screen) keeps the game so far, with every move, for 24 hours. Each person has one slot, and the next save replaces it. *Replay saved game* on the home screen plays it back from the first move. The share picture lists the winners and the players they beat, with bots marked.

**Rate limits** (per address, kept in the Stats object): sign-in 10 per 5 minutes, rename 6 per minute, leaderboard and saved-game reads 60 per minute, new rooms 20 per 10 minutes. Saving is 10 per minute per account.

## Admin panel

1. Put your Google email in `wrangler.jsonc` under `vars` → `ADMIN_EMAILS` (several are fine, separated by commas) and push.
2. Open `https://<your-site>/admin` and sign in with that Google account. An account becomes an admin when it signs in with a *verified* Google email on that list (the email is only compared, never stored). Remove an email from the list and that person loses admin the next time they sign in (use *Sign out everywhere* on their account to cut it off at once).
3. What you can do there: **Overview** (accounts, new and active players, signed in now, games, saved games, suspended); **Accounts** (search, joined / last seen, wins, rename, suspend and reinstate, sign out everywhere, delete a saved game, reset leaderboard stats, delete the account, CSV export); **Activity** (registrations, sign-ins, renames, saves, finished games, blocked sign-ins and every admin action, last 5,000 kept); **Game settings** (an announcement shown on the home screen, and maintenance mode that stops new rooms).

On an Android phone's browser the site redirects to the app page, so open `/?web=1` once first (see above) or use a computer.

**Rooms in the admin panel.** The *Rooms* tab lists rooms that have had at least one move, newest first, with Active (a game in play and something happened in the last 15 minutes) or Inactive (lobby, finished, or paused). *Close room* sends everyone in it home and deletes the game. Rooms report to the panel when their phase changes and at most once a minute, so the list can lag by about a minute. **Replays** now begin with the card exchange of each deal (the four cards handed over appear in the middle). In a game that is still going, a saved replay leaves out the current deal's exchange.
