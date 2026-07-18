/*
 * Adversarial verification gate for the Battleships logic core.
 * Run: node test/verify.js   (exit code 0 only if EVERY check passes)
 *
 * Philosophy: the solver is assumed WRONG until the numbers say otherwise.
 * Every property is recomputed here independently — own clue computation,
 * own component extraction, own no-touch check, own shape derivation, own
 * board-vs-truth comparison. We never trust the solver's opinion of itself
 * (truthViolations is asserted too, but only as a secondary cross-check).
 *
 * Checks:
 *   1. SOUNDNESS: thousands of random boards, all tier configs, varied givens
 *      policies (none / few / default / many). solve() run WITHOUT truth so it
 *      cannot self-stop; every decided cell compared against ground truth by
 *      this harness. Zero contradictions allowed, zero wrong cells allowed.
 *      A subset re-run WITH truth must report truthViolations === [].
 *   2. SOUNDNESS UNDER ADVERSARIAL STARTS: initialGrid = random correct
 *      subsets of the truth (the UI hint path); same zero-tolerance checks.
 *   3. GATE NECESSARY: >= 300 ungated random boards per tier with the tier's
 *      givens policy; the fraction the deductive solver cannot finish must be
 *      > 0 for every tier (else the accept/reject gate is theater).
 *   4. GATE SUFFICIENT: generatePuzzle() puzzles independently re-verified:
 *      fresh solve completes exactly to the stored solution, uniqueness
 *      counter says 1, ship components match the fleet multiset (own
 *      extraction), clues recompute, no-touch holds, every given matches the
 *      solution including shape/direction (own shape derivation).
 *   5. GRADING REAL: exact grade policy re-derived from tierCounts, plus a
 *      restricted-tier re-solve (test-only opts.maxTechniqueTier) proving
 *      tier-2 puzzles are NOT T1-solvable and tier-3/4 puzzles are NOT
 *      T1+T2-solvable. Hook itself verified inert at default.
 *   6. DETERMINISM & DISPERSION: same (tier,index) twice -> deep-equal;
 *      indices 0..99 per tier -> all solutions distinct; hashStringToSeed
 *      deltas over consecutive indices are not constant / near-linear.
 *   7. UNIQUENESS COUNTER SANITY: hand-built board with a KNOWN second
 *      solution -> countSolutions must return 2 (proves 4b is not vacuous),
 *      and the deductive solver must leave its ambiguous cells UNDECIDED.
 *   8. HAND-CRAFTED UNITS: edge-pinned mid given forces its axis; end-cap
 *      given forces the inward cell; both boards fully solved at T1 to the
 *      exact known solution.
 */
"use strict";

var path = require("path");
var L = require(path.join(__dirname, "..", "src", "logic.js"));

var UNKNOWN = L.UNKNOWN, WATER = L.WATER, SHIP = L.SHIP;

// ------------------------------------------------------------ harness core --

var results = [];
function check(name, fn) {
  var t0 = Date.now();
  var r;
  try {
    r = fn();
  } catch (e) {
    r = { pass: false, detail: "EXCEPTION: " + (e && e.stack || e) };
  }
  r.ms = Date.now() - t0;
  r.name = name;
  results.push(r);
  console.log((r.pass ? "PASS" : "FAIL") + "  " + name + "  [" + r.ms + " ms]");
  console.log("      " + r.detail.split("\n").join("\n      "));
  return r;
}

// -------------------------------------- independent helper implementations --
// (deliberately written from the SPEC, not copied from src/logic.js)

function myClues(sol) {
  var n = sol.length, rows = [], cols = [], r, c;
  for (r = 0; r < n; r++) rows.push(0);
  for (c = 0; c < n; c++) cols.push(0);
  for (r = 0; r < n; r++) for (c = 0; c < n; c++) {
    if (sol[r][c] === SHIP) { rows[r]++; cols[c]++; }
  }
  return { rows: rows, cols: cols };
}

// 4-connected ship components; each must be a straight horizontal/vertical run.
function myComponents(sol) {
  var n = sol.length, seen = [], comps = [], r, c;
  for (r = 0; r < n; r++) seen.push(new Array(n).fill(false));
  for (r = 0; r < n; r++) {
    for (c = 0; c < n; c++) {
      if (sol[r][c] !== SHIP || seen[r][c]) continue;
      var stack = [[r, c]], cells = [];
      seen[r][c] = true;
      while (stack.length) {
        var cur = stack.pop();
        cells.push(cur);
        var nb = [[cur[0] - 1, cur[1]], [cur[0] + 1, cur[1]], [cur[0], cur[1] - 1], [cur[0], cur[1] + 1]];
        for (var k = 0; k < 4; k++) {
          var rr = nb[k][0], cc = nb[k][1];
          if (rr >= 0 && rr < n && cc >= 0 && cc < n && sol[rr][cc] === SHIP && !seen[rr][cc]) {
            seen[rr][cc] = true;
            stack.push([rr, cc]);
          }
        }
      }
      comps.push(cells);
    }
  }
  return comps;
}

