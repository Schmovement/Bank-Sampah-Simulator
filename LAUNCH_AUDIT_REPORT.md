# Launch audit report (t-minus): Bank Sampah Simulator, main web

- **Audited code:** branch `main` @ `f76cad0` (the version live at `bank-sampah-simulator-production.up.railway.app`).
- **Fixes:** in a separate worktree `live-sync-audit` on branch **`t-minus-audit`**. `main`, the live Railway service and the real database were **not** changed.
- **Local testing:** used a separate database (`live_experiment_audit`) and a throwaway admin key generated for the test. The real admin key and real data were never used.
- **Date:** 2 Dec 2026.

---

## 1. Detected stack

| Area | Found | Conditional items |
|---|---|---|
| Framework | Node.js + Express 4 (static files) + Socket.io 4 (realtime) | — |
| Database | MongoDB Atlas (`mongodb` driver 6), DB `live_experiment` | NoSQL, not SQL/Supabase: RLS items mapped to server-side checks |
| Auth | No user accounts. Participants get a random browser ID. Admin uses one shared key (`ADMIN_KEY`) | Password/OTP/email/OAuth items **N/A** |
| Hosting | Railway (HTTPS edge, Singapore region) | — |
| Payments | None. Prize money is paid **manually** by admins to e-wallet/BCA numbers collected in-app | Business-logic items applied to the prize leaderboard |
| Uploads, email/SMS, AI, analytics | None | **N/A** |
| Third parties in the browser | Google Fonts, cdnjs (three.js r128, pdf.js 3.11.174) | CDN/SRI and font items apply |
| Mobile app store | No (web only) | `app-store.md` **N/A** |

---

## 2. Findings and fixes, by severity

### Critical / High (security)

| # | Finding | Status | Files |
|---|---|---|---|
| S1 | **Real secrets in public git history.** A file named `env` with `MONGODB_URI` (user `admin` + password) and `ADMIN_KEY` was committed in `f408b1d` (28 Oct 2026) and deleted in `fbd0e6d` (30 Oct). The GitHub repo is **public**, so anyone can still read it in history. The current local `.env` has a **different** Mongo password and a different admin key, which suggests both were changed since. | **Needs human:** confirm in MongoDB Atlas that user `admin`'s password was changed after 30 Oct, and that `ADMIN_KEY` on Railway is not the old one. Purging history is a separate choice (see §6). | — |
| S2 | **Anyone could crash the whole server with one message.** Every socket handler called `ack()` assuming it was a function. Sending any event with a non-function last argument (e.g. `admin:goto-info` with a string) threw `TypeError` → Node exited → every participant disconnected. Reproduced locally; no login needed. | **Fixed:** `safeAck()` normalises the callback in all 9 handlers, plus process-level `unhandledRejection`/`uncaughtException` loggers. Re-tested with 189 malformed messages; the server stayed up. | `server.js` |
| S3 | **Prize leaderboard trusted the browser's score.** `game:score` accepted any `skor/total` from 1 to 50 and an optional time, so one console command (`{skor:50,total:50}` or `{skor:12,total:12}` with no time) took #1 and Rp 100.000. | **Fixed (mitigated):** total must equal the real 12 items; time is required and must be ≥ 10 s (12 items × 1.2 s auto-advance makes faster impossible). Tested: no-time, 2 s, total 50, negative, string → all rejected; a real 9/12 in 42 s → accepted. **Residual risk:** a determined cheater can still send a plausible fake (12/12 in 15 s). See §6. | `server.js` |
| S4 | **No security headers** on the live site (no CSP, X-Frame-Options, nosniff, Referrer-Policy, HSTS) and `X-Powered-By: Express` revealed. The site could be framed (clickjacking the admin panel). | **Fixed:** CSP (`script-src 'self' cdnjs`, `frame-ancestors 'none'`, `object-src 'none'`), X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy, HSTS on HTTPS; `x-powered-by` off. Admin inline script moved to `admin.js` so CSP can forbid inline scripts. Verified: three.js, PDF.js (with worker), fonts and socket all still work, with no console errors. | `server.js`, `public/admin.html`, `public/admin.js` (new) |

