# TODOS

## Audio

### Add battle sound effects and independent controls

**What:** Add beat, action, judgement, and match-result sound effects with an independent sound-effect toggle.

**Why:** Improve input feedback and battle impact while allowing players to control sound effects separately from background music.

**Context:** Extend the BGM provider and the versioned `audio` settings object established by the background-music work. Design simultaneous playback, low-latency triggering, duplicate suppression, and separate BGM/SFX controls before implementation.

**Effort:** M
**Priority:** P2
**Depends on:** BGM manager and versioned settings storage

### Replace the speaker SVG with game-specific artwork

**What:** Replace the inline speaker SVG with dedicated enabled and muted images matching the game's visual style.

**Why:** Preserve the clear audio control while bringing the utility button into the game's retro art direction.

**Context:** The first BGM release uses a 44x44px inline SVG button in the top-right safe area. Preserve its behavior, accessible name, focus state, and responsive placement when replacing only the visual asset.

**Effort:** S
**Priority:** P3
**Depends on:** BGM toggle implementation

## Design System

### Document shared UI and accessibility rules

**What:** Create a project-wide `DESIGN.md` that records the established color, spacing, safe-area, layering, icon, motion, and accessibility rules.

**Why:** Keep future settings, sound-effect controls, and additional screens visually consistent as the interface grows.

**Context:** Start this after the MVP visual direction stabilizes. Seed it with the BGM toggle decisions: a 44x44px minimum target, safe-area offsets, visible keyboard focus, reduced-motion behavior, and explicit overlay z-index rules.

**Effort:** S
**Priority:** P3
**Depends on:** Stable MVP visual direction

## Completed
