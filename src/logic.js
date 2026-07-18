/*
 * Battleships — logic core (solver + uniqueness checker + gated generator).
 *
 * Pure logic, zero DOM. Runs in the browser as a plain <script> (exposes
 * root.BattleshipsLogic) and under Node (module.exports). Everything lives
 * inside one IIFE so nothing leaks into the shared global scope and nothing
 * is ever re-declared.
 *
 * Cell states: UNKNOWN | WATER | SHIP.
 * Givens: {r, c, kind} where kind is "water" | "sub" | "mid" | "end";
 *   kind "end" also carries dir ("up"|"down"|"left"|"right") = the direction
 *   in which the rest of the ship continues.
 *
 * Solver technique ladder (all deductions SOUND — provable, never guessed):
 *   T1  line counting (count satisfied -> rest water; unknowns == remaining
 *       need -> all ship), diagonal auto-water around every ship cell, and
 *       given-shape implications (sub -> ring of water; end cap -> inward
 *       cell is ship + other orthogonals water; mid -> if one axis is blocked
 *       by water/edge, or a ship neighbor fixes the axis, force both axis
 *       neighbors ship and the perpendicular ones water).
 *   T2  single-line placement enumeration: every legal fill of one row/col
 *       consistent with its clue, known cells, in-line run lengths (<= max
 *       fleet ship), KNOWN cross-line no-touch facts, perpendicular clue
 *       bounds and in-line mid-given constraints. Cells identical across ALL
 *       legal fills are forced. (Only sound cross-line facts are used — full
 *       cross-line adjacency is NOT assumed inside a single-line enumeration.)
 *   T3  fleet accounting: subtract completed ships from the fleet, enumerate
 *       every legal placement of each remaining size; a cell present in ALL
 *       placements of a still-needed size is ship; if a size with m copies
 *       left has exactly m pairwise-compatible placements, place them all;
 *       an unknown cell covered by NO placement of ANY remaining size is
 *       water.
 *
 * solve() runs cheapest-tier-first to fixpoint and reports the hardest tier
 * it needed; the generator accepts a board only when that grade EXACTLY
 * matches the tier target and an independent exhaustive backtracking counter
 * proves the solution unique.
 */
