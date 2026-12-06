# Design

Design work for the JobHook retro desktop UI.

- **Live canvas:** https://claude.ai/artifact/1hkMVoKm3oUEjSziZNxB4N (anyone with the link can view).
- **`retro-canvas/`:** a copy of the canvas source, taken from the live canvas on 2026-12-06. `canvas.json` lists the pages and boards; each `.dc.html` file is one screen. The live canvas is the source of truth; this copy may fall behind.
- **`reference/`:** screenshots used as references while designing.
  - `os/`: classic desktop-OS screens that the look is based on (dialogs, Control Panel, a mail client's folder tree, Device Manager). For reference only: the app uses original art and no real OS logos or branding.
  - `app/`: screenshots of our own app taken during review, e.g. the Agent List, profile and orders tabs, the hire dialog and its setup progress. `sidebar-orders-overflow-bug.png` shows a layout bug.

Canvas pages: Desktop, Onboarding, VT323 font test, App v2 (proposal), Less info: XP-style hire, Profile options, Agent List: agents + orders, Hire: setting up progress.

How designs are made, what each canvas page became, and the design decisions: [`../docs/ui-design-handoff.md`](../docs/ui-design-handoff.md).
