# UI design handoff

How the JobHook web UI is designed, where the designs live, and the decisions behind them. Current as of 2026-12-06.

For the product and contracts, read [`design-v2.md`](design-v2.md). For ENS, read [`ens.md`](ens.md).

## How we design a screen

1. **Mock options first.** Each new piece of UI gets its own page on the live canvas, with 2–3 options (A, B, C) drawn against real screenshots of the app. Reference screenshots go in `design/reference/`.
2. **Pick one.** Harsh picks an option, often with changes ("B, but keep the button").
3. **Build it.** Each picked design is built on its own feature branch and merged into main.
4. **The code wins.** The canvas is the record of the options we considered. It isn't always updated after a build. Where the code and the canvas differ, the code is right. Example: the "Hire: setting up progress" page still shows Next staying on screen after setup, but the code moves on to Permission by itself.

## Where things live

| What | Where |
|---|---|
| Live canvas (all mocks) | https://claude.ai/artifact/1hkMVoKm3oUEjSziZNxB4N. Anyone with the link can view it. |
| Copy of the canvas source | [`design/retro-canvas/`](../design/retro-canvas/), copied from the live canvas on 2026-12-06. `canvas.json` lists pages and boards. Each `.dc.html` file is one screen. They need the canvas to render, so view them on the live canvas. |
| Reference screenshots | [`design/reference/os/`](../design/reference/os/) has the classic desktop screens the look is based on. [`design/reference/app/`](../design/reference/app/) has screenshots of our app taken during review. |
| Theme (colours, font) | `apps/web/src/app/globals.css` (`@theme` tokens) and `apps/web/src/app/layout.tsx` (font) |

**Who can edit the canvas:** it belongs to Harsh's claude.ai account. Others can view it through the link but can't publish to it. To propose a change, either send it to Harsh, or edit the copy in `design/retro-canvas/` and commit it for Harsh to publish. A Claude session on Harsh's account can read and republish the canvas: list its files, read a file, then publish the changed file to the same artifact.

## Canvas pages

| Page | What it is | Status |
|---|---|---|
| Desktop | First mocks: desktop, Agent List, agent window, profile, hire wizard, dialogs | Superseded by App v2. Still shows old names (`*.ob-test-jbh.eth`). |
| Onboarding | Log-on, pick your screen name, welcome | Built |
| VT323 font test | The screens above in VT323 | Dropped. The app uses Geist Pixel only. |
| App v2 (proposal) | Desktop, agent window, profile, hire, kill switch | The basis of today's desktop |
| Less info: XP-style hire | Hire wizard in fewer words; add-funds | Built as the hire dialog |
| Profile options | Profile layouts, side task panes, "safe to hire?" hub | Built: agent window task pane, and the Profile tab answers "safe to hire?" first |
| Agent List: agents + orders | 3 ways to show an agent's several orders | **A** (expandable tree) built |
| Hire: setting up progress | Progress while the executor is being set up | **B** (box plus progress inside the Next button) built, with the change noted above |

## Screen to code

All paths are under `apps/web/src/components/`.

| Screen | Files |
|---|---|
| Log-on and onboarding | `onboarding/*` |
| Desktop, taskbar, window stacking | `desktop/HomeDesktop.tsx`, `desktop/windows.tsx` |
| Agent List (with the order tree) | `desktop/HiredAgents.tsx` |
| Agent window: Chat, Orders, Profile, Activity tabs | `desktop/AgentWindow.tsx`, `desktop/SidePane.tsx` |
| Hires running in the background (balloon) | `desktop/HireJobs.tsx` |
| Bazaar search | `bazaar/Bazaar.tsx` |
| Hire dialog: Order, setting up, Permission, Hire | `bazaar/HireDialog.tsx`, plus `bazaar/MandateHire.tsx` for manage-over-time hires |
| Retro building blocks: window, button, tile, pixel icons, avatars | `retro/*` |
| Click sounds | `sound/ClickSounds.tsx` (Kenney UI SFX, CC0, credits in `public/sounds/CREDITS.md`) |

## Design decisions

- **Look:** an early-2000s desktop OS with original art and no real OS logos or branding. Blue log-on screens, beige windows (`#ece9d8`) and blue title bars (`#2358d8`). Every colour is a token in `globals.css`. Use the token, not a hex value.
- **Font:** Geist Pixel for everything (UI, logs and numbers). The comment at the top of `globals.css` still mentions VT323; that's out of date.
- **Metaphor:** an instant-messenger buddy list. The Agent List shows hired agents. Clicking one opens its agent window with Chat, Orders, Profile and Activity tabs, plus a side task pane of actions (new order, cancel, kill switch). An agent with more than one live order can be expanded into a tree of its orders.
- **Hiring:** search the Bazaar in plain English, then a step-by-step dialog: what you pay and get, executor setup with a progress bar, a plain-English summary of what the agent can and can't do, then hire. Hires keep running in the background with a balloon on the desktop.
- **Onboarding:** email only, one user per browser. New user: email, 6-digit code, pick a permanent `____.jobhook.eth` name, welcome progress. Returning user with a valid session: straight to the desktop.
- **Names:** buyers are `<label>.jobhook.eth`. Sellers bring their own names (e.g. `fairfill.eth`). Each buyer gets an executor under the seller's name (e.g. `obi.fairfill.eth`). Seller pictures are the blockie of the seller's address.
- **Trust before stars:** the Profile tab shows fee, bond, settled jobs, disputes lost and whether the name is verified, not ratings. A seller can hire itself to fake reviews.
- **Copy:** short, plain sentences that say what happens to the user's money ("Nothing signed or paid yet", "Nothing was signed and no money moved").
- **Music:** none. The Stardew Valley soundtrack isn't free to use. If we add music, it should be CC0 or CC-BY.