### Medium

| # | Finding | Status | Files |
|---|---|---|---|
| S5 | **Admin key guessing not really limited.** After 5 wrong keys the socket disconnected, but the attacker could reconnect immediately and continue. `/api/export`, `/api/payouts`, `/api/payouts.csv` had no limit at all. | **Fixed:** per-IP lockout shared by socket and HTTP: 10 wrong keys → 5 minutes. Kept loose on purpose because a classroom shares one campus IP with the admin. Tested on socket (across reconnects) and HTTP (429). | `server.js`, `public/admin.js` |
| S6 | **CDN scripts without integrity (SRI).** A compromised cdnjs file would run with full page access. | **Fixed:** `integrity` + `crossorigin` on three.js and the dynamically loaded pdf.js (official hashes from the cdnjs API). PDF.js worker: no SRI possible for workers; it is limited by CSP `worker-src`. | `public/index.html`, `public/app.js` |
| S7 | **Socket.io accepted connections from any website** (cross-site WebSocket). | **Fixed:** `allowRequest` rejects a foreign `Origin`. Tested: `evil.example` → 403, own origin → 200. | `server.js` |
| S8 | **Unlimited participant creation** could fill the database from one machine. | **Fixed:** max 300 new participants per IP per 10 minutes (high enough for a shared campus IP). | `server.js` |

### Bugs and UX (polish-and-flows)

| # | Finding | Severity | Screen | Status |
|---|---|---|---|---|
| B1 | `index.html` loaded `daur3d2.js`, `daur3d3.js` and `daur3d4.js`, which don't exist (all four practices are in `daur3d.js`): **6 console errors on every page load**. | Major | All | Fixed |
| B2 | Unresolved **git merge-conflict markers** in `style.css` (`<<<<<<< HEAD` … `>>>>>>>`); the browser dropped the rule after the marker. | Major | All | Fixed (HEAD content kept, no visual change) |
| B3 | Sending an incomplete quiz only said "Jawab semua pertanyaan dulu." with no hint which question. | Major | Pre/Post-task | Fixed: names the numbers, outlines the cards with text "belum dijawab", scrolls and focuses the first one |
| B4 | Admin phase buttons gave no success feedback and no timeout; "send to info" only wrote to the browser console. | Major | Admin | Fixed |
| B5 | Prize number errors only said "tidak valid, contoh 0812…" without saying what was wrong. | Major | Claim dialog | Fixed: specific messages (characters to remove, wrong prefix, how many digits missing/extra) |
| B6 | Results cards: score wrapped to two lines ("10 /" + "10") and an empty slot appeared at ~600 px. | Minor | Results | Fixed |
| B7 | Same browser-tab title on every screen. | Polish | All | Fixed |
| B8 | Screens popped in instantly. | Polish | All | Fixed: 200 ms transition, off under `prefers-reduced-motion` |
| B9 | Hover lift "stuck" after tapping on phones. | Polish | All | Fixed (`hover: none`) |
| B10 | "post-test" vs "post-task" wording; admin page had no `h1`. | Minor | Admin | Fixed |
| B11 | Leftover dev comment `// <-- baris baru ini` and a debug `console.log`. | Polish | Server | Fixed |
| B12 | No friendly 404 (Express "Cannot GET"). | Minor | — | Fixed: `404.html` with a link back |

---

## 3. Attack scenarios (security.md §2.14)