function compIsStraight(cells) {
  if (cells.length === 1) return true;
  var sameRow = cells.every(function (x) { return x[0] === cells[0][0]; });
  var sameCol = cells.every(function (x) { return x[1] === cells[0][1]; });
  if (!sameRow && !sameCol) return false;
  // contiguity: length must equal span+1
  var vals = cells.map(function (x) { return sameRow ? x[1] : x[0]; }).sort(function (a, b) { return a - b; });
  return vals[vals.length - 1] - vals[0] === cells.length - 1;
}

// no-touch: any two 8-adjacent ship cells must be in the same 4-connected comp
function myNoTouch(sol) {
  var n = sol.length;
  var comps = myComponents(sol);
  var label = [];
  for (var r = 0; r < n; r++) label.push(new Array(n).fill(-1));
  comps.forEach(function (cells, i) {
    cells.forEach(function (x) { label[x[0]][x[1]] = i; });
  });
  for (r = 0; r < n; r++) {
    for (var c = 0; c < n; c++) {
      if (sol[r][c] !== SHIP) continue;
      for (var dr = -1; dr <= 1; dr++) {
        for (var dc = -1; dc <= 1; dc++) {
          var rr = r + dr, cc = c + dc;
          if ((dr || dc) && rr >= 0 && rr < n && cc >= 0 && cc < n &&
              sol[rr][cc] === SHIP && label[rr][cc] !== label[r][c]) return false;
        }
      }
    }
  }
  return true;
}

// own shape derivation for a ship cell of a full solution
function myShape(sol, r, c) {
  var n = sol.length;
  function s(rr, cc) { return rr >= 0 && rr < n && cc >= 0 && cc < n && sol[rr][cc] === SHIP; }
  var up = s(r - 1, c), down = s(r + 1, c), left = s(r, c - 1), right = s(r, c + 1);
  var cnt = (up ? 1 : 0) + (down ? 1 : 0) + (left ? 1 : 0) + (right ? 1 : 0);
  if (cnt === 0) return { kind: "sub" };
  if (cnt === 2) return { kind: "mid" };
  if (right) return { kind: "end", dir: "right" };
  if (left) return { kind: "end", dir: "left" };
  if (down) return { kind: "end", dir: "down" };
  return { kind: "end", dir: "up" };
}

// own givens picker (mirrors the generator's policy shape, own code + own RNG)
function myPickGivens(sol, nShip, nWater, rng) {
  var n = sol.length, shipCells = [], waterCells = [], r, c;
  for (r = 0; r < n; r++) for (c = 0; c < n; c++) {
    (sol[r][c] === SHIP ? shipCells : waterCells).push([r, c]);
  }
  function shuf(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
  }
  shuf(shipCells); shuf(waterCells);
  var givens = [];
  for (var i = 0; i < Math.min(nShip, shipCells.length); i++) {
    var sh = myShape(sol, shipCells[i][0], shipCells[i][1]);
    var g = { r: shipCells[i][0], c: shipCells[i][1], kind: sh.kind };
    if (sh.dir) g.dir = sh.dir;
    givens.push(g);
  }
  for (i = 0; i < Math.min(nWater, waterCells.length); i++) {
    givens.push({ r: waterCells[i][0], c: waterCells[i][1], kind: "water" });
  }
  return givens;
}

function makePuzzle(cfg, sol, givens) {
  var clues = myClues(sol);
  return {
    size: cfg.size, rowClues: clues.rows, colClues: clues.cols,
    fleet: cfg.fleet.slice(), givens: givens
  };
}

// independent decided-cell vs truth comparison
function countWrongDecided(board, truth) {
  var wrong = 0, decided = 0;
  for (var r = 0; r < board.length; r++) {
    for (var c = 0; c < board.length; c++) {
      if (board[r][c] === UNKNOWN) continue;
      decided++;
      if (board[r][c] !== truth[r][c]) wrong++;
    }
  }
  return { wrong: wrong, decided: decided };
}

function gridsEqual(a, b) {
  for (var r = 0; r < a.length; r++) for (var c = 0; c < a.length; c++) {
    if (a[r][c] !== b[r][c]) return false;
  }
  return true;
}

