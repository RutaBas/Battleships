# Battleships — chosen design brief (BINDING — do not drift)

Confirmed by Ruta after moodboard review: **Direction A1 · Radar Room,
"Low-power phosphor" muted variant** + **Sea State** ladder + the start-screen,
win-sequence, mistake-feedback, and sound choices demoed in
`../design-moodboard.html` (whose CSS/JS is the reference implementation for
the background layers, win animation, and WebAudio tones — lift from it).

```
CONCEPT: Battleships feels like reading a sonar screen in a dark combat
         information center — phosphor glow turned down low, precise,
         quietly tense.

COLORS (A1 muted palette — NOT the original bright A):
  background        #081118
  cell              #0C1D29, border #143244
  water cell        #0A1722, water dot #2A5A70
  ship (primary)    #3A9D6D, glow box-shadow rgba(58,157,109,.3)
  interactive       #4D9AA6  cyan (selection, buttons, clue text)
  hint / alert      #C99A5F  amber
  satisfied clue    #2C4A3E  (dimmed + line-through)
  HUD text          #7FAE95, bright text/title #CFE8DB

FONTS (Google Fonts):
  Rajdhani 600/700        — headings, buttons, big UI moments
  Share Tech Mono         — clues, timer, stats, fleet tracker

SPACING SCALE: 4/8/16/24/32 px; tap targets ≥44px; cell gap 4px; radius 8px.

DEPTH: flat-dark + subdued glow (about half the original A intensity).
  Cells are dark panels with 1px border; ship cells emit soft glow; selected
  cell gets a cyan outline glow. No neumorphism, no light shadows.

BACKGROUND (custom, pure CSS — Ruta explicitly wants this):
  Start screen layers (exact values from the approved mockup):
    - sonar rings: repeating-radial-gradient circles behind the title,
      rgba(58,157,109,.16), ~80px spacing   [brightened at Ruta's request]
    - grid: repeating-linear-gradient both axes, rgba(77,154,166,.13), 40px
    - radar sweep: conic-gradient wedge rgba(58,157,109,.10), rotating 9s
      linear infinite, centered behind the title
    - scanlines: rgba(255,255,255,.012) 1px/3px
    - 2 contact blips that brighten as the sweep passes, then fade
  In-game: same layers at ROUGHLY HALF intensity, sweep static or extremely
  dim so it never competes with the board.

MOTION: snappy, military-precise. Default transition 0.12s ease-out.
  Sonar-ping ripple (expanding circle, fading) where a ship cell is marked.

SOUNDS (WebAudio, no files — reference implementations in design-moodboard.html):
  mark ship         "sonar echo": falling chirp 1250→520 Hz, 0.12s, sine
                    (Ruta's pick — do NOT use a generic high tick)
  ship found        two-note pulse: 520 Hz then 660 Hz, ~0.3s, soft
  win               ascending pings 392/494/587/740 Hz (one per ship event,
                    ~0.28s apart, 0.42s decay) + final 880 Hz with stats panel
  mistake           low 220 Hz sawtooth, 0.18s
  mark water        silent

FEEDBACK MAP:
  mark water        dot fades in (0.12s), no sound, no haptic
  mark ship         sonar-echo chirp + ping ripple, light haptic (~15ms)
  clue satisfied    clue dims to #2C4A3E with line-through
  ship found        that ship's tracker glyph pulses green once + found-pulse
  mistake (full-but-wrong board): board shakes once (0.5s), clues flash amber,
                    "CHECK YOUR CLUES" toast ~1.3s, buzz pattern [40,40,40].
                    NOTHING is revealed. There is no lose state.
  WIN (biggest)     radar wedge (conic rgba(58,157,109,.38), 32°) sweeps once
                    around the board over ~1.9s; each ship lights with green
                    afterglow (opacity .22 → 1 + glow) as the sweep passes,
                    one ascending ping + ~15ms haptic per ship; then the
                    "FLEET FOUND" stats panel slides up (time/best/streak +
                    Share + New Game).

DIFFICULTY LADDER — "Sea State" (start-screen buttons, ascending):
  Harbor Calm    6×6   tier 1     Choppy Waters  8×8   tier 2
  Rough Seas     10×10 tier 3     Perfect Storm  10×10 tier 4

LAYOUT NOTES (start screen approved as mocked):
  Title "BATTLESHIPS" — Rajdhani 700, wide letterspacing, #CFE8DB with soft
    green text-shadow; tag "— FIND THE FLEET —" beneath in cyan.
  4 sea-state buttons ascending on translucent panels rgba(12,29,41,.82),
    each showing grid size + best time; Perfect Storm border dimmer (#2C4A3E).
  Continue button (cyan outline) only when a save exists, shows tier + time.
  Settings gear top-right (sound / haptics toggles).
  In-game HUD: timer left, fleet tracker right (▮ glyphs, dim when found).
  Board dominant; clues on RIGHT of rows and BOTTOM of columns.
```