| # | Scenario | Result |
|---|---|---|
| 1 | Type `/admin` and get in | **Blocked:** panel needs the key; every admin socket event and API checks `socket.data.admin` / key server-side |
| 2 | Change an ID to see another user's data | **Blocked:** events act only on the socket's own `uid`; others' data only as top-3 names/scores (by design); payout numbers only to admin (last 4 digits to owner) |
| 3 | Find an API key in the browser | **Blocked:** no secrets in `public/`; answer key stays server-side |
| 4–7 | Edit price / order −1 / fake payment / reuse discount | **N/A** (no checkout). Equivalent, the prize score, is covered by S3 |
| 8 | Become admin at signup | **Blocked:** no signup; admin flag only set after a valid key |
| 9 | Guess the login code | **Mitigated:** S5 lockout; key is 23 characters |
| 10 | AI prompt injection | **N/A** (no AI) |
| 11 | Script in a username | **Blocked:** tested with `Audit <b>Tester</b> O'Brien`, which renders as text (`textContent` everywhere; the only `innerHTML` is the app's own SVG in `daur.js`) |
| 12 | Upload a bad file | **N/A** |
| 13 | `.env`/secrets in git | **Failed:** found in history (S1), needs human |
| 14 | SQL/NoSQL injection | **Blocked:** `uid` regex-checked, answers must be integers, no user-supplied keys/operators reach queries; `{$gt:""}` payload tested |
| 15 | Skip login with a header | **N/A:** no header-based auth |
| 16 | Download `.git` | **Blocked** (live: 404) |
| 17 | Read a storage bucket | **N/A** |
| 18 | Leaked passwords | Not tested by design (no logging in with leaked credentials); see S1 |
| 19 | Wipe an open database | **Blocked:** reset only via admin; Atlas not reachable from the browser |
| 20 | Malware via CDN script | **Mitigated:** S6 (SRI) + CSP |
| 21 | SMS bill | **N/A** |
| 22 | Forge a JWT | **N/A** |
| 23 | Pre-register someone's email | **N/A** |
| 24 | Forgotten subdomain | **Needs human:** only `*.up.railway.app` in use; no custom domain found |
| 25 | SSRF to cloud keys | **N/A:** server fetches no URLs |
| 26 | Path traversal | **Blocked:** `express.static` (live `/../server.js` → 404) |
| 27 | Poisoned reset link | **N/A** |
| 28 | Source maps | **Blocked:** none shipped |
| 29 | Invisible frame | **Fixed** (S4: `frame-ancestors 'none'`, X-Frame-Options DENY) |
| 30 | Open redirect | **Blocked:** only fixed redirect `/info.html` → `/` |
| 31 | Email enumeration | **N/A** |
| 32 | Change email from a stolen session | **N/A** |
| 33 | Reuse an OTP | **N/A** |
| extra | Crash the server with one message | **Fixed** (S2) |

---

## 4. Checklist status (other items)

**Security:** Debug/admin endpoints locked ✔ · `.gitignore` covers `.env` ✔ · Errors generic, no stack traces to users ✔ · Input validated server-side ✔ · HTTPS forced by Railway (HTTP→301) ✔, HSTS added (S4) · CORS: none sent ✔ + origin check (S7) · Logging: console only, no secrets logged ✔; real monitoring **Needs human** · Atlas encryption at rest and backups **Needs human** to confirm in Atlas · `npm audit`: **Not run**, because the npm registry was unreachable from this network (timeouts). Installed: express 4.22.3, socket.io 4.8.4, mongodb 6.21.0, dotenv 16.6.1. Run `npm audit` when online. All four packages are real, well-known, and MIT/Apache licensed.

**UX:** Realtime status ✔ (Socket.io, reconnect text) · Primary action per screen ✔ · No account needed ✔ · Branding consistent ✔ · Profile/logout **N/A**.

**Reliability:** Double-submit blocked (buttons disable while saving) ✔ · Apostrophes/non-ASCII names ✔ (tested) · Refresh mid-flow resumes ✔ · Server restart keeps phase ✔ · Time zones: timestamps stored UTC ✔ · Password reset, account deletion, photos, payments **N/A** · Traffic spike: `pushStats` debounced ✔. `topScorers` reads every scorer on each result call; fine for a class, would need an index or limit for thousands.

**Accessibility (WCAG 2.2 AA):** One `h1` per screen ✔ (admin fixed) · Labels on all inputs ✔ · Focus ring ✔ · `prefers-reduced-motion` ✔ · Touch targets ≥ 24 px ✔ · Inputs ≥ 16 px on mobile ✔ · Missing quiz answers now shown with text, not color only ✔ · Contrast: automated scan found no failures (demo audit, same CSS) ✔ · Drag game has a button alternative ✔ · Accessibility statement **Needs human** (optional for a research tool).

**Design bans:** none found (no gradient text, glassmorphism, emoji headings).

**Legal:** see §6. Added a **draft** privacy notice `privasi.html`, linked in the footer and in the prize dialog. It is clearly marked as a draft, with `[ISI]` placeholders. No cookies/trackers, so no cookie banner needed ✔. Data minimization: only what the research and prizes need ✔.

**SEO / public pages:** Mostly **N/A** (a research tool, not a marketing site). Added: meta description, per-screen titles, 404 page, privacy link in footer. Admin keeps `noindex`.

---

## 5. Companion tools

| Tool | Status |
|---|---|
| Playwright MCP | **Suggested and installed:** added to `live-sync-audit/.mcp.json`. The `claude` CLI isn't on this machine's PATH, so it activates in a new session opened in that folder. This audit used the built-in browser for flows. |
| Cloudflare security-audit skill | **Already covered:** already in `~/.claude/skills/security-audit`. Ran as a focused second review, which found S2. |
| Playwright Test | **Suggested and accepted, not installed:** `npm init playwright@latest` needs the npm registry, which timed out. Run it when online. |
| Others | Not relevant (no Supabase/Stripe/React component libraries) |

---

## 6. Decisions waiting for you

1. **Rotate and confirm secrets (S1).** Confirm in Atlas that user `admin`'s password changed after 30 Oct 2026, and that Railway's `ADMIN_KEY` is new. If unsure, set a new password and key now. Optional: purge the `env` file from git history (`git filter-repo` + force-push). This rewrites shared history for everyone on the repo, so only do it after rotating and after telling your team.
2. **Verify winners before paying (S3 residual).** The server now rejects impossible scores, but cannot prove a 12/12 in 15 s was played honestly. Suggest: admins check the top 3 in person before sending Rp 175.000, or the game moves to server-driven rounds.
3. **Consent before data collection.** Add a short consent line or unticked checkbox on the name screen ("Saya setuju data jawaban saya dipakai untuk penelitian…"), linked to the privacy notice. This changes onboarding, so it's your call; your ethics committee may require it.
4. **Finish the privacy notice.** Fill in the `[ISI]` parts (contact, retention period, how results are published) and have your supervisor or ethics committee review it. It references UU No. 27 Tahun 2022 (Pelindungan Data Pribadi).
5. **Self-host fonts** instead of Google Fonts, so visitor IPs don't go to Google. This is a GDPR-oriented recommendation and low priority for an Indonesian campus study.

---

## 7. Remaining risks

- S1 until confirmed or rotated.
- S3 residual (plausible fake scores).
- Rate limits are in memory and reset when the server restarts; fine for a single Railway instance.
- `npm audit` not run (network).
- Fixes are **not live** until branch `t-minus-audit` is merged into `main` (Railway auto-deploys `main`).

## 8. Verdict

**Live site as it is now (`main` @ f76cad0): No-Go.** S2 lets anyone take the whole session offline with one message, and S1 is unconfirmed.

**Branch `t-minus-audit`: Go, conditional on §6 item 1** (confirm or rotate the leaked secrets). No open Blocker bugs; all critical/high code issues are fixed and re-tested.

## 9. Human-only checklist

- [ ] Rotate or confirm MongoDB `admin` password and `ADMIN_KEY` (S1)
- [ ] Two-factor auth on GitHub, Railway, MongoDB Atlas
- [ ] Billing alert / spend cap on Railway (trial ends ~14 Dec 2026)
- [ ] Confirm Atlas backups and encryption at rest
- [ ] Run `npm audit` and `npm init playwright@latest` when the npm registry is reachable
- [ ] Review and complete the draft privacy notice with your supervisor or ethics committee
- [ ] Decide on items 2, 3 and 5 in §6
