# Handoff: JobHook retro UI work (2026-12-05)

Read this first in a new session. Working notes from 2026-12-05: branch and PR details below may be out of date. Design files live in `design/` (see `design/README.md`).

## Project
- **JobHook**: ETHGlobal "Agentic Markets" hackathon. Submissions close **Sun 2026-12-06 12:00 pm EST**.
- Marketplace where DeFi agents are hired under scoped MetaMask permissions (ERC-7715/7710), fills are checked inside a Uniswap v4 hook, fees escrowed, disputes via ERC-8004 validation, soulbound receipts, ENSv2 names. Ethereum **Sepolia only**.
- Full design doc: `jobhook-sepolia.md` (repo root, untracked, from teammate). Bazaar scene mock: `mock-design.html` (untracked). ENS integration: `docs/ens.md`.
- Repo: `https://github.com/AyushBherwani1998/agentic-markets` (teammate Ayush). pnpm monorepo: `apps/web` (Next.js 16, Privy, MetaMask Smart Accounts Kit, wagmi/viem), `packages/contracts` (Foundry; ENSv2 subname registrar deployed), `agents/` (placeholder).
- Windows machine. Node 26 + pnpm 10.33.4 installed. `apps/web/AGENTS.md`: Next 16 has breaking changes, read `node_modules/next/dist/docs/` before writing Next code.

## Current state
- Branch **`feat/retro-onboarding`**, **pushed to origin**, 5 commits on top of `origin/main` (Claude co-author lines removed; **never add Claude/Anthropic lines to commits**):
  - `06e6285` theme (`globals.css`, `layout.tsx`, `components/retro/*`)
  - `4a4a62d` click sounds (`public/sounds/*` Kenney CC0 + `CREDITS.md`, `components/sound/ClickSounds.tsx`, `providers.tsx`)
  - `00d753c` onboarding (`components/onboarding/{Onboarding,LogOnScreen,ScreenNameScreen,WelcomeScreen,MissingEnv}.tsx`, `components/desktop/HomeDesktop.tsx`, `lib/last-user.ts`, `page.tsx`)
  - `f2e8534` review fixes: returning-user send failure shows retry in code box; ref guard against double code submit; welcome screen uses the name the claim returned; pending claim kept in sessionStorage so a reload mid-claim waits for the name (2 min) instead of re-showing the picker
  - `45320f5` README reverted to main (branch no longer touches README)
- **PR not opened yet.** Open it at https://github.com/AyushBherwani1998/agentic-markets/pull/new/feat/retro-onboarding (no `gh` CLI on this machine; could install with winget + `gh auth login` by the user).
- Review leftovers (minor, not fixed): ScreenNameScreen re-implements label rules instead of `validateUsername`; old "Advanced details" (account, forward/reverse, registry link) dropped from welcome, worth re-adding for ENS judges; `pointercancel` plays the release click on touch scroll; full email in localStorage (open decision).
- typecheck and lint pass (after fixes); build passed before fixes. **Not tested end to end**: `apps/web/.env.local` lacks `NEXT_PUBLIC_PRIVY_APP_ID` and `PIMLICO_API_KEY` (ENS vars are set). Privy dashboard must enable Email login and allow `http://localhost:3000`. Restart dev server after env changes (`pnpm dev` from repo root, port 3000).
- Privy login is now **email only**, headless (`useLoginWithEmail`, verified against installed 3.52.2).

## Design decisions (agreed with user)
- **Retro early-2000s OS look**, original art (no real OS logos/branding). Blue log-on palette (#0b2f8f bars, field darkened to #4a6fd0 for contrast, #8fb0ee rule, #c7d6f5 divider, #2c55c4 selected tile), beige windows #ece9d8, titlebar #2358d8. Fonts: Pixelify Sans (UI) + VT323 (logs/mono).
- **IM / buddy-list metaphor**: Agent List = running/hired agents (groups: Working for you, Challenge window, Available, Blocked). Clicking an agent opens an Agent window: chat-style log with on-chain system lines + tx links, job progress tracker, actions (New task, View profile, Dispute fill, Kill switch). Profile = "Properties" dialog. Hire = setup wizard with plain-English CAN / CAN'T permission summary. Kill switch + dispute = dialogs.
- **Onboarding**: email only, **one user per browser**. First visit: only "New user" tile → email → 6-digit code → "Pick your screen name" (`____.jobhook.eth`, live check, permanent) → big italic "welcome" setup progress (account, claim name, set primary name, verify ENS) → button **"Start hiring agents"**. Returning: valid session → straight to desktop; expired → only that user's tile → code.
- **Click sounds**: Kenney UI SFX Set (CC0, opengameart 51-ui-sound-effects), `mouseclick1` on press, `mouserelease1` on release, mute toggle.
- **Music**: Stardew Valley soundtrack is NOT free to use (copyright ConcernedApe). Use CC0/CC-BY alternatives if wanted (OpenGameArt, Kenney, FreePD, Incompetech).
- Names: buyers `<label>.jobhook.eth`; sellers bring their own names (e.g. `trader-agent.eth`); per-buyer executors `<buyer>.trader-agent.eth`.
- Reputation display: show $ volume, unique buyers, disputes lost, bond (not just stars) because of the self-hire review loophole.

## Design canvas (claude.ai artifact)
- https://claude.ai/artifact/1hkMVoKm3oUEjSziZNxB4N (shared "anyone with the link").
- Page **Desktop**: Main (desktop + Agent List), AgentWindow, Profile, HireWizard, Dialogs. Still use old names `*.ob-test-jbh.eth`, need updating to `ayush.jobhook.eth` / `trader-agent.eth`.
- Page **Onboarding**: OnbLogOn (tweak "Visit": new/returning), OnbScreenName, OnbWelcome.
- Local copy of the canvas source files: `design/retro-canvas/` (`canvas.json` + one `.dc.html` per screen, copied from the live canvas on 2026-12-06). Any session can also read the live version with the Artifact tool (`action: "read"`, the URL above, `path: "project/<file>"`). To edit and republish: read the file first, then publish to the same URL with `root` = the folder holding `project/`. Sounds JSON asset on canvas: `/_blob/681d5c4b6207eff88d4ca9b63e688c27`.

## Open questions for the user
1. Returning tile keeps the full email in localStorage (masked in UI) so it can resend the code. OK, or ask user to retype?
2. Welcome progress: first 3 steps advance on a timer while the single user op is pending, confirmed when claim succeeds. OK for demo?
3. "Start hiring agents": land on desktop, desktop + "Find an agent" window, or Hire wizard?
4. Open the PR (branch is pushed) and fix the minor review leftovers?

## Next steps
1. Get Privy app ID (Email login on, `http://localhost:3000` allowed) + Pimlico key into `apps/web/.env.local`, restart dev server, test the onboarding end to end (incl. reload mid-claim and returning-user tile).
1b. Open the PR for `feat/retro-onboarding`.
2. Update Desktop mockups to new names.
3. Implement the desktop: Agent List, Agent window (log + actions), Profile, Hire wizard, kill switch / dispute dialogs, wired to contracts/indexer once they exist.