(function (root) {
  "use strict";

  var UNKNOWN = 0;
  var WATER = 1;
  var SHIP = 2;

  var DIRS4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  var DIAG4 = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  var DIRS8 = DIRS4.concat(DIAG4);
  var DIR_VEC = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };

  // ---------------------------------------------------------------- PRNG --

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // FNV-1a over the whole string, then a Murmur-style avalanche finalizer so
  // near-identical strings ("...-attempt-1" vs "...-attempt-2") produce
  // wildly different seeds. Never additive seed+attempt combination.
  function hashStringToSeed(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x45d9f3b);
    h ^= h >>> 16;
    h = Math.imul(h, 0x45d9f3b);
    h ^= h >>> 16;
    return h >>> 0;
  }

  function randInt(rng, n) {
    return Math.floor(rng() * n);
  }

  function shuffle(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = randInt(rng, i + 1);
      var t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  // --------------------------------------------------------------- tiers --

  // Givens counts are design constants tuned empirically (sweep of ~200
  // candidates per config, 2026-07-18). Tuning notes:
  //  - Fleets are exactly the SPEC fleets; no fleet re-tuning was needed —
  //    the no-guess bar was never lowered.
  //  - First guesses (t2 3+2, t3 4+2, t4 2+0) accepted ~0% at the exact-grade
  //    bar: tier 4 at 2 givens was empirically ungenerateable (0/200 even
  //    fully solvable), and sparse tiers 2/3 almost always stalled or needed
  //    T3. Raised to the configs below (acceptance ~1-2% each; a candidate
  //    costs <1ms to test, so average generation stays well under 100ms).
  //  - "Minimal givens" for tier 4 means 6 givens vs tier 3's 10 — the
  //    smallest count at which t3-steps >= 3 boards actually occur.
  var TIERS = {
    1: { name: "Harbor Calm", size: 6, fleet: [3, 2, 2, 1, 1, 1], shipGivens: 3, waterGivens: 3 },
    2: { name: "Choppy Waters", size: 8, fleet: [4, 3, 2, 2, 1, 1, 1], shipGivens: 5, waterGivens: 4 },
    3: { name: "Rough Seas", size: 10, fleet: [4, 3, 3, 2, 2, 2, 1, 1, 1, 1], shipGivens: 6, waterGivens: 4 },
    4: { name: "Perfect Storm", size: 10, fleet: [4, 3, 3, 2, 2, 2, 1, 1, 1, 1], shipGivens: 4, waterGivens: 2 }
  };

  function configForTier(tier) {
    var cfg = TIERS[tier];
    if (!cfg) throw new Error("Unknown tier: " + tier);
    return {
      tier: tier,
      name: cfg.name,
      size: cfg.size,
      fleet: cfg.fleet.slice(),
      shipGivens: cfg.shipGivens,
      waterGivens: cfg.waterGivens
    };
  }

  // ------------------------------------------------------- board helpers --

  function makeGrid(n, fill) {
    var g = [];
    for (var r = 0; r < n; r++) {
      var row = [];
      for (var c = 0; c < n; c++) row.push(fill);
      g.push(row);
    }
    return g;
  }

  function copyGrid(g) {
    var out = [];
    for (var r = 0; r < g.length; r++) out.push(g[r].slice());
    return out;
  }

  function inBounds(n, r, c) {
    return r >= 0 && r < n && c >= 0 && c < n;
  }

  function cluesFromSolution(sol) {
    var n = sol.length;
    var rows = [];
    var cols = [];
    var r, c;
    for (r = 0; r < n; r++) rows.push(0);
    for (c = 0; c < n; c++) cols.push(0);
    for (r = 0; r < n; r++) {
      for (c = 0; c < n; c++) {
        if (sol[r][c] === SHIP) {
          rows[r]++;
          cols[c]++;
        }
      }
    }
    return { rowClues: rows, colClues: cols };
  }

  // Shape of a ship cell in a full solution grid.
  function deriveShape(sol, r, c) {
    var n = sol.length;
    function s(rr, cc) {
      return inBounds(n, rr, cc) && sol[rr][cc] === SHIP;
    }
    var up = s(r - 1, c), down = s(r + 1, c), left = s(r, c - 1), right = s(r, c + 1);
    if (!up && !down && !left && !right) return { kind: "sub" };
    if (left && right) return { kind: "mid" };
    if (up && down) return { kind: "mid" };
    if (right) return { kind: "end", dir: "right" };
    if (left) return { kind: "end", dir: "left" };
    if (down) return { kind: "end", dir: "down" };
    return { kind: "end", dir: "up" };
  }

  // Connected ship components of a (possibly partial) grid.
  // Returns [{cells:[{r,c}], len, horizontal, completed, straight}]
  function findShips(grid) {
    var n = grid.length;
    var seen = makeGrid(n, 0);
    var comps = [];
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (grid[r][c] !== SHIP || seen[r][c]) continue;
        var stack = [[r, c]];
        var cells = [];
        seen[r][c] = 1;
        while (stack.length) {
          var cur = stack.pop();
          cells.push({ r: cur[0], c: cur[1] });
          for (var d = 0; d < 4; d++) {
            var rr = cur[0] + DIRS4[d][0];
            var cc = cur[1] + DIRS4[d][1];
            if (inBounds(n, rr, cc) && grid[rr][cc] === SHIP && !seen[rr][cc]) {
              seen[rr][cc] = 1;
              stack.push([rr, cc]);
            }
          }
        }
        var sameRow = cells.every(function (x) { return x.r === cells[0].r; });
        var sameCol = cells.every(function (x) { return x.c === cells[0].c; });
        var straight = cells.length === 1 || sameRow || sameCol;
        var completed = true;
        for (var i = 0; i < cells.length; i++) {
          for (var d2 = 0; d2 < 4; d2++) {
            var nr = cells[i].r + DIRS4[d2][0];
            var nc = cells[i].c + DIRS4[d2][1];
            if (!inBounds(n, nr, nc)) continue;
            if (grid[nr][nc] === SHIP) continue; // same component
            if (grid[nr][nc] !== WATER) completed = false;
          }
        }
        comps.push({
          cells: cells,
          len: cells.length,
          horizontal: sameRow && cells.length > 1,
          straight: straight,
          completed: completed
        });
      }
    }
    return comps;
  }

  // ---------------------------------------------------------- the solver --

  var STOP = { __stop: true };

  function fail(st, reason) {
    if (!st.contradiction) st.contradiction = { reason: reason };
    throw STOP;
  }

  function setCell(st, r, c, v, changes) {
    if (!inBounds(st.n, r, c)) fail(st, "deduction out of bounds at (" + r + "," + c + ")");
    var cur = st.grid[r][c];
    if (cur === v) return false;
    if (cur !== UNKNOWN) {
      fail(st, "conflict at (" + r + "," + c + "): have " + cur + ", deduced " + v);
    }
    if (st.truth && st.truth[r][c] !== v) {
      st.truthViolations.push({ r: r, c: c, deduced: v, truth: st.truth[r][c] });
      throw STOP; // unsound deduction — hard stop, harness surfaces it
    }
    st.grid[r][c] = v;
    if (changes) changes.push({ r: r, c: c, to: v });
    return true;
  }

  function applyStep(st, tier, technique, reason, deds) {
    var changes = [];
    for (var i = 0; i < deds.length; i++) {
      setCell(st, deds[i].r, deds[i].c, deds[i].v, changes);
    }
    if (changes.length === 0) return false;
    st.steps.push({ tier: tier, technique: technique, reason: reason, cells: changes });
    st.tierCounts[tier]++;
    if (tier > st.maxTierUsed) st.maxTierUsed = tier;
    return true;
  }

  // ---- T1 -----------------------------------------------------------------

  function shapeDeductions(st, g) {
    var n = st.n, r = g.r, c = g.c, deds = [], d, rr, cc;
    if (g.kind === "water") return deds;
    if (g.kind === "sub") {
      for (d = 0; d < 8; d++) {
        rr = r + DIRS8[d][0]; cc = c + DIRS8[d][1];
        if (inBounds(n, rr, cc)) deds.push({ r: rr, c: cc, v: WATER });
      }
      return deds;
    }
    if (g.kind === "end") {
      var vec = DIR_VEC[g.dir];
      if (!vec) fail(st, "bad end-cap direction " + g.dir);
      rr = r + vec[0]; cc = c + vec[1];
      if (!inBounds(n, rr, cc)) fail(st, "end cap points off the board at (" + r + "," + c + ")");
      deds.push({ r: rr, c: cc, v: SHIP });
      for (d = 0; d < 4; d++) {
        var or = r + DIRS4[d][0], oc = c + DIRS4[d][1];
        if ((DIRS4[d][0] !== vec[0] || DIRS4[d][1] !== vec[1]) && inBounds(n, or, oc)) {
          deds.push({ r: or, c: oc, v: WATER });
        }
      }
      for (d = 0; d < 4; d++) {
        rr = r + DIAG4[d][0]; cc = c + DIAG4[d][1];
        if (inBounds(n, rr, cc)) deds.push({ r: rr, c: cc, v: WATER });
      }
      return deds;
    }
    // mid
    for (d = 0; d < 4; d++) {
      rr = r + DIAG4[d][0]; cc = c + DIAG4[d][1];
      if (inBounds(n, rr, cc)) deds.push({ r: rr, c: cc, v: WATER });
    }
    function blocked(rr2, cc2) {
      return !inBounds(n, rr2, cc2) || st.grid[rr2][cc2] === WATER;
    }
    function isShipAt(rr2, cc2) {
      return inBounds(n, rr2, cc2) && st.grid[rr2][cc2] === SHIP;
    }
    var horizPossible = !blocked(r, c - 1) && !blocked(r, c + 1);
    var vertPossible = !blocked(r - 1, c) && !blocked(r + 1, c);
    var horizKnown = isShipAt(r, c - 1) || isShipAt(r, c + 1);
    var vertKnown = isShipAt(r - 1, c) || isShipAt(r + 1, c);
    var horiz = null;
    if (horizKnown && vertKnown) fail(st, "mid segment at (" + r + "," + c + ") has ships on both axes");
    else if (horizKnown) horiz = true;
    else if (vertKnown) horiz = false;
    else if (!horizPossible && !vertPossible) fail(st, "mid segment at (" + r + "," + c + ") has no open axis");
    else if (!horizPossible) horiz = false;
    else if (!vertPossible) horiz = true;
    if (horiz === true) {
      deds.push({ r: r, c: c - 1, v: SHIP });
      deds.push({ r: r, c: c + 1, v: SHIP });
      if (inBounds(n, r - 1, c)) deds.push({ r: r - 1, c: c, v: WATER });
      if (inBounds(n, r + 1, c)) deds.push({ r: r + 1, c: c, v: WATER });
    } else if (horiz === false) {
      deds.push({ r: r - 1, c: c, v: SHIP });
      deds.push({ r: r + 1, c: c, v: SHIP });
      if (inBounds(n, r, c - 1)) deds.push({ r: r, c: c - 1, v: WATER });
      if (inBounds(n, r, c + 1)) deds.push({ r: r, c: c + 1, v: WATER });
    }
    return deds;
  }

  function t1step(st) {
    var n = st.n, r, c, i, d, deds;
    // 1) given-shape implications
    for (i = 0; i < st.givens.length; i++) {
      var g = st.givens[i];
      deds = shapeDeductions(st, g);
      if (deds.length &&
          applyStep(st, 1, "shape", g.kind + " given at (" + g.r + "," + g.c + ")", deds)) {
        return true;
      }
    }
    // 2) diagonal water around every ship cell
    for (r = 0; r < n; r++) {
      for (c = 0; c < n; c++) {
        if (st.grid[r][c] !== SHIP) continue;
        deds = [];
        for (d = 0; d < 4; d++) {
          var rr = r + DIAG4[d][0], cc = c + DIAG4[d][1];
          if (inBounds(n, rr, cc) && st.grid[rr][cc] === UNKNOWN) {
            deds.push({ r: rr, c: cc, v: WATER });
          }
        }
        if (deds.length &&
            applyStep(st, 1, "diagonal-water", "diagonals of ship at (" + r + "," + c + ")", deds)) {
          return true;
        }
      }
    }
    // 3) line counting, rows then columns
    for (var isRow = 1; isRow >= 0; isRow--) {
      for (var idx = 0; idx < n; idx++) {
        var clue = isRow ? st.rowClues[idx] : st.colClues[idx];
        var ships = 0, unknowns = [];
        for (i = 0; i < n; i++) {
          var rr2 = isRow ? idx : i;
          var cc2 = isRow ? i : idx;
          var s = st.grid[rr2][cc2];
          if (s === SHIP) ships++;
          else if (s === UNKNOWN) unknowns.push({ r: rr2, c: cc2 });
        }
        if (ships > clue || ships + unknowns.length < clue) {
          fail(st, (isRow ? "row " : "col ") + idx + " cannot meet its clue");
        }
        if (unknowns.length === 0) continue;
        var v = null;
        if (ships === clue) v = WATER;
        else if (ships + unknowns.length === clue) v = SHIP;
        if (v !== null) {
          deds = unknowns.map(function (u) { return { r: u.r, c: u.c, v: v }; });
          if (applyStep(st, 1, "line-count",
              (isRow ? "row " : "col ") + idx + (v === WATER ? " satisfied" : " must be filled"), deds)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // ---- T2 -----------------------------------------------------------------

  function lineStats(st) {
    var n = st.n;
    var rowKnown = [], rowUnk = [], colKnown = [], colUnk = [], r, c;
    for (r = 0; r < n; r++) { rowKnown.push(0); rowUnk.push(0); }
    for (c = 0; c < n; c++) { colKnown.push(0); colUnk.push(0); }
    for (r = 0; r < n; r++) {
      for (c = 0; c < n; c++) {
        var s = st.grid[r][c];
        if (s === SHIP) { rowKnown[r]++; colKnown[c]++; }
        else if (s === UNKNOWN) { rowUnk[r]++; colUnk[c]++; }
      }
    }
    return { rowKnown: rowKnown, rowUnk: rowUnk, colKnown: colKnown, colUnk: colUnk };
  }

  function popcount(x) {
    x = x - ((x >> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
    return (((x + (x >> 4)) & 0x0f0f0f0f) * 0x01010101) >> 24;
  }

  // Enumerate every legal fill of one line; return cells forced across ALL
  // legal fills. Only sound facts are used to prune candidates.
  function enumerateLine(st, isRow, idx, stats) {
    var n = st.n;
    var coordsR = [], coordsC = [], states = [], i;
    for (i = 0; i < n; i++) {
      var r = isRow ? idx : i;
      var c = isRow ? i : idx;
      coordsR.push(r); coordsC.push(c);
      states.push(st.grid[r][c]);
    }
    var clue = isRow ? st.rowClues[idx] : st.colClues[idx];
    var unknownIdx = [];
    var knownShips = 0;
    for (i = 0; i < n; i++) {
      if (states[i] === UNKNOWN) unknownIdx.push(i);
      else if (states[i] === SHIP) knownShips++;
    }
    if (unknownIdx.length === 0) return { forced: [] };
    var need = clue - knownShips;
    if (need < 0 || need > unknownIdx.length) {
      fail(st, (isRow ? "row " : "col ") + idx + " over/under-constrained");
    }
    var u = unknownIdx.length;
    var maxLen = st.maxLen;
    // given mids on this line
    var midPositions = [];
    for (i = 0; i < st.givens.length; i++) {
      var g = st.givens[i];
      if (g.kind !== "mid") continue;
      if (isRow ? g.r === idx : g.c === idx) midPositions.push(isRow ? g.c : g.r);
    }
    var perpClue = [], perpKnown = [], perpUnk = [];
    for (i = 0; i < n; i++) {
      perpClue.push(isRow ? st.colClues[i] : st.rowClues[i]);
      perpKnown.push(isRow ? stats.colKnown[i] : stats.rowKnown[i]);
      perpUnk.push(isRow ? stats.colUnk[i] : stats.rowUnk[i]);
    }
    function knownShipAt(rr, cc) {
      return inBounds(n, rr, cc) && st.grid[rr][cc] === SHIP;
    }
    var fill = states.slice();
    var alwaysShip = (1 << u) - 1;
    var alwaysWater = (1 << u) - 1;
    var legal = 0;
    var total = 1 << u;
    for (var mask = 0; mask < total; mask++) {
      if (popcount(mask) !== need) continue;
      var j, ok = true;
      for (j = 0; j < u; j++) fill[unknownIdx[j]] = (mask & (1 << j)) ? SHIP : WATER;
      // in-line run lengths <= max ship in fleet
      var run = 0;
      for (i = 0; i <= n && ok; i++) {
        if (i < n && fill[i] === SHIP) {
          run++;
          if (run > maxLen) ok = false;
        } else run = 0;
      }
      // known-cell cross-line facts (sound: they hold in every solution)
      for (i = 0; i < n && ok; i++) {
        if (fill[i] !== SHIP) continue;
        var cr = coordsR[i], cc2 = coordsC[i];
        // diagonal no-touch against KNOWN ship cells
        for (var d = 0; d < 4 && ok; d++) {
          if (knownShipAt(cr + DIAG4[d][0], cc2 + DIAG4[d][1])) ok = false;
        }
      }
      for (j = 0; j < u && ok; j++) {
        var pos = unknownIdx[j];
        var pr = coordsR[pos], pc = coordsC[pos];
        if (mask & (1 << j)) {
          // perpendicular clue bound
          if (perpKnown[pos] + 1 > perpClue[pos]) ok = false;
          // perpendicular run of KNOWN ships through this new ship <= maxLen
          if (ok) {
            var a = 0, b = 0;
            if (isRow) {
              while (knownShipAt(pr - 1 - a, pc)) a++;
              while (knownShipAt(pr + 1 + b, pc)) b++;
            } else {
              while (knownShipAt(pr, pc - 1 - a)) a++;
              while (knownShipAt(pr, pc + 1 + b)) b++;
            }
            if (1 + a + b > maxLen) ok = false;
          }
        } else {
          // making this water must leave the perpendicular line satisfiable
          if (perpClue[pos] - perpKnown[pos] > perpUnk[pos] - 1) ok = false;
        }
      }
      // given mid segments on this line: in-line neighbors both ship or both water
      for (i = 0; i < midPositions.length && ok; i++) {
        var mp = midPositions[i];
        var lv = mp - 1 >= 0 ? fill[mp - 1] : WATER;
        var rv = mp + 1 < n ? fill[mp + 1] : WATER;
        if ((lv === SHIP) !== (rv === SHIP)) ok = false;
      }
      if (!ok) continue;
      legal++;
      alwaysShip &= mask;
      alwaysWater &= ~mask;
      if (alwaysShip === 0 && alwaysWater === 0) return { forced: [] };
    }
    if (legal === 0) fail(st, "no legal fill for " + (isRow ? "row " : "col ") + idx);
    var forced = [];
    for (var j2 = 0; j2 < u; j2++) {
      var p2 = unknownIdx[j2];
      if (alwaysShip & (1 << j2)) forced.push({ r: coordsR[p2], c: coordsC[p2], v: SHIP });
      else if (alwaysWater & (1 << j2)) forced.push({ r: coordsR[p2], c: coordsC[p2], v: WATER });
    }
    return { forced: forced };
  }

  function t2step(st) {
    var stats = lineStats(st);
    for (var isRow = 1; isRow >= 0; isRow--) {
      for (var idx = 0; idx < st.n; idx++) {
        var res = enumerateLine(st, isRow === 1, idx, stats);
        if (res.forced.length &&
            applyStep(st, 2, "line-enumeration",
              "all legal fills of " + (isRow ? "row " : "col ") + idx + " agree", res.forced)) {
          return true;
        }
      }
    }
    return false;
  }

  // ---- T3 -----------------------------------------------------------------

  function remainingFleet(st, comps) {
    var remaining = st.fleet.slice().sort(function (a, b) { return b - a; });
    for (var i = 0; i < comps.length; i++) {
      if (!comps[i].straight) fail(st, "bent ship component");
      if (!comps[i].completed) continue;
      var k = remaining.indexOf(comps[i].len);
      if (k === -1) fail(st, "completed ship of length " + comps[i].len + " not in remaining fleet");
      remaining.splice(k, 1);
    }
    return remaining;
  }

  function givenAtKey(st) {
    if (st._givenMap) return st._givenMap;
    var m = {};
    for (var i = 0; i < st.givens.length; i++) {
      var g = st.givens[i];
      m[g.r * st.n + g.c] = g;
    }
    st._givenMap = m;
    return m;
  }

  // All placements of a length-L ship that are legal given CURRENT knowledge.
  // Sound: the true position of any still-unplaced length-L ship passes.
  function legalPlacements(st, L, completedSet) {
    var n = st.n;
    var givenMap = givenAtKey(st);
    var out = [];
    var orientations = L === 1 ? [true] : [true, false];
    for (var oi = 0; oi < orientations.length; oi++) {
      var horiz = orientations[oi];
      var rMax = horiz ? n : n - L + 1;
      var cMax = horiz ? n - L + 1 : n;
      for (var r = 0; r < rMax; r++) {
        for (var c = 0; c < cMax; c++) {
          var cells = [];
          var ok = true;
          var i, rr, cc;
          var newInRow = {}, newInCol = {};
          for (i = 0; i < L && ok; i++) {
            rr = horiz ? r : r + i;
            cc = horiz ? c + i : c;
            var s = st.grid[rr][cc];
            if (s === WATER) { ok = false; break; }
            if (completedSet[rr * n + cc]) { ok = false; break; }
            if (s === UNKNOWN) {
              newInRow[rr] = (newInRow[rr] || 0) + 1;
              newInCol[cc] = (newInCol[cc] || 0) + 1;
            }
            var g = givenMap[rr * n + cc];
            if (g && g.kind !== "water") {
              if (g.kind === "sub" && L !== 1) ok = false;
              else if (g.kind === "mid" && (L < 3 || i === 0 || i === L - 1)) ok = false;
              else if (g.kind === "end") {
                if (L < 2) ok = false;
                else if (horiz && !((i === 0 && g.dir === "right") || (i === L - 1 && g.dir === "left"))) ok = false;
                else if (!horiz && !((i === 0 && g.dir === "down") || (i === L - 1 && g.dir === "up"))) ok = false;
              }
            } else if (g && g.kind === "water") ok = false; // (grid is WATER anyway)
            cells.push({ r: rr, c: cc });
          }
          if (!ok) continue;
          // no KNOWN ship may touch the placement (orthogonally or diagonally),
          // including in-line extensions beyond the ends
          for (i = 0; i < L && ok; i++) {
            rr = cells[i].r; cc = cells[i].c;
            for (var d = 0; d < 8 && ok; d++) {
              var nr = rr + DIRS8[d][0], nc = cc + DIRS8[d][1];
              if (!inBounds(n, nr, nc)) continue;
              var inside = horiz ? (nr === r && nc >= c && nc < c + L)
                                 : (nc === c && nr >= r && nr < r + L);
              if (!inside && st.grid[nr][nc] === SHIP) ok = false;
            }
          }
          if (!ok) continue;
          // row/col clue capacity for the newly-shipped cells
          for (var kr in newInRow) {
            if ((isRow0(st, kr, true)) + newInRow[kr] > st.rowClues[kr]) { ok = false; break; }
          }
          if (ok) {
            for (var kc in newInCol) {
              if ((isRow0(st, kc, false)) + newInCol[kc] > st.colClues[kc]) { ok = false; break; }
            }
          }
          if (!ok) continue;
          out.push({ cells: cells, horiz: horiz, r: r, c: c });
        }
      }
    }
    return out;
  }

  function isRow0(st, idx, isRow) {
    // known ship count in a row/col (small n — recount is cheap and always fresh)
    var n = st.n, count = 0;
    for (var i = 0; i < n; i++) {
      var v = isRow ? st.grid[idx][i] : st.grid[i][idx];
      if (v === SHIP) count++;
    }
    return count;
  }

  function placementsCompatible(a, b) {
    for (var i = 0; i < a.cells.length; i++) {
      for (var j = 0; j < b.cells.length; j++) {
        if (Math.abs(a.cells[i].r - b.cells[j].r) <= 1 &&
            Math.abs(a.cells[i].c - b.cells[j].c) <= 1) return false;
      }
    }
    return true;
  }

  function t3step(st) {
    var n = st.n;
    var comps = findShips(st.grid);
    var remaining = remainingFleet(st, comps);
    var completedSet = {};
    var i, j;
    for (i = 0; i < comps.length; i++) {
      if (!comps[i].completed) continue;
      for (j = 0; j < comps[i].cells.length; j++) {
        completedSet[comps[i].cells[j].r * n + comps[i].cells[j].c] = true;
      }
    }
    var maxRemaining = remaining.length ? remaining[0] : 0;
    // an incomplete run can only grow — it must fit some remaining ship
    for (i = 0; i < comps.length; i++) {
      if (!comps[i].completed && comps[i].len > maxRemaining) {
        fail(st, "partial ship longer than any remaining ship");
      }
    }
    var distinct = [];
    for (i = 0; i < remaining.length; i++) {
      if (distinct.indexOf(remaining[i]) === -1) distinct.push(remaining[i]);
    }
    var placementsByLen = {};
    for (i = 0; i < distinct.length; i++) {
      var L = distinct[i];
      var pl = legalPlacements(st, L, completedSet);
      placementsByLen[L] = pl;
      if (pl.length === 0) fail(st, "no legal placement for remaining ship of length " + L);
      var mult = 0;
      for (j = 0; j < remaining.length; j++) if (remaining[j] === L) mult++;
      if (pl.length === mult) {
        // every one of the m placements must be used
        var compat = true;
        for (var a = 0; a < pl.length && compat; a++) {
          for (var b = a + 1; b < pl.length && compat; b++) {
            if (!placementsCompatible(pl[a], pl[b])) compat = false;
          }
        }
        if (!compat) fail(st, remaining.length + " ships of length " + L + " cannot coexist");
        var deds = [];
        for (a = 0; a < pl.length; a++) {
          for (j = 0; j < pl[a].cells.length; j++) {
            var cell = pl[a].cells[j];
            deds.push({ r: cell.r, c: cell.c, v: SHIP });
            for (var d = 0; d < 8; d++) {
              var nr = cell.r + DIRS8[d][0], nc = cell.c + DIRS8[d][1];
              if (!inBounds(n, nr, nc)) continue;
              var inside = false;
              for (var q = 0; q < pl[a].cells.length; q++) {
                if (pl[a].cells[q].r === nr && pl[a].cells[q].c === nc) { inside = true; break; }
              }
              if (!inside && st.grid[nr][nc] === UNKNOWN) deds.push({ r: nr, c: nc, v: WATER });
            }
          }
        }
        if (applyStep(st, 3, "fleet-forced-placement",
            "length-" + L + " ship(s) have exactly " + mult + " legal placement(s)", deds)) {
          return true;
        }
      }
      // cells common to ALL placements of a still-needed size are ship
      if (pl.length > 1) {
        var counts = {};
        for (a = 0; a < pl.length; a++) {
          for (j = 0; j < pl[a].cells.length; j++) {
            var k2 = pl[a].cells[j].r * n + pl[a].cells[j].c;
            counts[k2] = (counts[k2] || 0) + 1;
          }
        }
        var interDeds = [];
        for (var key in counts) {
          if (counts[key] === pl.length) {
            var kr2 = Math.floor(key / n), kc2 = key % n;
            if (st.grid[kr2][kc2] === UNKNOWN) interDeds.push({ r: kr2, c: kc2, v: SHIP });
          }
        }
        if (interDeds.length &&
            applyStep(st, 3, "fleet-intersection",
              "every legal placement of a length-" + L + " ship covers these cells", interDeds)) {
          return true;
        }
      }
    }
    // union rule: unknown cells reachable by NO placement of ANY remaining size
    var union = {};
    for (i = 0; i < distinct.length; i++) {
      var pls = placementsByLen[distinct[i]];
      for (var a2 = 0; a2 < pls.length; a2++) {
        for (j = 0; j < pls[a2].cells.length; j++) {
          union[pls[a2].cells[j].r * n + pls[a2].cells[j].c] = true;
        }
      }
    }
    var waterDeds = [];
    for (var r2 = 0; r2 < n; r2++) {
      for (var c2 = 0; c2 < n; c2++) {
        if (st.grid[r2][c2] === UNKNOWN && !union[r2 * n + c2]) {
          waterDeds.push({ r: r2, c: c2, v: WATER });
        }
      }
    }
    if (waterDeds.length &&
        applyStep(st, 3, "fleet-union-water",
          "no remaining ship can reach these cells", waterDeds)) {
      return true;
    }
    return false;
  }

  // ---- solve driver -------------------------------------------------------

  // puzzle: {size, rowClues, colClues, fleet, givens}
  // opts:   {truth: solutionGrid|null, initialGrid: partial grid|null,
  //          maxTechniqueTier: 1|2|3}
  //
  // opts.maxTechniqueTier is a TEST-ONLY hook (used by test/verify.js check 5)
  // that restricts the solver to technique tiers <= the given value, so the
  // harness can prove a graded puzzle is genuinely NOT solvable by lower
  // tiers alone. Production callers never pass it; default = 3 (all tiers).
  function solve(puzzle, opts) {
    opts = opts || {};
    var n = puzzle.size;
    var st = {
      n: n,
      rowClues: puzzle.rowClues,
      colClues: puzzle.colClues,
      fleet: puzzle.fleet,
      maxLen: Math.max.apply(null, puzzle.fleet),
      givens: puzzle.givens || [],
      grid: makeGrid(n, UNKNOWN),
      steps: [],
      tierCounts: { 1: 0, 2: 0, 3: 0 },
      maxTierUsed: 0,
      contradiction: null,
      truth: opts.truth || null,
      truthViolations: []
    };
    try {
      var i;
      for (i = 0; i < st.givens.length; i++) {
        var g = st.givens[i];
        setCell(st, g.r, g.c, g.kind === "water" ? WATER : SHIP, null);
      }
      if (opts.initialGrid) {
        for (var r = 0; r < n; r++) {
          for (var c = 0; c < n; c++) {
            var v = opts.initialGrid[r][c];
            if (v === WATER || v === SHIP) setCell(st, r, c, v, null);
          }
        }
      }
      var maxTechTier = opts.maxTechniqueTier || 3;
      for (;;) {
        if (t1step(st)) continue;
        if (maxTechTier >= 2 && t2step(st)) continue;
        if (maxTechTier >= 3 && t3step(st)) continue;
        break;
      }
    } catch (e) {
      if (e !== STOP) throw e;
    }
    var unknownLeft = 0;
    for (var r2 = 0; r2 < n; r2++) {
      for (var c2 = 0; c2 < n; c2++) {
        if (st.grid[r2][c2] === UNKNOWN) unknownLeft++;
      }
    }
    return {
      solved: !st.contradiction && st.truthViolations.length === 0 && unknownLeft === 0,
      maxTierUsed: st.maxTierUsed,
      tierCounts: st.tierCounts,
      steps: st.steps,
      board: copyGrid(st.grid),
      unknownLeft: unknownLeft,
      contradiction: st.contradiction,
      truthViolations: st.truthViolations
    };
  }

  // ------------------------------------------- uniqueness (independent) --

  // Exhaustive backtracking solution counter, capped. Completely independent
  // of the deduction solver: it proves "exactly one solution" by search.
  function countSolutions(puzzle, cap) {
    cap = cap || 2;
    var n = puzzle.size;
    var fleet = puzzle.fleet.slice().sort(function (a, b) { return b - a; });
    var givens = puzzle.givens || [];
    var givenMap = {};
    var i, j;
    for (i = 0; i < givens.length; i++) givenMap[givens[i].r * n + givens[i].c] = givens[i];

    // static placement lists per distinct length (pruned only by facts that
    // hold in every valid solution)
    var placementsByLen = {};
    for (i = 0; i < fleet.length; i++) {
      var L = fleet[i];
      if (placementsByLen[L]) continue;
      var list = [];
      var orientations = L === 1 ? [true] : [true, false];
      for (var oi = 0; oi < orientations.length; oi++) {
        var horiz = orientations[oi];
        var rMax = horiz ? n : n - L + 1;
        var cMax = horiz ? n - L + 1 : n;
        for (var r = 0; r < rMax; r++) {
          for (var c = 0; c < cMax; c++) {
            var ok = true;
            var cells = [];
            for (j = 0; j < L && ok; j++) {
              var rr = horiz ? r : r + j;
              var cc = horiz ? c + j : c;
              var g = givenMap[rr * n + cc];
              if (g) {
                if (g.kind === "water") ok = false;
                else if (g.kind === "sub" && L !== 1) ok = false;
                else if (g.kind === "mid" && (L < 3 || j === 0 || j === L - 1)) ok = false;
                else if (g.kind === "end") {
                  if (L < 2) ok = false;
                  else if (horiz && !((j === 0 && g.dir === "right") || (j === L - 1 && g.dir === "left"))) ok = false;
                  else if (!horiz && !((j === 0 && g.dir === "down") || (j === L - 1 && g.dir === "up"))) ok = false;
                }
              }
              cells.push([rr, cc]);
            }
            if (!ok) continue;
            // a ship-given in the 8-neighborhood of the placement would touch it
            for (j = 0; j < L && ok; j++) {
              for (var d = 0; d < 8 && ok; d++) {
                var nr = cells[j][0] + DIRS8[d][0];
                var nc = cells[j][1] + DIRS8[d][1];
                if (!inBounds(n, nr, nc)) continue;
                var inside = horiz ? (nr === r && nc >= c && nc < c + L)
                                   : (nc === c && nr >= r && nr < r + L);
                if (inside) continue;
                var g2 = givenMap[nr * n + nc];
                if (g2 && g2.kind !== "water") ok = false;
              }
            }
            if (!ok) continue;
            list.push({ cells: cells, horiz: horiz });
          }
        }
      }
      placementsByLen[L] = list;
    }

    var occ = makeGrid(n, 0);
    var rowRem = puzzle.rowClues.slice();
    var colRem = puzzle.colClues.slice();
    var count = 0;

    function fits(p) {
      for (var q = 0; q < p.cells.length; q++) {
        var r2 = p.cells[q][0], c2 = p.cells[q][1];
        if (rowRem[r2] < 1 || colRem[c2] < 1) return false;
        if (occ[r2][c2]) return false;
        for (var d2 = 0; d2 < 8; d2++) {
          var nr2 = r2 + DIRS8[d2][0], nc2 = c2 + DIRS8[d2][1];
          if (inBounds(n, nr2, nc2) && occ[nr2][nc2]) return false;
        }
      }
      if (p.horiz && p.cells.length > 1 && rowRem[p.cells[0][0]] < p.cells.length) return false;
      if (!p.horiz && p.cells.length > 1 && colRem[p.cells[0][1]] < p.cells.length) return false;
      return true;
    }

    function givensSatisfied() {
      function o(r3, c3) { return inBounds(n, r3, c3) && occ[r3][c3] === 1; }
      for (var i2 = 0; i2 < givens.length; i2++) {
        var g3 = givens[i2];
        var r3 = g3.r, c3 = g3.c;
        if (g3.kind === "water") { if (o(r3, c3)) return false; continue; }
        if (!o(r3, c3)) return false;
        var up = o(r3 - 1, c3), down = o(r3 + 1, c3), left = o(r3, c3 - 1), right = o(r3, c3 + 1);
        if (g3.kind === "sub") { if (up || down || left || right) return false; }
        else if (g3.kind === "mid") { if (!((left && right) || (up && down))) return false; }
        else if (g3.kind === "end") {
          var v3 = DIR_VEC[g3.dir];
          if (!o(r3 + v3[0], c3 + v3[1])) return false;
          var others = (up ? 1 : 0) + (down ? 1 : 0) + (left ? 1 : 0) + (right ? 1 : 0);
          if (others !== 1) return false;
        }
      }
      return true;
    }

    function rec(idx, minPlacementIdx) {
      if (count >= cap) return;
      if (idx === fleet.length) {
        for (var r4 = 0; r4 < n; r4++) if (rowRem[r4] !== 0) return;
        for (var c4 = 0; c4 < n; c4++) if (colRem[c4] !== 0) return;
        if (givensSatisfied()) count++;
        return;
      }
      var L2 = fleet[idx];
      var list2 = placementsByLen[L2];
      var start = idx > 0 && fleet[idx - 1] === L2 ? minPlacementIdx + 1 : 0;
      for (var pi = start; pi < list2.length; pi++) {
        var p2 = list2[pi];
        if (!fits(p2)) continue;
        var q2;
        for (q2 = 0; q2 < p2.cells.length; q2++) {
          occ[p2.cells[q2][0]][p2.cells[q2][1]] = 1;
          rowRem[p2.cells[q2][0]]--;
          colRem[p2.cells[q2][1]]--;
        }
        rec(idx + 1, pi);
        for (q2 = 0; q2 < p2.cells.length; q2++) {
          occ[p2.cells[q2][0]][p2.cells[q2][1]] = 0;
          rowRem[p2.cells[q2][0]]++;
          colRem[p2.cells[q2][1]]++;
        }
        if (count >= cap) return;
      }
    }

    rec(0, -1);
    return count;
  }

  // ------------------------------------------------------------ generator --

  function placeFleetRandom(size, fleet, rng) {
    var sorted = fleet.slice().sort(function (a, b) { return b - a; });
    for (var attempt = 0; attempt < 80; attempt++) {
      var occ = makeGrid(size, 0);
      var okAll = true;
      for (var i = 0; i < sorted.length && okAll; i++) {
        var L = sorted[i];
        var options = [];
        var orientations = L === 1 ? [true] : [true, false];
        for (var oi = 0; oi < orientations.length; oi++) {
          var horiz = orientations[oi];
          var rMax = horiz ? size : size - L + 1;
          var cMax = horiz ? size - L + 1 : size;
          for (var r = 0; r < rMax; r++) {
            for (var c = 0; c < cMax; c++) {
              var ok = true;
              for (var j = 0; j < L && ok; j++) {
                var rr = horiz ? r : r + j;
                var cc = horiz ? c + j : c;
                if (occ[rr][cc]) { ok = false; break; }
                for (var d = 0; d < 8 && ok; d++) {
                  var nr = rr + DIRS8[d][0], nc = cc + DIRS8[d][1];
                  if (inBounds(size, nr, nc) && occ[nr][nc]) ok = false;
                }
              }
              if (ok) options.push({ r: r, c: c, horiz: horiz });
            }
          }
        }
        if (options.length === 0) { okAll = false; break; }
        var pick = options[randInt(rng, options.length)];
        for (var j2 = 0; j2 < L; j2++) {
          occ[pick.horiz ? pick.r : pick.r + j2][pick.horiz ? pick.c + j2 : pick.c] = 1;
        }
      }
      if (okAll) {
        var sol = makeGrid(size, WATER);
        for (var r2 = 0; r2 < size; r2++) {
          for (var c2 = 0; c2 < size; c2++) if (occ[r2][c2]) sol[r2][c2] = SHIP;
        }
        return sol;
      }
    }
    return null;
  }

  function pickGivens(sol, cfg, rng) {
    var n = sol.length;
    var shipCells = [], waterCells = [], r, c;
    for (r = 0; r < n; r++) {
      for (c = 0; c < n; c++) {
        if (sol[r][c] === SHIP) shipCells.push({ r: r, c: c });
        else waterCells.push({ r: r, c: c });
      }
    }
    shuffle(shipCells, rng);
    shuffle(waterCells, rng);
    var givens = [];
    var i;
    for (i = 0; i < Math.min(cfg.shipGivens, shipCells.length); i++) {
      var shape = deriveShape(sol, shipCells[i].r, shipCells[i].c);
      var g = { r: shipCells[i].r, c: shipCells[i].c, kind: shape.kind };
      if (shape.dir) g.dir = shape.dir;
      givens.push(g);
    }
    for (i = 0; i < Math.min(cfg.waterGivens, waterCells.length); i++) {
      givens.push({ r: waterCells[i].r, c: waterCells[i].c, kind: "water" });
    }
    givens.sort(function (a, b) { return (a.r - b.r) || (a.c - b.c); });
    return givens;
  }

  // Exact-grade gate per tier (playbook: "at least this hard" is NOT accepted).
  function gradeMatches(tier, res) {
    if (!res.solved) return false;
    var t2 = res.tierCounts[2], t3 = res.tierCounts[3];
    if (tier === 1) return res.maxTierUsed === 1;
    if (tier === 2) return res.maxTierUsed === 2; // >=1 T2, zero T3
    if (tier === 3) return t3 >= 1 && t3 <= 2 && t2 >= 1;
    if (tier === 4) return t3 >= 3;
    throw new Error("Unknown tier: " + tier);
  }

  var MAX_ATTEMPTS = 3000;

  function buildCandidate(tier, index, k) {
    var cfg = configForTier(tier);
    var seedStr = "battleships-" + tier + "-" + index + "-attempt-" + k;
    var seed = hashStringToSeed(seedStr);
    var rng = mulberry32(seed);
    var sol = placeFleetRandom(cfg.size, cfg.fleet, rng);
    if (!sol) return { seed: seed, failed: "placement" };
    var clues = cluesFromSolution(sol);
    var givens = pickGivens(sol, cfg, rng);
    return {
      seed: seed,
      cfg: cfg,
      solution: sol,
      puzzle: {
        size: cfg.size,
        rowClues: clues.rowClues,
        colClues: clues.colClues,
        fleet: cfg.fleet.slice(),
        givens: givens
      }
    };
  }

  // Generate-and-gate. Deterministic for a given (tier, index): candidate k
  // uses seed hash("battleships-<tier>-<index>-attempt-<k>") and the first
  // acceptable candidate wins. Gate order: deductive solve (with
  // checkAgainstTruth always ON) + exact grade match first (cheap), then the
  // independent exhaustive uniqueness proof on survivors.
  function generatePuzzle(tier, index) {
    for (var k = 0; k < MAX_ATTEMPTS; k++) {
      var cand = buildCandidate(tier, index, k);
      if (cand.failed) continue;
      var res = solve(cand.puzzle, { truth: cand.solution });
      if (res.truthViolations.length) {
        throw new Error("SOLVER UNSOUND: deduction contradicts ground truth: " +
          JSON.stringify(res.truthViolations));
      }
      if (!res.solved) continue;
      if (!gradeMatches(tier, res)) continue;
      var solutions = countSolutions(cand.puzzle, 2);
      if (solutions !== 1) continue; // solver-solved => unique; !=1 means a bug upstream
      return {
        tier: tier,
        index: index,
        name: cand.cfg.name,
        size: cand.puzzle.size,
        rowClues: cand.puzzle.rowClues,
        colClues: cand.puzzle.colClues,
        fleet: cand.puzzle.fleet,
        givens: cand.puzzle.givens,
        solution: cand.solution,
        seed: cand.seed,
        baseSeed: hashStringToSeed("battleships-" + tier + "-" + index + "-attempt-0"),
        stats: {
          attempts: k + 1,
          maxTierUsed: res.maxTierUsed,
          tierCounts: res.tierCounts,
          steps: res.steps.length
        }
      };
    }
    throw new Error("generatePuzzle(" + tier + "," + index + "): exhausted " + MAX_ATTEMPTS + " attempts");
  }

  // Empirical acceptance sweep for tuning givens policy (used by dev-check).
  function sweepAcceptance(tier, nCandidates) {
    var reasons = { placementFail: 0, notSolved: 0, wrongGrade: 0, nonUnique: 0, accepted: 0 };
    var t0 = Date.now();
    for (var k = 0; k < nCandidates; k++) {
      var cand = buildCandidate(tier, "sweep", k);
      if (cand.failed) { reasons.placementFail++; continue; }
      var res = solve(cand.puzzle, { truth: cand.solution });
      if (res.truthViolations.length) {
        throw new Error("SOLVER UNSOUND during sweep: " + JSON.stringify(res.truthViolations));
      }
      if (!res.solved) { reasons.notSolved++; continue; }
      if (!gradeMatches(tier, res)) { reasons.wrongGrade++; continue; }
      if (countSolutions(cand.puzzle, 2) !== 1) { reasons.nonUnique++; continue; }
      reasons.accepted++;
    }
    return {
      tier: tier,
      tried: nCandidates,
      reasons: reasons,
      acceptanceRate: reasons.accepted / nCandidates,
      totalMs: Date.now() - t0
    };
  }

  // ----------------------------------------------------------------- API --

  var api = {
    UNKNOWN: UNKNOWN,
    WATER: WATER,
    SHIP: SHIP,
    mulberry32: mulberry32,
    hashStringToSeed: hashStringToSeed,
    configForTier: configForTier,
    cluesFromSolution: cluesFromSolution,
    deriveShape: deriveShape,
    findShips: findShips,
    solve: solve,
    countSolutions: countSolutions,
    placeFleetRandom: placeFleetRandom,
    gradeMatches: gradeMatches,
    generatePuzzle: generatePuzzle,
    sweepAcceptance: sweepAcceptance
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.BattleshipsLogic = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
