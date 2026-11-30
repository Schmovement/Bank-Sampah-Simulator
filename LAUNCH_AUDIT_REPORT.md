# Launch audit report (t-minus) — live-sync-demo

**Scope of this pass:** UX only, limited to the floating page-jump button ("Pindah halaman") added for the judges' demo. Security, legal, SEO, reliability and the rest of the app were **not** audited in this pass. The original `live-sync` project was not touched.

## 1. Detected stack

Node + Express + Socket.io, MongoDB (separate demo database `live_experiment_demo`), plain HTML/CSS/JS in `public/`, light and dark theme through CSS variables in `style.css`. No auth provider, payments or mobile app build. Items about accounts, onboarding, notifications and app stores are therefore not applicable to this component.

## 2. Checklist items (floating navigation button)

| Item | Status | What changed / why |
|---|---|---|
| Primary actions always reachable (ux 1.1) | Fixed | Fixed bottom-right on every page and every phase. `body` gets bottom padding so the button never covers the footer or the last button on a page. |
| Familiar patterns, thumb reach on mobile (ux 1.4) | Already OK | Bottom right is the standard spot for a floating action button and is within thumb reach. |
| Clear purpose / self-explanatory (ux 1.3, 1.2 "help users discover") | Fixed | The vague "Halaman" label became an icon plus "Pindah halaman", with a second line "Kamu di: …" showing the current page. On first visit a speech-bubble hint ("Untuk juri: pakai tombol ini untuk lompat ke halaman mana saja, tanpa menunggu admin.") points at it until the judge taps "Mengerti" or opens the menu. It is remembered in `localStorage`, so it shows once. |
| Visibility / stands apart from other buttons | Fixed | It used to share the pale accent colour with every other button. Now it uses inverted colours (page text colour as background), a 3px accent border, a hard shadow matching the site's style and a 60px height. On first visit it pulses three times as a state cue (not decoration). |
| Hick's Law: obvious order of options (ux 1.3) | Fixed | Menu items are numbered 1–6 in the real session order. Admin is separated by a divider and marked "A" and "tab baru ↗". |
| Colour is never the only signal (a11y) | Fixed | The current page now also gets a text tag, "Kamu di sini", and `aria-current="page"`, not just the accent fill. |
| Contrast ≥ 4.5:1, light and dark (a11y) | Already OK | Light theme: button #f3f0ff on #1b1647. Dark theme: #1f222a on #d3d8e0. Both are well above 7:1. Menu text uses the site's existing `--fg` / `--surface` / `--on-accent` pairs. |
| Keyboard: Tab, Enter, Esc, arrows; focus visible; focus return (a11y) | Fixed | Opening the menu focuses the current page item. ↑/↓ move between items. Esc closes and returns focus to the button. A visible 3px focus ring is on the button and the items. |
| Real elements, ARIA states (a11y) | Already OK / Fixed | `<nav aria-label>`, `<button aria-expanded aria-controls>`, `<a>` for the admin link. The decorative SVG icon is `aria-hidden`. The error message uses `role="alert"`. |
| Touch target ≥ 44px (a11y) | Fixed | Button is 60px tall (56px on phones). Menu items are 44px minimum. |
| No horizontal scroll at 320–375px (a11y) | Already OK | Checked at 375px: scroll width equals viewport width. The menu is capped to the viewport and scrolls if the screen is short. |
| Respect prefers-reduced-motion (a11y) | Fixed | The pulse and the hover/press nudge are turned off under reduced motion. |
| Error text not colour-only | Fixed | When Pre-task/Post-task is opened without a name, the judge is sent to the name screen with the text "Isi nama dulu untuk membuka …" and the name field is focused. |
| Design bans (no glassmorphism, gradients, emoji, fade-on-hover) | Already OK | Flat colours, hard shadow and border matching the existing brand style. No fades. |

## 3. Flow walked

Judge (no name) → hint shown → open menu → jump to Waiting room, Simulator and Info (all work without a name) → Pre-task/Post-task redirect to the name screen with a message → enter name → Pre-task and Post-task open with 10 questions each → keyboard-only open, arrow, Esc. Tested in the in-app browser at desktop width and at 375px mobile, in light and dark theme.

| Finding | Severity | Screen | Status |
|---|---|---|---|
| Button label "Halaman" did not say what it does | Major | All | Fixed |
| Button blended with other accent buttons | Major | All | Fixed |
| Current page shown by colour only | Minor | Menu | Fixed |
| Focus not moved into or back out of the menu | Minor | Menu | Fixed |
| Button could cover the footer / last button | Minor | All | Fixed |

## 6. Proposed product changes (your decision)

- None needed for this component.

## 11. Verdict for this scope

**Go** for the demo navigation button. This is not a full launch audit; run the other t-minus phases if the demo will be public beyond the judging session.

---

# Pass 2 — UX polish across the whole demo (light touch)

**Scope:** `ux.md`, `polish-and-flows.md` and `accessibility-and-design.md`, applied to every participant screen (name, pre-task, waiting room, sorting game, recycling info, post-task/results) and the admin panel. The brief was to keep the original look, so there is no redesign: colours, fonts, layout and copy style are unchanged. Security, legal, reliability and SEO were not in scope.

