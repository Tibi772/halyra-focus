# Halyra Focus

**Free app & website blocker for macOS, Windows and Android — with a web app for iPhone.** Focus sessions, Pomodoro, schedules, daily time limits, focus sounds, three strictness modes (you can always turn it off — or lock it), local-only stats and five themes, three of them retro.

No account needed (optional email account syncs all devices). No tracking. MIT licensed.

| | |
|---|---|
| Platforms | macOS 12+ (Apple Silicon & Intel, universal build) · Windows 10/11 x64 |
| Blocks | Desktop apps (closed on launch) · Websites in every browser (system hosts file) |
| Modes | Flexible (stop anytime) · Patient (stop after a pause) · Locked (stop after timer, emergency exit) |
| Extras | Schedules incl. overnight · Pomodoro · PIN lock · Tray/menu-bar timer · Stats · Rose window (a pane of glass per session) · EN/HU UI |
| Shield | Always-on lists (no focus needed; adult content & gambling presets) · keyword blocking in URLs/searches/tab titles · forced SafeSearch (Google, Bing, YouTube Restricted Mode) via hosts + Windows browser policies + Android DNS · optional 1/24/72 h cool-down before an always-on list can be loosened (synced; the website can't loosen it) |
| Earn | Earn-to-unlock lists: focus earns minutes (rate 1:2–1:6) that open them for 5–15 min, from the app or the block page |
| Limits | Per-list daily allowance: counts app run-time + time a listed site is the front browser tab (macOS: Safari/Chromium via JXA; Windows: browser window titles) → blocked until midnight |
| Sync | Optional Supabase account (`src/shared/cloud.json`, `docs/supabase.sql`): lists, schedules, styles, prefs and the running session sync across computers; locked blocks can't be weakened remotely |
| Android | `android/` (Kotlin) + the desktop app's own logic and UI running in a WebView on shims (`src/mobile/`, packed by `tools/build-android-web.js`). A foreground service enforces a precomputed plan (`src/mobile/plan.js`): usage access + block screen for apps, a local DNS-only VPN for sites. CI tests it end to end on an emulator (`android/ci/`). |
| Web app | `website-src/app/` → `/app/` on the site: PWA for phones/browsers, same account — start/extend blocks on all computers, edit sites & limits, toggle schedules |
| Assistant | Understands what you type and operates the app (⌘K / Ctrl K): focus, lists, apps, schedules, daily limits, shields, earned minutes, keywords, the look · Style studio (text → full theme, contrast-checked) · Focus coach. All of it runs on the user's machine: nothing typed leaves it, it answers with no connection, and there is no key, account or allowance. Suggestions come from the person's own last fortnight — what derails them and when, how long their sessions really run, how often they finish. |

## How blocking works

**Apps.** While a block is active the app watches for applications starting and deals with a blocked one the moment it opens, rather than whenever the next sweep comes round: `NSWorkspace` launch notifications on macOS, and on Windows either the kernel's process-start trace (if the app happens to be running elevated) or WMI creation events. On top of that it still sweeps every ~2 s (`ps` on macOS, `tasklist` on Windows) and terminates anything on your lists. The sweep is the authority and the watcher only an accelerator: it is what catches a renamed executable, an app that was already running, and anything the watcher missed, so a watcher that cannot start on a given machine costs a second or two and nothing else. The subscription exists only while something is actually being blocked. macOS apps are matched by bundle name (`/Discord.app/`), Windows apps by executable (`Discord.exe`). System processes and the app itself are never touched.

**Websites.** A tiny helper is installed once with an admin prompt:

- macOS: a `launchd` daemon (`/Library/LaunchDaemons/com.halyra.focus.helper.plist`) runs `helper.sh` as root whenever `/Users/Shared/HalyraFocus/blocklist.txt` changes and every 60 s.
- Windows: a SYSTEM scheduled task runs `C:\ProgramData\HalyraFocus\helper.ps1`, which polls `blocklist.txt` every 2 s.

The app only ever writes a plain list of domains to that user-writable file. The helper validates every line against a strict domain regex and writes `0.0.0.0 <domain>` / `:: <domain>` lines inside its own marked section of the hosts file — so the worst a rogue process can do with the file is block extra sites; it can never redirect a domain. (A `# safesearch` line only switches on a fixed, built-in table that points Google/YouTube/Bing at their own SafeSearch addresses.) Timed blocks carry an `# expires=<unix time>` line: the helper drops them by itself when it passes, so **a timed website block can never outlive its timer**, even if the app is force-quit or deleted. Always-on lists have no expiry by design. Uninstalling the helper (Settings → Website blocking → Remove helper) cleans the hosts file.

## Develop

```bash
npm install
npm start            # run the app
npm test             # unit tests + main-process smoke test (no Electron needed)
npm run preview:ui   # UI in a normal browser with a fake API → preview/renderer/index.html
npm run site         # build the website → website/
```

Code map:

```
src/core/       pure logic, unit-tested: schedules, engine, domains, hosts, unlock modes, stats, helper scripts
src/main/       Electron main process: main.js (windows, tray, IPC, blocking loop), platform.js (OS specifics)
src/renderer/   UI (vanilla JS), 5 themes, custom "Halyra Pixel" font, block overlay
src/shared/     brand + EN/HU translations (used by main and UI)
website-src/    static site generator (content.js has all copy) + assets
tools/          font generator, UI preview
build/          icons, ad-hoc signing hook, NSIS uninstall hook
```

## Release

Every push to `main` runs **Build, test & release**: it builds `HalyraFocus-mac.dmg` (universal) and `HalyraFocus-Setup.exe`, runs the end-to-end self-test of the packaged app on real macOS and Windows runners (`--selftest`: UI, themes, app blocking, website blocking through the helper incl. DNS and connection checks, locked mode, helper removal — screenshots and `results.json` are uploaded as artifacts), and publishes the installers as release `v<version>` (bump `version` in `package.json` for a new release; the packaging config stays in `package.json`, and `tools/dist.js` drives electron-builder through its Node API so the signing overlay can be merged in). The website links to `releases/latest/download/…`, so it always serves the newest build.

The website is built and pushed to the `gh-pages` branch on every push to `main` (GitHub Pages serves that branch). For a custom domain set `"domain"` in `website-src/site.config.json` and add it under Settings → Pages.

### Code signing

Builds are unsigned (macOS builds are ad-hoc signed so they run on Apple Silicon). Users see a one-time Gatekeeper / SmartScreen prompt, and every release carries `SHA256SUMS.txt` so a download can be checked against the build that produced it.

The build is ready to sign: `build/signing.js` reads the credentials from the environment, so adding repository secrets is the whole change — no code edit. With nothing set, the resolved config is identical to the unsigned one (`test/signing.test.js` asserts exactly that). Windows takes either Azure Artifact Signing (`AZURE_*`, signs in CI) or a certificate from the machine's store (`WIN_CERT_SHA1`, for the cloud certificates sold to individuals, which need a local build); macOS turns on with `APPLE_TEAM_ID` and notarizes once the App Store Connect key is there. Which certificate to buy, what it costs and which secret goes where: [docs/ALAIRAS.md](docs/ALAIRAS.md).

## License

MIT © 2026 Halyra. Inter font: SIL Open Font License. "Halyra Pixel" font: original, part of this project.