function solutionKey(sol) {
  return sol.map(function (row) { return row.join(""); }).join("|");
}

function fleetMultisetEquals(lens, fleet) {
  var a = lens.slice().sort(function (x, y) { return x - y; });
  var b = fleet.slice().sort(function (x, y) { return x - y; });
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// shared data between checks 1 and 3
var gateNecessaryStats = {}; // tier -> {n, stuck}
// shared data between checks 4/5/6
var generated = {}; // tier -> [puzzle...]

// ================================================================ CHECK 1 ==

check("1. SOUNDNESS: random boards, zero wrong deductions vs ground truth", function () {
  var totalBoards = 0, totalDecided = 0, totalWrong = 0, contradictions = 0;
  var withTruthRuns = 0, truthViolationTotal = 0;
  var placementFails = 0;
  var perTier = {};
  for (var tier = 1; tier <= 4; tier++) {
    var cfg = L.configForTier(tier);
    perTier[tier] = { boards: 0, decided: 0, wrong: 0, stuck: 0 };
    gateNecessaryStats[tier] = { n: 0, stuck: 0 };
    // 300 default-policy boards (double duty: feeds check 3) + 220 varied
    var runs = [];
    for (var i = 0; i < 300; i++) runs.push({ ship: cfg.shipGivens, water: cfg.waterGivens, def: true });
    for (i = 0; i < 220; i++) {
      var pol = i % 4;
      if (pol === 0) runs.push({ ship: 0, water: 0, def: false });                       // none
      else if (pol === 1) runs.push({ ship: 1, water: 1, def: false });                  // few
      else if (pol === 2) runs.push({ ship: cfg.shipGivens * 2, water: cfg.waterGivens * 2, def: false }); // many
      else runs.push({ ship: 0, water: cfg.waterGivens + 3, def: false });               // water-only
    }
    for (i = 0; i < runs.length; i++) {
      var rng = L.mulberry32(L.hashStringToSeed("verify-soundness-" + tier + "-" + i));
      var sol = L.placeFleetRandom(cfg.size, cfg.fleet, rng);
      if (!sol) { placementFails++; continue; }
      var puzzle = makePuzzle(cfg, sol, myPickGivens(sol, runs[i].ship, runs[i].water, rng));
      // no truth passed: solver cannot self-stop; we judge it ourselves
      var res = L.solve(puzzle);
      if (res.contradiction) contradictions++;
      var cmp = countWrongDecided(res.board, sol);
      totalWrong += cmp.wrong;
      totalDecided += cmp.decided;
      totalBoards++;
      perTier[tier].boards++;
      perTier[tier].decided += cmp.decided;
      perTier[tier].wrong += cmp.wrong;
      if (runs[i].def) {
        gateNecessaryStats[tier].n++;
        if (res.unknownLeft > 0 || !res.solved) gateNecessaryStats[tier].stuck++;
      }
      // subset: same board re-run WITH truth -> checkAgainstTruth path clean
      if (i % 3 === 0) {
        var res2 = L.solve(puzzle, { truth: sol });
        withTruthRuns++;
        truthViolationTotal += res2.truthViolations.length;
      }
    }
  }
  var pass = totalBoards >= 2000 && totalWrong === 0 && contradictions === 0 && truthViolationTotal === 0;
  var lines = ["boards=" + totalBoards + " (placement fails skipped: " + placementFails + "), decided cells checked=" + totalDecided +
    ", WRONG=" + totalWrong + ", contradictions on valid boards=" + contradictions,
    "with-truth re-runs=" + withTruthRuns + ", truthViolations reported=" + truthViolationTotal];
  for (tier = 1; tier <= 4; tier++) {
    lines.push("tier " + tier + ": boards=" + perTier[tier].boards + " decided=" + perTier[tier].decided + " wrong=" + perTier[tier].wrong);
  }
  return { pass: pass, detail: lines.join("\n") };
});

// ================================================================ CHECK 2 ==

check("2. SOUNDNESS under adversarial starts (initialGrid = correct partial truth)", function () {
  var totalBoards = 0, totalDecided = 0, totalWrong = 0, contradictions = 0;
  var withTruthRuns = 0, truthViolationTotal = 0;
  var probs = [0.1, 0.3, 0.6, 0.9];
  for (var tier = 1; tier <= 4; tier++) {
    var cfg = L.configForTier(tier);
    for (var i = 0; i < 200; i++) {
      var rng = L.mulberry32(L.hashStringToSeed("verify-hintpath-" + tier + "-" + i));
      var sol = L.placeFleetRandom(cfg.size, cfg.fleet, rng);
      if (!sol) continue;
      // alternate between default givens and none — the hint path must be
      // sound regardless of how much the player already knows
      var givens = (i % 2 === 0) ? myPickGivens(sol, cfg.shipGivens, cfg.waterGivens, rng) : [];
      var puzzle = makePuzzle(cfg, sol, givens);
      var p = probs[i % probs.length];
      var init = [];
      for (var r = 0; r < cfg.size; r++) {
        var row = [];
        for (var c = 0; c < cfg.size; c++) row.push(rng() < p ? sol[r][c] : UNKNOWN);
        init.push(row);
      }
      var res = L.solve(puzzle, { initialGrid: init });
      if (res.contradiction) contradictions++;
      var cmp = countWrongDecided(res.board, sol);
      totalWrong += cmp.wrong;
      totalDecided += cmp.decided;
      totalBoards++;
      if (i % 4 === 0) {
        var res2 = L.solve(puzzle, { initialGrid: init, truth: sol });
        withTruthRuns++;
        truthViolationTotal += res2.truthViolations.length;
      }
    }
  }
  var pass = totalBoards >= 700 && totalWrong === 0 && contradictions === 0 && truthViolationTotal === 0;
  return {
    pass: pass,
    detail: "boards=" + totalBoards + ", decided cells checked=" + totalDecided + ", WRONG=" + totalWrong +
      ", contradictions=" + contradictions + ", with-truth re-runs=" + withTruthRuns +
      ", truthViolations reported=" + truthViolationTotal
  };
});

// ================================================================ CHECK 3 ==

check("3. GATE NECESSARY: ungated boards genuinely force guessing (per tier)", function () {
  var pass = true;
  var lines = [];
  for (var tier = 1; tier <= 4; tier++) {
    var s = gateNecessaryStats[tier];
    var frac = s.stuck / s.n;
    if (!(s.n >= 300) || !(s.stuck > 0)) pass = false;
    lines.push("tier " + tier + ": " + s.stuck + "/" + s.n + " ungated boards unsolvable without guessing (" +
      (100 * frac).toFixed(1) + "%)" + (s.stuck > 0 ? "" : "  <-- GATE IS THEATER"));
  }
  return { pass: pass, detail: lines.join("\n") };
});

// ================================================================ CHECK 4 ==

check("4. GATE SUFFICIENT: generated puzzles independently re-verified", function () {
  var PER_TIER_GEN = 100;   // 0..99 needed for dispersion (check 6)
  var PER_TIER_DEEP = 50;   // full re-verification depth
  var failures = [];
  var deepCount = 0;
  var genMs = 0;
  for (var tier = 1; tier <= 4; tier++) {
    var cfg = L.configForTier(tier);
    generated[tier] = [];
    var t0 = Date.now();
    for (var idx = 0; idx < PER_TIER_GEN; idx++) {
      generated[tier].push(L.generatePuzzle(tier, idx));
    }
    genMs += Date.now() - t0;
    for (idx = 0; idx < PER_TIER_DEEP; idx++) {
      var p = generated[tier][idx];
      var tag = "tier " + tier + " idx " + idx;
      deepCount++;
      var puzzle = { size: p.size, rowClues: p.rowClues, colClues: p.colClues, fleet: p.fleet, givens: p.givens };
      // (a) fresh independent solve, judged against the stored solution by us
      var res = L.solve(puzzle);
      p._reSolve = res; // reused by check 5
      if (res.contradiction) failures.push(tag + ": contradiction on accepted puzzle");
      if (res.unknownLeft !== 0) failures.push(tag + ": re-solve left " + res.unknownLeft + " unknowns");
      else if (!gridsEqual(res.board, p.solution)) failures.push(tag + ": solved board != stored solution");
      var cmp = countWrongDecided(res.board, p.solution);
      if (cmp.wrong !== 0) failures.push(tag + ": " + cmp.wrong + " cells contradict truth");
      // (b) uniqueness
      if (L.countSolutions(puzzle, 2) !== 1) failures.push(tag + ": countSolutions != 1");
      // (c) fleet multiset via own component extraction
      var comps = myComponents(p.solution);
      if (!comps.every(compIsStraight)) failures.push(tag + ": bent ship in solution");
      if (!fleetMultisetEquals(comps.map(function (x) { return x.length; }), cfg.fleet)) {
        failures.push(tag + ": components " + JSON.stringify(comps.map(function (x) { return x.length; })) +
          " != fleet " + JSON.stringify(cfg.fleet));
      }
      // (d) clues recompute
      var clues = myClues(p.solution);
      if (JSON.stringify(clues.rows) !== JSON.stringify(p.rowClues) ||
          JSON.stringify(clues.cols) !== JSON.stringify(p.colClues)) {
        failures.push(tag + ": clues do not match solution");
      }
      // (e) no-touch in solution
      if (!myNoTouch(p.solution)) failures.push(tag + ": no-touch violated in solution");
      // (f) every given matches solution incl. shape/direction (own derivation)
      for (var gi = 0; gi < p.givens.length; gi++) {
        var g = p.givens[gi];
        if (g.kind === "water") {
          if (p.solution[g.r][g.c] !== WATER) failures.push(tag + ": water given on ship cell");
          continue;
        }
        if (p.solution[g.r][g.c] !== SHIP) { failures.push(tag + ": ship given on water cell"); continue; }
        var sh = myShape(p.solution, g.r, g.c);
        if (sh.kind !== g.kind || (sh.dir || null) !== (g.dir || null)) {
          failures.push(tag + ": given shape " + g.kind + "/" + (g.dir || "-") +
            " != derived " + sh.kind + "/" + (sh.dir || "-"));
        }
      }
    }
  }
  var pass = failures.length === 0;
  return {
    pass: pass,
    detail: "generated " + (4 * PER_TIER_GEN) + " puzzles (" + genMs + " ms), deep re-verified " + deepCount +
      " (" + PER_TIER_DEEP + "/tier); failures=" + failures.length +
      (failures.length ? "\n" + failures.slice(0, 10).join("\n") : "")
  };
});

// ================================================================ CHECK 5 ==

check("5. GRADING REAL: exact grade policy + lower-tier solvers provably insufficient", function () {
  var PER_TIER_DEEP = 50;
  var failures = [];
  var stats = {};
  for (var tier = 1; tier <= 4; tier++) {
    stats[tier] = { checked: 0, restrictedStuckAvg: 0 };
    for (var idx = 0; idx < PER_TIER_DEEP; idx++) {
      var p = generated[tier][idx];
      var tag = "tier " + tier + " idx " + idx;
      var puzzle = { size: p.size, rowClues: p.rowClues, colClues: p.colClues, fleet: p.fleet, givens: p.givens };
      var res = p._reSolve || L.solve(puzzle);
      var t2 = res.tierCounts[2], t3 = res.tierCounts[3];
      stats[tier].checked++;
      // exact grade policy, re-derived here (not via L.gradeMatches)
      if (tier === 1 && !(res.maxTierUsed === 1)) failures.push(tag + ": grade policy (want maxTier 1, got " + res.maxTierUsed + ")");
      if (tier === 2 && !(res.maxTierUsed === 2 && t2 >= 1 && t3 === 0)) failures.push(tag + ": grade policy (t2=" + t2 + " t3=" + t3 + " max=" + res.maxTierUsed + ")");
      if (tier === 3 && !(t3 >= 1 && t3 <= 2 && t2 >= 1)) failures.push(tag + ": grade policy (t2=" + t2 + " t3=" + t3 + ")");
      if (tier === 4 && !(t3 >= 3)) failures.push(tag + ": grade policy (t3=" + t3 + ")");
      // meaningfulness: restricted solver must FAIL to finish
      if (tier === 1) {
        var r1 = L.solve(puzzle, { maxTechniqueTier: 1 });
        if (r1.unknownLeft !== 0) failures.push(tag + ": tier-1 puzzle not solvable by T1 alone?!");
      } else {
        var cap = (tier === 2) ? 1 : 2; // tier2: T1 only; tier3/4: T1+T2 only
        var rr = L.solve(puzzle, { maxTechniqueTier: cap });
        if (rr.unknownLeft === 0) {
          failures.push(tag + ": graded to need T" + (cap + 1) + " but solved with maxTechniqueTier=" + cap);
        }
        stats[tier].restrictedStuckAvg += rr.unknownLeft;
      }
    }
    if (tier > 1) stats[tier].restrictedStuckAvg = (stats[tier].restrictedStuckAvg / PER_TIER_DEEP).toFixed(1);
  }
  // hook must be inert at default: same result with and without maxTechniqueTier:3
  for (tier = 1; tier <= 4; tier++) {
    var p0 = generated[tier][0];
    var pz = { size: p0.size, rowClues: p0.rowClues, colClues: p0.colClues, fleet: p0.fleet, givens: p0.givens };
    var a = L.solve(pz), b = L.solve(pz, { maxTechniqueTier: 3 });
    if (!gridsEqual(a.board, b.board) || a.maxTierUsed !== b.maxTierUsed) {
      failures.push("tier " + tier + ": maxTechniqueTier:3 differs from default solve — hook not inert");
    }
  }
  var pass = failures.length === 0;
  var lines = ["checked 50/tier; restricted re-solves: tier2 with T1-only, tier3/4 with T1+T2-only",
    "avg unknowns left when restricted: tier2=" + stats[2].restrictedStuckAvg +
    " tier3=" + stats[3].restrictedStuckAvg + " tier4=" + stats[4].restrictedStuckAvg,
    "failures=" + failures.length + (failures.length ? "\n" + failures.slice(0, 10).join("\n") : "")];
  return { pass: pass, detail: lines.join("\n") };
});

// ================================================================ CHECK 6 ==

check("6. DETERMINISM & DISPERSION", function () {
  var failures = [];
  // determinism: same (tier,index) twice -> deep-equal puzzle objects
  for (var tier = 1; tier <= 4; tier++) {
    for (var idx = 0; idx < 3; idx++) {
      var again = L.generatePuzzle(tier, idx);
      var first = generated[tier][idx];
      var a = JSON.stringify({ r: first.rowClues, c: first.colClues, g: first.givens, s: first.solution, seed: first.seed });
      var b = JSON.stringify({ r: again.rowClues, c: again.colClues, g: again.givens, s: again.solution, seed: again.seed });
      if (a !== b) failures.push("tier " + tier + " idx " + idx + ": non-deterministic generatePuzzle");
    }
  }
  // dispersion: indices 0..99 per tier -> all solutions distinct
  var dupTotal = 0;
  for (tier = 1; tier <= 4; tier++) {
    var seenKeys = {};
    var dups = 0;
    for (idx = 0; idx < generated[tier].length; idx++) {
      var k = solutionKey(generated[tier][idx].solution);
      if (seenKeys[k]) dups++;
      seenKeys[k] = true;
    }
    if (dups > 0) failures.push("tier " + tier + ": " + dups + " duplicate solutions across indices 0..99");
    dupTotal += dups;
  }
  // hash dispersion: consecutive-index seeds must not be near-linear
  var seeds = [];
  for (var i = 0; i <= 40; i++) seeds.push(L.hashStringToSeed("battleships-1-" + i + "-attempt-0"));
  var deltas = {};
  var deltaList = [];
  for (i = 0; i < 40; i++) {
    var d = (seeds[i + 1] - seeds[i]) >>> 0;
    deltas[d] = true;
    deltaList.push(d);
  }
  var distinct = Object.keys(deltas).length;
  if (distinct < 30) failures.push("hashStringToSeed: only " + distinct + "/40 distinct deltas — near-linear");
  // also across attempt suffixes (generator retry path)
  var aSeeds = [];
  for (i = 0; i <= 40; i++) aSeeds.push(L.hashStringToSeed("battleships-3-7-attempt-" + i));
  var aDeltas = {};
  for (i = 0; i < 40; i++) aDeltas[(aSeeds[i + 1] - aSeeds[i]) >>> 0] = true;
  var aDistinct = Object.keys(aDeltas).length;
  if (aDistinct < 30) failures.push("hashStringToSeed(attempt): only " + aDistinct + "/40 distinct deltas");
  var pass = failures.length === 0;
  return {
    pass: pass,
    detail: "determinism re-gen 3 idx/tier OK-count=" + (12 - failures.filter(function (f) { return f.indexOf("non-deterministic") >= 0; }).length) +
      "/12; duplicate solutions=" + dupTotal + "/400; index-seed distinct deltas=" + distinct +
      "/40, attempt-seed distinct deltas=" + aDistinct + "/40" +
      (failures.length ? "\nfailures:\n" + failures.join("\n") : "")
  };
});

// ================================================================ CHECK 7 ==

check("7. UNIQUENESS COUNTER SANITY: known 2-solution board detected", function () {
  // 3x3, two submarines, rows [1,0,1], cols [1,0,1].
  // Exactly two solutions: {(0,0),(2,2)} and {(0,2),(2,0)}.
  var puzzle = { size: 3, rowClues: [1, 0, 1], colClues: [1, 0, 1], fleet: [1, 1], givens: [] };
  var n = L.countSolutions(puzzle, 5);
  var failures = [];
  if (n !== 2) failures.push("countSolutions returned " + n + ", expected exactly 2");
  // a sound deductive solver must NOT fully solve an ambiguous puzzle,
  // and must leave all four ambiguous corners undecided
  var res = L.solve(puzzle);
  if (res.unknownLeft === 0) failures.push("solver fully solved a 2-solution puzzle (it guessed)");
  var corners = [[0, 0], [0, 2], [2, 0], [2, 2]];
  for (var i = 0; i < corners.length; i++) {
    if (res.board[corners[i][0]][corners[i][1]] !== UNKNOWN) {
      failures.push("corner (" + corners[i] + ") decided as " + res.board[corners[i][0]][corners[i][1]] + " despite ambiguity");
    }
  }
  if (res.contradiction) failures.push("contradiction on a satisfiable board");
  // and pinning one corner with a given must collapse it to exactly 1
  var pinned = { size: 3, rowClues: [1, 0, 1], colClues: [1, 0, 1], fleet: [1, 1], givens: [{ r: 0, c: 0, kind: "sub" }] };
  var n2 = L.countSolutions(pinned, 5);
  if (n2 !== 1) failures.push("pinned variant: countSolutions returned " + n2 + ", expected 1");
  return {
    pass: failures.length === 0,
    detail: "ambiguous board: count=" + n + " (want 2), solver left " + res.unknownLeft +
      " unknowns incl. all 4 corners; pinned variant count=" + n2 + " (want 1)" +
      (failures.length ? "\n" + failures.join("\n") : "")
  };
});

// ================================================================ CHECK 8 ==

check("8. HAND-CRAFTED UNITS: shaped-given implications solve to the exact known board", function () {
  var failures = [];
  var W = WATER, S = SHIP;
  // (a) mid given pinned to the top edge: vertical axis blocked by the border,
  //     so the mid MUST extend horizontally. Solution: 3-ship row 0 cols 0-2,
  //     sub at (2,0). Fleet [3,1].
  var solA = [
    [S, S, S, W],
    [W, W, W, W],
    [S, W, W, W],
    [W, W, W, W]
  ];
  var cluesA = myClues(solA);
  var pzA = { size: 4, rowClues: cluesA.rows, colClues: cluesA.cols, fleet: [3, 1], givens: [{ r: 0, c: 1, kind: "mid" }] };
  var resA = L.solve(pzA, { truth: solA });
  if (resA.truthViolations.length) failures.push("(a) truth violations: " + JSON.stringify(resA.truthViolations));
  if (resA.unknownLeft !== 0) failures.push("(a) not fully solved, " + resA.unknownLeft + " unknowns left");
  else if (!gridsEqual(resA.board, solA)) failures.push("(a) solved to the wrong board");
  if (resA.maxTierUsed !== 1) failures.push("(a) expected pure T1, used T" + resA.maxTierUsed);
  var earlyA = resA.steps.length && resA.steps[0].technique === "shape";
  if (!earlyA) failures.push("(a) first step was not the mid-shape deduction");
  // (b) end cap pointing down: inward cell must become ship.
  //     Solution: vertical 2-ship (0,0)-(1,0), sub at (3,2). Fleet [2,1].
  var solB = [
    [S, W, W, W],
    [S, W, W, W],
    [W, W, W, W],
    [W, W, S, W]
  ];
  var cluesB = myClues(solB);
  var pzB = { size: 4, rowClues: cluesB.rows, colClues: cluesB.cols, fleet: [2, 1], givens: [{ r: 0, c: 0, kind: "end", dir: "down" }] };
  var resB = L.solve(pzB, { truth: solB });
  if (resB.truthViolations.length) failures.push("(b) truth violations: " + JSON.stringify(resB.truthViolations));
  if (resB.unknownLeft !== 0) failures.push("(b) not fully solved, " + resB.unknownLeft + " unknowns left");
  else if (!gridsEqual(resB.board, solB)) failures.push("(b) solved to the wrong board");
  if (resB.board[1][0] !== S) failures.push("(b) end-cap inward cell (1,0) not deduced as ship");
  if (resB.maxTierUsed !== 1) failures.push("(b) expected pure T1, used T" + resB.maxTierUsed);
  // (c) trickiest trap: a length-2 run that is REALLY part of a length-3 ship.
  //     Give both cells of the run as plain grid facts via initialGrid; the
  //     solver must not "complete" it as the 2-ship and water its cap.
  //     Solution: 3-ship row 0 cols 0-2, 2-ship row 2 cols... build one:
  var solC = [
    [S, S, S, W, W],
    [W, W, W, W, W],
    [S, S, W, W, S],
    [W, W, W, W, W],
    [W, W, W, W, W]
  ];
  // components: 3-ship (0,0..2), 2-ship (2,0..1), sub (2,4) -> fleet [3,2,1]
  if (!myNoTouch(solC)) failures.push("(c) test board itself violates no-touch (harness bug)");
  var cluesC = myClues(solC);
  var initC = [];
  for (var r = 0; r < 5; r++) { initC.push([0, 0, 0, 0, 0]); }
  initC[0][0] = S; initC[0][1] = S; // prefix of the TRUE 3-ship, looks like a 2-ship
  var pzC = { size: 5, rowClues: cluesC.rows, colClues: cluesC.cols, fleet: [3, 2, 1], givens: [] };
  var resC = L.solve(pzC, { initialGrid: initC });
  var cmpC = countWrongDecided(resC.board, solC);
  if (cmpC.wrong !== 0) failures.push("(c) " + cmpC.wrong + " unsound deductions (completed the fake 2-ship?)");
  if (resC.board[0][2] === W) failures.push("(c) watered (0,2) — capped a run that truly extends");
  if (resC.contradiction) failures.push("(c) contradiction on a valid board");
  return {
    pass: failures.length === 0,
    detail: "(a) edge-pinned mid: solved=" + (resA.unknownLeft === 0) + " T1-only=" + (resA.maxTierUsed === 1) +
      "; (b) end-cap: solved=" + (resB.unknownLeft === 0) + " inward-ship=" + (resB.board[1][0] === S) +
      "; (c) fake-2-ship trap: wrong=" + cmpC.wrong + ", (0,2) not watered=" + (resC.board[0][2] !== W) +
      (failures.length ? "\n" + failures.join("\n") : "")
  };
});

// ================================================================ CHECK 9 ==

check("9. ROBUSTNESS: inconsistent player input (wrong initialGrid) fails clean", function () {
  // The UI hint path calls solve() with the player's grid, which may contain
  // MISTAKES. The solver must never throw an uncaught exception; on grids
  // that break a clue or the no-touch rule it must report a contradiction
  // and solved=false, never a "solved" board.
  var failures = [];
  var W = WATER, S = SHIP;
  var solA = [
    [S, S, S, W],
    [W, W, W, W],
    [S, W, W, W],
    [W, W, W, W]
  ];
  var cluesA = myClues(solA);
  var pzA = { size: 4, rowClues: cluesA.rows, colClues: cluesA.cols, fleet: [3, 1], givens: [{ r: 0, c: 1, kind: "mid" }] };
  function blank(n) { var g = []; for (var r = 0; r < n; r++) g.push(new Array(n).fill(UNKNOWN)); return g; }
  // (a) overfilled row: two ships in row 1 whose clue is 0
  var initA = blank(4); initA[1][0] = S; initA[1][1] = S;
  try {
    var ra = L.solve(pzA, { initialGrid: initA });
    if (!ra.contradiction) failures.push("(a) overfilled row: no contradiction reported");
    if (ra.solved) failures.push("(a) overfilled row: reported solved");
  } catch (e) { failures.push("(a) threw: " + e); }
  // (b) diagonal touch: player ship at (1,1) diagonally touches true sub (2,0)
  var initB = blank(4); initB[1][1] = S; initB[2][0] = S;
  try {
    var rb = L.solve(pzA, { initialGrid: initB });
    if (!rb.contradiction) failures.push("(b) diagonal touch: no contradiction reported");
    if (rb.solved) failures.push("(b) diagonal touch: reported solved");
  } catch (e) { failures.push("(b) threw: " + e); }
  // (c) wrong-but-locally-plausible cell: must at minimum return cleanly
  var initC = blank(4); initC[3][3] = S;
  try {
    var rc = L.solve(pzA, { initialGrid: initC });
    if (rc.solved && !gridsEqual(rc.board, solA)) failures.push("(c) claimed solved on a board that cannot match truth");
  } catch (e) { failures.push("(c) threw: " + e); }
  return {
    pass: failures.length === 0,
    detail: "3 inconsistent-input cases: no uncaught throws, contradictions reported where provable" +
      (failures.length ? "\n" + failures.join("\n") : "")
  };
});

// ================================================================= verdict ==

var failed = results.filter(function (r) { return !r.pass; });
var totalMs = results.reduce(function (s, r) { return s + r.ms; }, 0);
console.log("");
console.log("==================================================================");
console.log(results.length + " checks, " + failed.length + " failed, total " + totalMs + " ms");
console.log(failed.length === 0 ? "VERDICT: ALL CHECKS GREEN" : "VERDICT: RED — DO NOT SHIP");
console.log("==================================================================");
process.exit(failed.length === 0 ? 0 : 1);
