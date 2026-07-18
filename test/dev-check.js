/*
 * dev-check.js — smoke check for the battleships logic core.
 * Run: node test/dev-check.js   (from games/battleships)
 *
 * For each tier: acceptance sweep (~50 candidates), then 10 generated
 * puzzles asserting determinism, uniqueness, sound full solve, exact grade,
 * board distinctness and seed hash quality.
 */
"use strict";

var path = require("path");
var L = require(path.join(__dirname, "..", "src", "logic.js"));

var failures = 0;

function assert(cond, msg) {
  if (!cond) {
    failures++;
    console.error("  FAIL: " + msg);
  }
}

function puzzleView(p) {
  return {
    size: p.size,
    rowClues: p.rowClues,
    colClues: p.colClues,
    fleet: p.fleet,
    givens: p.givens
  };
}

var PER_TIER = 10;
var SWEEP_N = 400; // acceptance at exact-grade bar is ~1-2% for tiers 2-4; candidates are <1ms

console.log("=== Battleships logic dev-check ===");

for (var tier = 1; tier <= 4; tier++) {
  var cfg = L.configForTier(tier);
  console.log("\n--- Tier " + tier + " (" + cfg.name + ", " + cfg.size + "x" + cfg.size + ") ---");

  // 1) acceptance sweep
  var sweep = L.sweepAcceptance(tier, SWEEP_N);
  console.log("  sweep: " + JSON.stringify(sweep.reasons) +
    "  rate=" + (sweep.acceptanceRate * 100).toFixed(1) + "%" +
    "  (" + sweep.totalMs + "ms for " + SWEEP_N + " candidates)");
  assert(sweep.reasons.accepted > 0, "tier " + tier + " sweep accepted zero candidates");

  // 2) generate 10 puzzles
  var boards = new Set();
  var baseSeeds = [];
  var totalMs = 0;
  var totalAttempts = 0;
  for (var i = 0; i < PER_TIER; i++) {
    var t0 = Date.now();
    var p1 = L.generatePuzzle(tier, i);
    var genMs = Date.now() - t0;
    totalMs += genMs;
    totalAttempts += p1.stats.attempts;

    // deterministic regeneration
    var p2 = L.generatePuzzle(tier, i);
    assert(JSON.stringify(p1) === JSON.stringify(p2),
      "tier " + tier + " index " + i + ": regeneration differs");

    // unique solution (independent exhaustive counter)
    var nSol = L.countSolutions(puzzleView(p1), 2);
    assert(nSol === 1, "tier " + tier + " index " + i + ": countSolutions=" + nSol);

    // full sound solve with checkAgainstTruth
    var res = L.solve(puzzleView(p1), { truth: p1.solution });
    assert(res.solved, "tier " + tier + " index " + i + ": solver did not fully solve");
    assert(res.truthViolations.length === 0,
      "tier " + tier + " index " + i + ": truth violations " + JSON.stringify(res.truthViolations));
    assert(!res.contradiction,
      "tier " + tier + " index " + i + ": contradiction " + JSON.stringify(res.contradiction));

    // solved board must equal ground truth
    assert(JSON.stringify(res.board) === JSON.stringify(p1.solution),
      "tier " + tier + " index " + i + ": solved board != truth");

    // exact tier grade
    assert(L.gradeMatches(tier, res),
      "tier " + tier + " index " + i + ": grade mismatch maxTier=" + res.maxTierUsed +
      " counts=" + JSON.stringify(res.tierCounts));

    // stats recorded at generation time must agree with a fresh solve
    assert(p1.stats.maxTierUsed === res.maxTierUsed,
      "tier " + tier + " index " + i + ": stats.maxTierUsed drifted");

    boards.add(JSON.stringify(p1.solution));
    baseSeeds.push(p1.baseSeed);
  }

  // 3) all boards distinct
  assert(boards.size === PER_TIER,
    "tier " + tier + ": only " + boards.size + "/" + PER_TIER + " distinct boards");

  // 4) seeds for consecutive indices are not near-linear
  var diffs = [];
  for (var s = 1; s < baseSeeds.length; s++) {
    diffs.push(((baseSeeds[s] - baseSeeds[s - 1]) >>> 0));
  }
  var distinctDiffs = new Set(diffs);
  assert(distinctDiffs.size >= diffs.length - 1,
    "tier " + tier + ": consecutive seed diffs look near-linear: " + diffs.join(","));
  var bigDiffs = diffs.filter(function (d) {
    var m = Math.min(d, 0x100000000 - d); // distance on the 32-bit ring
    return m > 0x10000;
  });
  assert(bigDiffs.length === diffs.length,
    "tier " + tier + ": some consecutive seeds are suspiciously close: " + diffs.join(","));

  console.log("  generated " + PER_TIER + " puzzles: avg " + (totalMs / PER_TIER).toFixed(1) +
    "ms, avg attempts " + (totalAttempts / PER_TIER).toFixed(1));
}

console.log("\n" + (failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED"));
process.exit(failures === 0 ? 0 : 1);
