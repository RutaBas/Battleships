/*
 * Battleships — UI layer (DOM + state only; all game logic lives in
 * src/logic.js and is used through the BattleshipsLogic global).
 * Design per design/BRIEF.md (binding). Sounds/win-sequence lifted from the
 * approved reference implementation in design-moodboard.html.
 */
(function () {
  "use strict";

  var L = window.BattleshipsLogic;
  var UNK = L.UNKNOWN, WATER = L.WATER, SHIP = L.SHIP;

  var GAP = 4;       // cell gap px (brief spacing scale)
  var CLUE_W = 22;   // row-clue gutter width px

  function $(id) { return document.getElementById(id); }

  // ------------------------------------------------------------- storage --
  // All keys prefixed "bs-".

  function lsGet(k, fb) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; }
    catch (e) { return fb; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  var settings = Object.assign({ sound: true, haptics: true }, lsGet("bs-settings", {}));
  var stats = lsGet("bs-stats", {});
  var nextIdx = lsGet("bs-next", {});

  function tierStats(t) {
    if (!stats[t]) stats[t] = { played: 0, won: 0, streak: 0, best: 0, sum: 0 };
    return stats[t];
  }

  // --------------------------------------------------------------- audio --
  // WebAudio only; exact tones from BRIEF/moodboard. Context created lazily
  // on first user gesture (every sound call originates from a gesture).

  var actx = null;
  function actxGet() {
    if (!actx) {
      try { actx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { return null; }
    }
    if (actx && actx.state === "suspended") actx.resume();
    return actx;
  }
  function tone(freq, t0, dur, vol, type) {
    if (!settings.sound) return;
    var c = actxGet(); if (!c) return;
    var o = c.createOscillator(), g = c.createGain();
    o.type = type || "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, c.currentTime + t0);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + t0 + dur);
    o.connect(g); g.connect(c.destination);
    o.start(c.currentTime + t0); o.stop(c.currentTime + t0 + dur + 0.05);
  }
  function chirp(f0, f1, t0, dur, vol, type) {
    if (!settings.sound) return;
    var c = actxGet(); if (!c) return;
    var o = c.createOscillator(), g = c.createGain();
    o.type = type || "sine";
    o.frequency.setValueAtTime(f0, c.currentTime + t0);
    o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + t0 + dur);
    g.gain.setValueAtTime(vol, c.currentTime + t0);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + t0 + dur);
    o.connect(g); g.connect(c.destination);
    o.start(c.currentTime + t0); o.stop(c.currentTime + t0 + dur + 0.05);
  }
  function sndMarkShip() { chirp(1250, 520, 0, 0.12, 0.13); }        // sonar echo
  function sndFound()    { tone(520, 0, 0.25, 0.15); tone(660, 0.12, 0.3, 0.15); }
  function sndWinPing(f) { tone(f, 0, 0.42, 0.16); }
  function sndWinFinal() { tone(880, 0, 0.5, 0.14); }
  function sndMistake()  { tone(220, 0, 0.18, 0.12, "sawtooth"); }
  function buzz(p) {
    if (settings.haptics && navigator.vibrate) {
      try { navigator.vibrate(p); } catch (e) {}
    }
  }

  // ---------------------------------------------------------------- state --

  var G = {
    screen: "home",
    puzzle: null,
    grid: null,
    givenMap: {},
    undo: [],
    elapsed: 0,       // accumulated ms while paused
    runSince: null,   // timestamp when running, else null
    finalMs: 0,
    won: false,
    wasFull: false,
    foundCount: 0,
    glyphFound: [],
    cellEls: [],
    rowClueEls: [],
    colClueEls: [],
    fleetGlyphs: [],  // [{len, el}] sorted desc
    cellPx: 44
  };

  // ---------------------------------------------------------------- timer --

  function curElapsed() {
    return G.elapsed + (G.runSince ? Date.now() - G.runSince : 0);
  }
  function startTimer() {
    if (!G.runSince && !G.won && G.puzzle) G.runSince = Date.now();
  }
  function pauseTimer() {
    if (G.runSince) { G.elapsed += Date.now() - G.runSince; G.runSince = null; }
  }
  function fmt(ms) {
    var s = Math.floor(ms / 1000);
    var sec = s % 60;
    return Math.floor(s / 60) + ":" + (sec < 10 ? "0" : "") + sec;
  }
  function updateTimer() {
    if (G.screen !== "game" || !G.puzzle) return;
    $("timer").textContent = "T " + fmt(G.won ? G.finalMs : curElapsed());
  }
  setInterval(updateTimer, 300);

  // -------------------------------------------------------------- screens --

  function show(name) {
    G.screen = name;
    document.body.classList.toggle("in-game", name === "game");
    $("screen-home").classList.toggle("active", name === "home");
    $("screen-game").classList.toggle("active", name === "game");
  }

  function renderHome() {
    for (var t = 1; t <= 4; t++) {
      var cfg = L.configForTier(t);
      var ts = stats[t];
      var best = ts && ts.best ? "best " + fmt(ts.best) : "—";
      $("tinfo-" + t).textContent = cfg.size + "×" + cfg.size + " · " + best;
    }
    var save = lsGet("bs-save", null);
    var cont = $("continue");
    if (save && save.puzzleTier) {
      var name = L.configForTier(save.puzzleTier).name.toUpperCase();
      cont.hidden = false;
      cont.innerHTML = "▶ CONTINUE — " + name + " " + fmt(save.elapsed || 0);
    } else {
      cont.hidden = true;
    }
  }

  // -------------------------------------------------------------- puzzles --

  function beginNewGame(tier) {
    // Abandoning an unfinished save breaks that tier's streak.
    var save = lsGet("bs-save", null);
    if (save && save.puzzleTier) {
      tierStats(save.puzzleTier).streak = 0;
    }
    var idx = nextIdx[tier] || 0;
    nextIdx[tier] = idx + 1;
    lsSet("bs-next", nextIdx);
    var ts = tierStats(tier);
    ts.played++;
    lsSet("bs-stats", stats);
    loadPuzzle(tier, idx, null);
  }

  function continueGame() {
    var save = lsGet("bs-save", null);
    if (!save || !save.puzzleTier) return;
    loadPuzzle(save.puzzleTier, save.puzzleIndex, save);
  }

  function loadPuzzle(tier, index, save) {
    // generatePuzzle can take ~0.5s worst-case (tier 4): paint the SCANNING
    // overlay first, generate on the next tick, never block first paint.
    $("scanning").classList.add("show");
    setTimeout(function () {
      var p;
      try { p = L.generatePuzzle(tier, index); }
      catch (e) {
        $("scanning").classList.remove("show");
        toast("SCAN FAILED", 1500);
        return;
      }
      G.puzzle = p;
      G.won = false;
      G.finalMs = 0;
      G.undo = [];
      G.elapsed = 0;
      G.runSince = null;
      G.foundCount = 0;
      G.glyphFound = [];
      G.givenMap = {};
      var r, c;
      G.grid = [];
      for (r = 0; r < p.size; r++) {
        var row = [];
        for (c = 0; c < p.size; c++) row.push(UNK);
        G.grid.push(row);
      }
      p.givens.forEach(function (g) {
        G.grid[g.r][g.c] = g.kind === "water" ? WATER : SHIP;
        G.givenMap[g.r * p.size + g.c] = g;
      });
      if (save) {
        if (save.grid && save.grid.length === p.size) G.grid = save.grid;
        G.undo = save.undo || [];
        G.elapsed = save.elapsed || 0;
      }
      buildBoard();
      renderBoard();
      renderClues();
      renderFleet(false);
      $("statspanel").classList.remove("show");
      $("wedge").classList.remove("go");
      $("stage").classList.remove("amberflash", "shakeit");
      hintText("");
      G.wasFull = isFull();
      $("scanning").classList.remove("show");
      show("game");
      updateTimer();
      startTimer();
      saveGame();
    }, 60);
  }

  // ---------------------------------------------------------- board build --

  function sizeBoard() {
    if (!G.puzzle) return;
    var n = G.puzzle.size;
    var avail = Math.min(window.innerWidth, 480) - 16 - 12; // page pad + stage pad
    var cell = Math.floor((avail - CLUE_W - 6 - (n - 1) * GAP) / n);
    var vAvail = window.innerHeight - 290;
    cell = Math.min(cell, Math.floor(vAvail / n), 50);
    cell = Math.max(cell, 22);
    G.cellPx = cell;
    $("stage").style.setProperty("--cell", cell + "px");
  }

  function buildBoard() {
    var n = G.puzzle.size;
    sizeBoard();
    var grid = $("grid");
    var rowc = $("rowclues");
    var colc = $("colclues");
    grid.innerHTML = ""; rowc.innerHTML = ""; colc.innerHTML = "";
    grid.style.gridTemplateColumns = "repeat(" + n + ", var(--cell))";
    rowc.style.gridTemplateRows = "repeat(" + n + ", var(--cell))";
    colc.style.gridTemplateColumns = "repeat(" + n + ", var(--cell))";
    G.cellEls = []; G.rowClueEls = []; G.colClueEls = [];
    var r, c;
    for (r = 0; r < n; r++) {
      var rowEls = [];
      for (c = 0; c < n; c++) {
        var el = document.createElement("div");
        el.className = "cell";
        rowEls.push(el);
        grid.appendChild(el);
      }
      G.cellEls.push(rowEls);
    }
    for (r = 0; r < n; r++) {
      var s = document.createElement("span");
      s.textContent = G.puzzle.rowClues[r];
      G.rowClueEls.push(s);
      rowc.appendChild(s);
    }
    for (c = 0; c < n; c++) {
      var s2 = document.createElement("span");
      s2.textContent = G.puzzle.colClues[c];
      G.colClueEls.push(s2);
      colc.appendChild(s2);
    }
    // fleet tracker: one glyph group per ship, largest first
    var fleet = G.puzzle.fleet.slice().sort(function (a, b) { return b - a; });
    var tracker = $("fleet");
    tracker.innerHTML = "";
    G.fleetGlyphs = [];
    fleet.forEach(function (len) {
      var g = document.createElement("span");
      g.className = "fglyph";
      var txt = "";
      for (var i = 0; i < len; i++) txt += "▮";
      g.textContent = txt;
      tracker.appendChild(g);
      G.fleetGlyphs.push({ len: len, el: g });
    });
    G.glyphFound = G.fleetGlyphs.map(function () { return false; });
  }

  // -------------------------------------------------------------- render --

  function shapeClass(r, c) {
    var g = G.givenMap[r * G.puzzle.size + c];
    var kind, dir;
    if (g && g.kind !== "water") { kind = g.kind; dir = g.dir; }
    else {
      var sh = L.deriveShape(G.grid, r, c);
      kind = sh.kind; dir = sh.dir;
    }
    if (kind === "sub") return "sub";
    if (kind === "end") {
      if (dir === "right") return "cap-left";
      if (dir === "left") return "cap-right";
      if (dir === "down") return "cap-top";
      return "cap-bottom";
    }
    return "";
  }

  function renderBoard() {
    var n = G.puzzle.size;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        var v = G.grid[r][c];
        var cls = "cell";
        if (G.givenMap[r * n + c]) cls += " given";
        if (v === WATER) cls += " water";
        else if (v === SHIP) {
          cls += " ship";
          var sc = shapeClass(r, c);
          if (sc) cls += " " + sc;
        }
        G.cellEls[r][c].className = cls;
      }
    }
  }

  // Local clue feedback: done = exact count, no unknowns. over (amber) =
  // count exceeded OR diagonal no-touch broken in that line. No solver used.
  function renderClues() {
    var n = G.puzzle.size;
    var rowBad = {}, colBad = {};
    var r, c;
    for (r = 0; r < n; r++) {
      for (c = 0; c < n; c++) {
        if (G.grid[r][c] !== SHIP) continue;
        for (var d = 0; d < 4; d++) {
          var dr = d < 2 ? 1 : -1, dc = (d % 2) ? 1 : -1;
          var rr = r + dr, cc = c + dc;
          if (rr >= 0 && rr < n && cc >= 0 && cc < n && G.grid[rr][cc] === SHIP) {
            rowBad[r] = rowBad[rr] = true;
            colBad[c] = colBad[cc] = true;
          }
        }
      }
    }
    for (r = 0; r < n; r++) {
      var ships = 0, unk = 0;
      for (c = 0; c < n; c++) {
        if (G.grid[r][c] === SHIP) ships++;
        else if (G.grid[r][c] === UNK) unk++;
      }
      setClueClass(G.rowClueEls[r], ships, unk, G.puzzle.rowClues[r], rowBad[r]);
    }
    for (c = 0; c < n; c++) {
      var ships2 = 0, unk2 = 0;
      for (r = 0; r < n; r++) {
        if (G.grid[r][c] === SHIP) ships2++;
        else if (G.grid[r][c] === UNK) unk2++;
      }
      setClueClass(G.colClueEls[c], ships2, unk2, G.puzzle.colClues[c], colBad[c]);
    }
  }
  function setClueClass(el, ships, unk, clue, bad) {
    var cls = "";
    if (ships > clue || bad) cls = "over";
    else if (unk === 0 && ships === clue) cls = "done";
    el.className = cls;
  }

  function renderFleet(effects) {
    var comps = L.findShips(G.grid);
    var counts = {};
    comps.forEach(function (cp) {
      if (cp.completed && cp.straight) counts[cp.len] = (counts[cp.len] || 0) + 1;
    });
    var left = {};
    Object.keys(counts).forEach(function (k) { left[k] = counts[k]; });
    var total = 0;
    var newly = [];
    G.fleetGlyphs.forEach(function (fg, i) {
      var found = (left[fg.len] || 0) > 0;
      if (found) { left[fg.len]--; total++; }
      if (found && !G.glyphFound[i]) newly.push(fg.el);
      G.glyphFound[i] = found;
      fg.el.classList.toggle("found", found);
    });
    if (effects && total > G.foundCount && newly.length) {
      sndFound();
      newly.forEach(function (el) {
        el.classList.remove("pulse");
        void el.offsetWidth;
        el.classList.add("pulse");
        setTimeout(function () { el.classList.remove("pulse"); }, 700);
      });
    }
    G.foundCount = total;
  }

  // --------------------------------------------------------------- input --

  var ptr = { down: false, id: null, start: null, dragging: false, batch: null, painted: null };

  function cellAt(e) {
    var grid = $("grid");
    var rect = grid.getBoundingClientRect();
    var x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
    var n = G.puzzle.size;
    var pitch = G.cellPx + GAP;
    var c = Math.min(n - 1, Math.max(0, Math.floor(x / pitch)));
    var r = Math.min(n - 1, Math.max(0, Math.floor(y / pitch)));
    return { r: r, c: c };
  }

  function bindInput() {
    var grid = $("grid");
    grid.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    grid.addEventListener("pointerdown", function (e) {
      if (G.won || !G.puzzle) return;
      var cell = cellAt(e);
      if (!cell) return;
      ptr.down = true; ptr.id = e.pointerId; ptr.start = cell;
      ptr.dragging = false; ptr.batch = []; ptr.painted = {};
      try { grid.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    grid.addEventListener("pointermove", function (e) {
      if (!ptr.down || e.pointerId !== ptr.id) return;
      var cell = cellAt(e);
      if (!cell) return;
      if (!ptr.dragging && (cell.r !== ptr.start.r || cell.c !== ptr.start.c)) {
        ptr.dragging = true;
        paintWater(ptr.start);
      }
      if (ptr.dragging) paintWater(cell);
    });
    function up(e) {
      if (!ptr.down || e.pointerId !== ptr.id) return;
      ptr.down = false;
      if (ptr.dragging) {
        if (ptr.batch.length) {
          G.undo.push({ cells: ptr.batch });
          afterMove();
        }
      } else {
        tapCycle(ptr.start.r, ptr.start.c);
      }
    }
    grid.addEventListener("pointerup", up);
    grid.addEventListener("pointercancel", function (e) {
      if (!ptr.down || e.pointerId !== ptr.id) return;
      ptr.down = false;
      if (ptr.dragging && ptr.batch.length) {
        G.undo.push({ cells: ptr.batch });
        afterMove();
      }
    });
  }

  // drag-paint water over unknown cells (SPEC feature)
  function paintWater(cell) {
    var n = G.puzzle.size;
    var key = cell.r * n + cell.c;
    if (ptr.painted[key]) return;
    ptr.painted[key] = 1;
    if (G.givenMap[key]) return;
    if (G.grid[cell.r][cell.c] !== UNK) return;
    G.grid[cell.r][cell.c] = WATER;
    ptr.batch.push({ r: cell.r, c: cell.c, from: UNK, to: WATER });
    renderBoard();
    renderClues();
  }

  function tapCycle(r, c) {
    var n = G.puzzle.size;
    if (G.givenMap[r * n + c]) return; // locked
    var from = G.grid[r][c];
    var to = from === UNK ? WATER : (from === WATER ? SHIP : UNK);
    G.grid[r][c] = to;
    G.undo.push({ cells: [{ r: r, c: c, from: from, to: to }] });
    if (to === SHIP) {
      sndMarkShip();
      buzz(15);
      spawnRipple(r, c);
    }
    afterMove();
  }

  function spawnRipple(r, c) {
    var el = G.cellEls[r][c];
    var sp = document.createElement("span");
    sp.className = "ripple";
    el.appendChild(sp);
    setTimeout(function () { if (sp.parentNode) sp.parentNode.removeChild(sp); }, 500);
  }

  function afterMove() {
    renderBoard();
    renderClues();
    renderFleet(true);
    saveGame();
    var full = isFull();
    if (full) {
      if (gridMatches()) { doWin(); return; }
      if (!G.wasFull) doMistake();
    }
    G.wasFull = full;
  }

  function undoMove() {
    if (G.won || !G.undo.length) return;
    var m = G.undo.pop();
    for (var i = m.cells.length - 1; i >= 0; i--) {
      var ch = m.cells[i];
      G.grid[ch.r][ch.c] = ch.from;
    }
    renderBoard();
    renderClues();
    renderFleet(false);
    G.wasFull = isFull();
    saveGame();
  }

  function resetBoard() {
    if (G.won || !G.puzzle) return;
    var n = G.puzzle.size;
    var batch = [];
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (G.givenMap[r * n + c]) continue;
        if (G.grid[r][c] !== UNK) {
          batch.push({ r: r, c: c, from: G.grid[r][c], to: UNK });
          G.grid[r][c] = UNK;
        }
      }
    }
    if (!batch.length) return;
    G.undo.push({ cells: batch });
    renderBoard();
    renderClues();
    renderFleet(false);
    G.wasFull = false;
    saveGame();
  }

  function isFull() {
    var n = G.puzzle.size;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (G.grid[r][c] === UNK) return false;
      }
    }
    return true;
  }

  function gridMatches() {
    var n = G.puzzle.size, sol = G.puzzle.solution;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (G.grid[r][c] !== sol[r][c]) return false;
      }
    }
    return true;
  }

  // ----------------------------------------------------------------- hint --
  // Solver-powered: if any player mark is wrong, flag ONE wrong cell amber.
  // Otherwise run solve() from the player's (correct) marks and reveal the
  // first deduction step.

  function hint() {
    if (G.won || !G.puzzle) return;
    var n = G.puzzle.size, sol = G.puzzle.solution;
    var wrong = null;
    for (var r = 0; r < n && !wrong; r++) {
      for (var c = 0; c < n; c++) {
        if (G.grid[r][c] !== UNK && G.grid[r][c] !== sol[r][c]) {
          wrong = { r: r, c: c };
          break;
        }
      }
    }
    if (wrong) {
      flashCell(wrong.r, wrong.c, "hint-wrong", 2200);
      hintText("MISPLOTTED CONTACT — RE-CHECK THE FLAGGED CELL");
      return;
    }
    var res = L.solve(G.puzzle, { initialGrid: G.grid });
    if (!res.steps.length) {
      hintText(res.unknownLeft ? "NO FURTHER CONTACTS DETECTED" : "ALL CONTACTS PLOTTED");
      return;
    }
    var step = res.steps[0];
    step.cells.forEach(function (ch) { flashCell(ch.r, ch.c, "hint-cell", 2600); });
    hintText((step.technique + ": " + step.reason).toUpperCase());
  }

  function flashCell(r, c, cls, ms) {
    var el = G.cellEls[r][c];
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(function () { el.classList.remove(cls); }, ms);
  }

  var hintTimer = null;
  function hintText(s) {
    var el = $("hintline");
    el.textContent = s;
    el.classList.toggle("show", !!s);
    if (hintTimer) clearTimeout(hintTimer);
    if (s) hintTimer = setTimeout(function () { el.classList.remove("show"); }, 2800);
  }

  // ------------------------------------------------------------------ win --

  // inverse of ease-in-out (quad approximation of CSS ease-in-out) so ship
  // light-ups track the wedge's actual angular position
  function easeInv(y) {
    return y < 0.5 ? Math.sqrt(y / 2) : 1 - Math.sqrt((1 - y) / 2);
  }

  function doWin() {
    // Capture final elapsed BEFORE any game-over flag (playbook pitfall).
    var finalMs = curElapsed();
    pauseTimer();
    G.finalMs = finalMs;
    G.won = true;
    updateTimer();

    var t = G.puzzle.tier;
    var ts = tierStats(t);
    ts.won++;
    ts.streak++;
    ts.sum += finalMs;
    if (!ts.best || finalMs < ts.best) ts.best = finalMs;
    lsSet("bs-stats", stats);
    lsDel("bs-save");

    // --- sweep + staggered afterglow + ascending pings ---
    var n = G.puzzle.size;
    var comps = L.findShips(G.puzzle.solution);
    var half = (n * (G.cellPx + GAP) - GAP) / 2;
    var events = comps.map(function (cp) {
      var sx = 0, sy = 0;
      cp.cells.forEach(function (cl) {
        sx += (cl.c + 0.5) * (G.cellPx + GAP);
        sy += (cl.r + 0.5) * (G.cellPx + GAP);
      });
      var dx = sx / cp.cells.length - half;
      var dy = sy / cp.cells.length - half;
      var ang = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360; // 0 = up, cw
      return { cells: cp.cells, ang: ang };
    });
    events.sort(function (a, b) { return a.ang - b.ang; });
    var N = events.length;
    var freqs = [392, 494, 587, 740];
    var prevT = 0;
    events.forEach(function (ev, i) {
      var tAt = Math.max(120 + easeInv(ev.ang / 360) * 1900, prevT + 140);
      prevT = tAt;
      ev.t = tAt;
      ev.f = freqs[Math.min(3, Math.floor(i * 4 / N))];
    });

    // dim all ship cells, then light them as the sweep passes
    events.forEach(function (ev) {
      ev.cells.forEach(function (cl) {
        G.cellEls[cl.r][cl.c].classList.remove("lit");
        G.cellEls[cl.r][cl.c].classList.add("pre");
      });
    });
    var wedge = $("wedge");
    wedge.classList.remove("go");
    void wedge.offsetWidth;
    wedge.classList.add("go");
    events.forEach(function (ev) {
      setTimeout(function () {
        ev.cells.forEach(function (cl) {
          G.cellEls[cl.r][cl.c].classList.remove("pre");
          G.cellEls[cl.r][cl.c].classList.add("lit");
        });
        sndWinPing(ev.f);
        buzz(15);
      }, ev.t);
    });
    var endAt = Math.max(prevT + 400, 2000);
    setTimeout(function () {
      sndWinFinal();
      $("st-time").textContent = "TIME " + fmt(finalMs);
      $("st-best").textContent = "BEST " + fmt(ts.best);
      $("st-streak").textContent = "STREAK " + ts.streak;
      $("statspanel").classList.add("show");
    }, endAt);
  }

  // -------------------------------------------------------------- mistake --

  function doMistake() {
    var stage = $("stage");
    stage.classList.remove("shakeit");
    void stage.offsetWidth;
    stage.classList.add("shakeit");
    stage.classList.add("amberflash");
    toast("CHECK YOUR CLUES", 1300);
    sndMistake();
    buzz([40, 40, 40]);
    setTimeout(function () {
      stage.classList.remove("amberflash", "shakeit");
    }, 1300);
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, ms || 1300);
  }

  // ---------------------------------------------------------------- share --

  function share() {
    if (!G.puzzle) return;
    var sol = G.puzzle.solution;
    var lines = sol.map(function (row) {
      return row.map(function (v) { return v === SHIP ? "🟩" : "⬛"; }).join("");
    });
    var text = "Battleships — " + G.puzzle.name + " — " + fmt(G.finalMs) +
      "\n" + lines.join("\n");
    function done() { toast("COPIED", 1200); }
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        done();
      } catch (e) { toast("COPY FAILED", 1200); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  }

  // ----------------------------------------------------------- persistence --

  function saveGame() {
    if (!G.puzzle || G.won) return;
    lsSet("bs-save", {
      puzzleTier: G.puzzle.tier,
      puzzleIndex: G.puzzle.index,
      grid: G.grid,
      undo: G.undo,
      elapsed: curElapsed(),
      savedAt: Date.now()
    });
  }

  function goMenu() {
    pauseTimer();
    saveGame();
    renderHome();
    show("home");
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (G.screen === "game" && !G.won) { pauseTimer(); saveGame(); }
    } else {
      if (G.screen === "game" && !G.won) startTimer();
    }
  });
  window.addEventListener("pagehide", function () {
    if (G.screen === "game" && !G.won) { pauseTimer(); saveGame(); }
  });

  // ------------------------------------------------------------- settings --

  function renderSettings() {
    var s = $("tog-sound"), h = $("tog-haptics");
    s.textContent = "SOUND: " + (settings.sound ? "ON" : "OFF");
    s.classList.toggle("off", !settings.sound);
    h.textContent = "HAPTICS: " + (settings.haptics ? "ON" : "OFF");
    h.classList.toggle("off", !settings.haptics);
  }

  // ----------------------------------------------------------------- init --

  function init() {
    renderHome();
    renderSettings();
    show("home");
    bindInput();

    document.querySelectorAll(".tierbtn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        beginNewGame(parseInt(btn.getAttribute("data-tier"), 10));
      });
    });
    $("continue").addEventListener("click", continueGame);

    $("gear").addEventListener("click", function () { $("settings").hidden = false; });
    $("settings-close").addEventListener("click", function () { $("settings").hidden = true; });
    $("settings").addEventListener("click", function (e) {
      if (e.target === $("settings")) $("settings").hidden = true;
    });
    $("tog-sound").addEventListener("click", function () {
      settings.sound = !settings.sound;
      lsSet("bs-settings", settings);
      renderSettings();
      if (settings.sound) sndMarkShip();
    });
    $("tog-haptics").addEventListener("click", function () {
      settings.haptics = !settings.haptics;
      lsSet("bs-settings", settings);
      renderSettings();
      if (settings.haptics) buzz(15);
    });

    $("btn-undo").addEventListener("click", undoMove);
    $("btn-hint").addEventListener("click", hint);
    $("btn-reset").addEventListener("click", resetBoard);
    $("btn-menu").addEventListener("click", goMenu);

    $("btn-share").addEventListener("click", share);
    $("btn-newgame").addEventListener("click", function () {
      if (G.puzzle) beginNewGame(G.puzzle.tier);
    });
    $("btn-winmenu").addEventListener("click", goMenu);

    window.addEventListener("resize", function () {
      if (G.puzzle && G.screen === "game") sizeBoard();
    });

    if ("serviceWorker" in navigator) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("sw.js").catch(function () {});
      });
    }
  }

  init();
})();