**Checkpoint:** the demo files were backed up to the session scratchpad before editing (the `demo` branch had no commit yet). Pass 1 fixes (the floating button) were re-checked and are **Already OK**.

## Flows walked (in-app browser, 375px mobile and desktop, light and dark)

Judge: name → pre-task (incomplete, then skip) → waiting room → sorting game → recycling info → post-task (incomplete, then submit) → results/leaderboard. Admin: open without a key → change phase → "send to info" → back to waiting room. Keyboard: floating menu and quiz focus.

## Findings

| # | Finding | Severity | Screen | Status | Files |
|---|---|---|---|---|---|
| 1 | Three `<script>` tags pointed to `daur3d2.js`, `daur3d3.js` and `daur3d4.js`, which do not exist (all four practices are already inside `daur3d.js`). That caused 6 console errors (404 + MIME refusal) on every page load. | Major | All | Fixed: stale tags removed | index.html |
| 2 | Unresolved git merge-conflict markers (`<<<<<<< HEAD`, `=======`, `>>>>>>>`) at the end of the stylesheet. The browser dropped the rule right after the marker. | Major | All | Fixed: markers removed, HEAD content kept (no visual change) | style.css |
| 3 | Sending an incomplete quiz only said "Jawab semua pertanyaan dulu." at the bottom of the page, with no hint which question was missing. | Major | Pre-task, Post-task | Fixed: names the missing numbers ("Pertanyaan nomor 3 dan 7 belum dijawab."), outlines each missing card in red with the text "· belum dijawab" (not colour only), scrolls to the first one and focuses it. The outline clears when an answer is picked. | app.js, app.css |
| 4 | When the waiting room was reached by skipping, it still said "Pre-task selesai" and "Jawaban pre-task kamu sudah tersimpan" (wrong). | Minor | Waiting room | Fixed: shows "Waiting room" and "Pre-task dilewati (mode demo)." when no pre-task was sent | index.html, app.js |
| 5 | Every screen had the same browser tab title. | Polish | All | Fixed: the title now follows the screen, e.g. "Pre-task · Bank Sampah Simulator" | app.js |
| 6 | Screens popped in instantly when switching. | Polish | All | Fixed: 200ms fade-and-rise on screen change only (not on scroll). Turned off by the existing `prefers-reduced-motion` rule. | app.js, app.css |
| 7 | On touch screens the button hover lift "stuck" after a tap. | Polish | All | Fixed: hover lift turned off on `hover: none` devices; the pressed state is kept | app.css |
| 8 | The header "Panel admin" link used the big 50px button style, so the phone header wrapped into three tall rows. | Polish | All (header) | Fixed: same pill style as the theme toggle, with ↗ and screen-reader text "(tab baru)". The admin page's "Ke simulator" link matches it. | index.html, admin.html, app.css |
| 9 | Admin phase buttons gave no success feedback, only errors, and had no timeout. | Major | Admin | Fixed: "Fase diubah ke Simulator. Semua user aktif sudah dipindah." plus an 8-second timeout with a "Server tidak menjawab…" message | admin.html |
| 10 | The "send to info" button only wrote to the console (`console.log`) and showed nothing on screen. | Major | Admin | Fixed: shows a success or error message on screen; console.log removed | admin.html |
| 11 | Inconsistent term "post-test" (everywhere else says "post-task"). | Minor | Admin | Fixed | admin.html |
| 12 | Admin page had no `h1`. | Minor (a11y) | Admin | Fixed: visually hidden `h1` "Panel admin" | admin.html |
| 13 | Leftover developer comment `// <-- baris baru ini` and a debug `console.log` on the server. | Polish | Server | Fixed | server.js |
| 14 | On small phones the floating button can sit over the right-hand bin button under the 3D game. | Minor | Sorting game | Not changed: the page scrolls, so the bin can be scrolled into view above it. Making the button smaller would undo the visibility request from Pass 1. | — |

## Checklist items checked and already OK

- One `h1` per participant screen; heading order OK.
- All buttons/links have accessible names; no images without `alt`; every input has a `<label>`.
- No touch targets under 24px (buttons are 50px; options and bins are larger).
- Input text ≥ 16px on mobile (16.8–17.6px), so iOS does not zoom.
- Text contrast: no failures found by an automated scan of every screen. One flagged item (the dark "Saldo" summary box) was a false positive: light text on #2a2475.
- Visible focus ring (`:focus-visible`, 3px accent) and the `prefers-reduced-motion` rule already existed.
- Double-submit protection: submit buttons disable while saving ("Menyimpan…").
- Connection status ("Terhubung" / "Menyambung ulang…") already shown live.
- No horizontal scroll at 375px.

## Proposed changes (your decision, not applied)

- **Admin: two buttons do the same thing.** "PINDAHKAN SEMUA USER KE SIMULASI" and "Kembalikan ke Simulator" both set the phase to Simulator. You could merge them into one.
- **Admin: red used for non-destructive actions.** The two big phase buttons are styled as "danger" (red with hazard stripes) even though they only move users. Red is usually kept for destructive actions like Clear memory. Changing it would alter the panel's look, so it was left as is.
- **The same bugs exist in the original `live-sync`.** Findings 1 and 2 (the missing script tags and the merge-conflict markers) are in the original project too. They were left untouched there, as requested.

## Verdict for this scope

**Go** for the judges' demo. No Blocker or open Major UX findings remain.
