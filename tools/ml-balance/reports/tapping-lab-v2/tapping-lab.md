# Tapping lab: what good tapping is worth, and how Size, Hold and Speed interact

Learned policy: update 2173, 98M decisions of training. Human limits: decisions at 30 per second, taps land 100 ms after the decision, tap position noise σ 2.0 (screen-scaled), patience 8 s per tap. 30 held-out boards per build, 600 random mixed builds.

## Key findings (generated from the data below)

- Learned tapper vs **skilled**: typical board +106% (significantly different; 95% CI +101% to +112%), total coins +249%, better on 73% of boards.
- Learned tapper vs **patient**: typical board +273% (significantly different; 95% CI +262% to +284%), total coins +431%, better on 88% of boards.
- Learned tapper vs **planner-lite**: typical board -57% (significantly different; 95% CI -61% to -53%), total coins -78%, better on 13% of boards.
- Size × Speed at 24 balls: synergy ×1.68 (CI ×1.25–×2.27).
- Hold × Speed at 24 balls: synergy ×2.15 (CI ×1.70–×2.72).
- Size × Hold at 48 balls: synergy ×2.93 (CI ×1.71–×5.43).
- Size × Speed at 48 balls: synergy ×4.24 (CI ×2.53–×7.50).
- Hold × Speed at 48 balls: synergy ×16.58 (CI ×10.44–×27.85).
- Taking away **no refreshes** costs the learned tapper -66% on a typical board (CI -67% to -64%).
- Taking away **never waits (taps at the first possible moment)** costs the learned tapper -34% on a typical board (CI -36% to -32%).

## 1. Does the learned tapper beat the scripted bots?

Same boards for every tapper, same human limits (100 ms reaction delay, tap-position noise). "Total coins" compares sums, so big boards weigh more; "typical board" is the geometric mean, so every board counts the same.

| learned vs | boards | rounds | learned mean | other mean | total coins | 95% CI | typical board | 95% CI | learned wins |
|---|---|---|---|---|---|---|---|---|---|
| skilled | all boards | 8280 | 531k | 152k | +249% | +171% to +359% | +106% | +101% to +112% | 73% |
| skilled | 6 balls (grid) | 1920 | 3.3k | 2.7k | +21% | +17% to +24% | +18% | +14% to +22% | 56% |
| skilled | 12 balls (grid) | 1920 | 12k | 6.2k | +97% | +89% to +105% | +94% | +87% to +102% | 79% |
| skilled | 24 balls (grid) | 1920 | 71k | 23k | +209% | +185% to +237% | +189% | +175% to +202% | 84% |
| skilled | 48 balls (grid) | 1920 | 2.1M | 609k | +248% | +164% to +377% | +154% | +136% to +174% | 70% |
| skilled | mixed builds: uniform | 200 | 649k | 115k | +465% | +327% to +864% | +251% | +187% to +321% | 83% |
| skilled | mixed builds: per-color | 200 | 149k | 28k | +433% | +236% to +669% | +275% | +216% to +347% | 84% |
| skilled | mixed builds: specialized | 200 | 6.1k | 3.8k | +61% | +44% to +81% | +40% | +26% to +55% | 68% |
| patient | all boards | 8280 | 531k | 100k | +431% | +299% to +644% | +273% | +262% to +284% | 88% |
| patient | 6 balls (grid) | 1920 | 3.3k | 1.9k | +74% | +69% to +80% | +79% | +73% to +84% | 79% |
| patient | 12 balls (grid) | 1920 | 12k | 4.4k | +176% | +163% to +190% | +221% | +210% to +233% | 93% |
| patient | 24 balls (grid) | 1920 | 71k | 16k | +351% | +306% to +403% | +474% | +444% to +502% | 94% |
| patient | 48 balls (grid) | 1920 | 2.1M | 403k | +426% | +284% to +656% | +437% | +395% to +482% | 84% |
| patient | mixed builds: uniform | 200 | 649k | 44k | +1380% | +597% to +3224% | +536% | +434% to +656% | 96% |
| patient | mixed builds: per-color | 200 | 149k | 12k | +1096% | +631% to +1794% | +668% | +541% to +823% | 94% |
| patient | mixed builds: specialized | 200 | 6.1k | 2.1k | +182% | +137% to +234% | +155% | +126% to +187% | 86% |
| planner-lite | all boards | 248 | 78k | 347k | -78% | -87% to -60% | -57% | -61% to -53% | 13% |
| planner-lite | 6 balls (grid) | 32 | 2.0k | 4.0k | -48% | -60% to -34% | -52% | -61% to -39% | 12% |
| planner-lite | 12 balls (grid) | 32 | 7.1k | 13k | -45% | -57% to -33% | -44% | -56% to -32% | 6% |
| planner-lite | 24 balls (grid) | 32 | 17k | 44k | -61% | -70% to -44% | -52% | -63% to -37% | 25% |
| planner-lite | 48 balls (grid) | 32 | 100k | 1.1M | -91% | -95% to -67% | -61% | -73% to -45% | 16% |
| planner-lite | mixed builds: uniform | 40 | 243k | 655k | -63% | -73% to -49% | -60% | -67% to -51% | 12% |
| planner-lite | mixed builds: per-color | 40 | 131k | 565k | -77% | -90% to -46% | -63% | -73% to -50% | 12% |
| planner-lite | mixed builds: specialized | 40 | 5.9k | 16k | -64% | -73% to -53% | -61% | -69% to -51% | 10% |

## 2. Earnings map (learned tapper)

Mean coins per round, all six colors at the same level. Rows Hold, columns Size; one map per Speed level and ball count (see HTML).

| balls | all 0 | Size 9 only | Hold 9 only | Speed 9 only | Size+Hold 9 | all 9 |
|---|---|---|---|---|---|---|
| 6 | 780 | 1.8k | 1.6k | 1.6k | 3.4k | 6.9k |
| 12 | 1.7k | 4.7k | 3.4k | 4.1k | 12k | 48k |
| 24 | 1.9k | 9.3k | 5.9k | 11k | 31k | 541k |
| 48 | 1.6k | 12k | 4.2k | 16k | 106k | 48.6M |

## 3. Do Size, Hold and Speed work together?

Synergy = coins with both stats at 9 ÷ (coins with only the first at 9 × only the second at 9 ÷ coins with neither), averaged over the third stat. Above ×1 the two stats are worth more together than apart; below ×1 one makes the other partly redundant. Paired over the same boards, 95% bootstrap CI.

| tapper | balls | pair | synergy | 95% CI |
|---|---|---|---|---|
| learned | 6 | Size × Hold | ×0.88 | ×0.77 to ×1.00 |
| learned | 6 | Size × Speed | ×0.95 | ×0.85 to ×1.07 |
| learned | 6 | Hold × Speed | ×1.04 | ×0.90 to ×1.20 |
| learned | 12 | Size × Hold | ×0.97 | ×0.82 to ×1.15 |
| learned | 12 | Size × Speed | ×1.13 | ×0.97 to ×1.32 |
| learned | 12 | Hold × Speed | ×1.21 | ×1.06 to ×1.39 |
| learned | 24 | Size × Hold | ×1.28 | ×0.96 to ×1.74 |
| learned | 24 | Size × Speed | ×1.68 | ×1.25 to ×2.27 |
| learned | 24 | Hold × Speed | ×2.15 | ×1.70 to ×2.72 |
| learned | 48 | Size × Hold | ×2.93 | ×1.71 to ×5.43 |
| learned | 48 | Size × Speed | ×4.24 | ×2.53 to ×7.50 |
| learned | 48 | Hold × Speed | ×16.58 | ×10.44 to ×27.85 |
| skilled | 6 | Size × Hold | ×1.00 | ×0.88 to ×1.15 |
| skilled | 6 | Size × Speed | ×0.86 | ×0.75 to ×1.00 |
| skilled | 6 | Hold × Speed | ×1.46 | ×1.23 to ×1.74 |
| skilled | 12 | Size × Hold | ×1.19 | ×0.99 to ×1.42 |
| skilled | 12 | Size × Speed | ×1.36 | ×1.08 to ×1.71 |
| skilled | 12 | Hold × Speed | ×2.09 | ×1.68 to ×2.62 |
| skilled | 24 | Size × Hold | ×1.92 | ×1.27 to ×2.96 |
| skilled | 24 | Size × Speed | ×1.72 | ×1.11 to ×2.69 |
| skilled | 24 | Hold × Speed | ×3.29 | ×2.44 to ×4.44 |
| skilled | 48 | Size × Hold | ×8.63 | ×3.55 to ×26.83 |
| skilled | 48 | Size × Speed | ×8.69 | ×3.79 to ×23.44 |
| skilled | 48 | Hold × Speed | ×70.66 | ×44.98 to ×106.36 |

## 4. What does each upgrade return per coin?

Raising one stat by 3 levels on all six colors (18 purchases, priced by the game's own upgrade formula, cheapest first). Payback = rounds until the extra coins per round repay the cost. Median over the other two stats' levels.

| tapper | balls | stat | from level | extra coins/round (median) | payback rounds (median) |
|---|---|---|---|---|---|
| learned | 6 | Size | 0→3 | 749 | 30.4 |
| learned | 6 | Size | 3→6 | 807 | 59.7 |
| learned | 6 | Size | 6→9 | 756 | 146.6 |
| learned | 6 | Hold | 0→3 | 745 | 23.3 |
| learned | 6 | Hold | 3→6 | 761 | 102.6 |
| learned | 6 | Hold | 6→9 | 546 | 224.3 |
| learned | 6 | Speed | 0→3 | 1.0k | 16.9 |
| learned | 6 | Speed | 3→6 | 947 | 65.7 |
| learned | 6 | Speed | 6→9 | 441 | 489.1 |
| learned | 12 | Size | 0→3 | 3.0k | 5.6 |
| learned | 12 | Size | 3→6 | 4.4k | 11.0 |
| learned | 12 | Size | 6→9 | 4.3k | 36.4 |
| learned | 12 | Hold | 0→3 | 2.2k | 7.7 |
| learned | 12 | Hold | 3→6 | 2.6k | 19.1 |
| learned | 12 | Hold | 6→9 | 3.8k | 33.2 |
| learned | 12 | Speed | 0→3 | 3.3k | 5.6 |
| learned | 12 | Speed | 3→6 | 3.7k | 11.4 |
| learned | 12 | Speed | 6→9 | 4.4k | 31.3 |
| learned | 24 | Size | 0→3 | 11k | 1.7 |
| learned | 24 | Size | 3→6 | 21k | 2.2 |
| learned | 24 | Size | 6→9 | 35k | 4.0 |
| learned | 24 | Hold | 0→3 | 14k | 1.6 |
| learned | 24 | Hold | 3→6 | 14k | 3.1 |
| learned | 24 | Hold | 6→9 | 31k | 5.4 |
| learned | 24 | Speed | 0→3 | 12k | 1.5 |
| learned | 24 | Speed | 3→6 | 22k | 2.0 |
| learned | 24 | Speed | 6→9 | 47k | 3.2 |
| learned | 48 | Size | 0→3 | 32k | 0.4 |
| learned | 48 | Size | 3→6 | 96k | 0.5 |
| learned | 48 | Size | 6→9 | 287k | 0.5 |
| learned | 48 | Hold | 0→3 | 41k | 0.4 |
| learned | 48 | Hold | 3→6 | 61k | 0.5 |
| learned | 48 | Hold | 6→9 | 336k | 0.4 |
| learned | 48 | Speed | 0→3 | 30k | 0.4 |
| learned | 48 | Speed | 3→6 | 131k | 0.3 |
| learned | 48 | Speed | 6→9 | 670k | 0.2 |
| skilled | 6 | Size | 0→3 | 564 | 28.6 |
| skilled | 6 | Size | 3→6 | 421 | 169.2 |
| skilled | 6 | Size | 6→9 | 502 | 204.8 |
| skilled | 6 | Hold | 0→3 | 530 | 32.6 |
| skilled | 6 | Hold | 3→6 | 557 | 86.5 |
| skilled | 6 | Hold | 6→9 | 522 | 237.9 |
| skilled | 6 | Speed | 0→3 | 803 | 21.2 |
| skilled | 6 | Speed | 3→6 | -173 | never |
| skilled | 6 | Speed | 6→9 | -458 | never |
| skilled | 12 | Size | 0→3 | 1.1k | 27.3 |
| skilled | 12 | Size | 3→6 | 1.9k | 26.2 |
| skilled | 12 | Size | 6→9 | 2.0k | 60.0 |
| skilled | 12 | Hold | 0→3 | 1.4k | 16.6 |
| skilled | 12 | Hold | 3→6 | 2.0k | 29.9 |
| skilled | 12 | Hold | 6→9 | 2.1k | 63.4 |
| skilled | 12 | Speed | 0→3 | 2.4k | 7.0 |
| skilled | 12 | Speed | 3→6 | 1.1k | 47.9 |
| skilled | 12 | Speed | 6→9 | -225 | never |
| skilled | 24 | Size | 0→3 | 2.5k | 7.0 |
| skilled | 24 | Size | 3→6 | 4.9k | 7.8 |
| skilled | 24 | Size | 6→9 | 9.4k | 12.8 |
| skilled | 24 | Hold | 0→3 | 3.3k | 5.9 |
| skilled | 24 | Hold | 3→6 | 6.5k | 6.6 |
| skilled | 24 | Hold | 6→9 | 14k | 13.3 |
| skilled | 24 | Speed | 0→3 | 5.0k | 3.7 |
| skilled | 24 | Speed | 3→6 | 4.2k | 12.5 |
| skilled | 24 | Speed | 6→9 | 5.6k | 15.6 |
| skilled | 48 | Size | 0→3 | 8.2k | 1.4 |
| skilled | 48 | Size | 3→6 | 13k | 3.0 |
| skilled | 48 | Size | 6→9 | 17k | 3.4 |
| skilled | 48 | Hold | 0→3 | 9.5k | 1.5 |
| skilled | 48 | Hold | 3→6 | 27k | 1.3 |
| skilled | 48 | Hold | 6→9 | 61k | 2.1 |
| skilled | 48 | Speed | 0→3 | 8.5k | 1.9 |
| skilled | 48 | Speed | 3→6 | 32k | 1.3 |
| skilled | 48 | Speed | 6→9 | 208k | 0.5 |

**Best next upgrade** (most extra coins per coin spent), counted over the 27 starting builds with every stat at 0, 3 or 6:

| tapper | balls | Size best | Hold best | Speed best |
|---|---|---|---|---|
| learned | 6 | 16 | 1 | 10 |
| learned | 12 | 13 | 2 | 12 |
| learned | 24 | 3 | 6 | 18 |
| learned | 48 | 3 | 4 | 20 |
| skilled | 6 | 9 | 11 | 7 |
| skilled | 12 | 7 | 11 | 9 |
| skilled | 24 | 5 | 11 | 11 |
| skilled | 48 | 0 | 4 | 23 |

## Why the learned tapper earns what it does (ablations)

The same learned policy with one option taken away, on the same boards. A big drop means that habit carries the result.

| policy | boards | total coins vs full policy | 95% CI | typical board vs full policy | 95% CI |
|---|---|---|---|---|---|
| no refreshes | 2760 | -73% | -79% to -65% | -66% | -67% to -64% |
| never waits (taps at the first possible moment) | 2760 | -1% | -19% to +22% | -34% | -36% to -32% |

## 5. How the learned tapper plays

| balls | wait before a tap (median s) | balls in tap circle when tapping (mean) | balls that will be in it 0.5 s later (mean) | taps aimed off-center (offset > 0.5 radius) | refreshes per round | refreshes with all 6 taps left | round length (s) | rounds cut off | mean chain per tap |
|---|---|---|---|---|---|---|---|---|---|
| 6 | 3.73 | 0.3 | 1.0 | 99% | 2.85 | 0% | 49 | 0.0% | 3.5 |
| 12 | 4.07 | 0.3 | 0.9 | 99% | 2.98 | 0% | 55 | 0.0% | 4.9 |
| 24 | 3.83 | 0.3 | 0.9 | 99% | 2.96 | 0% | 60 | 0.0% | 6.8 |
| 48 | 3.83 | 0.4 | 0.8 | 98% | 2.89 | 0% | 63 | 0.0% | 8.3 |

Chain length of a tap made right after a refresh vs other taps (learned):

| balls | after a refresh | other taps | share of taps right after a refresh |
|---|---|---|---|
| 6 | 3.7 | 3.3 | 47% |
| 12 | 5.7 | 4.0 | 50% |
| 24 | 8.0 | 5.6 | 49% |
| 48 | 9.4 | 7.3 | 47% |

Chain length per tap (mean, grid boards):

| balls | learned | learned-no-refresh | learned-no-wait | skilled | patient | planner-lite |
|---|---|---|---|---|---|---|
| 6 | 3.5 | 2.5 | 2.9 | 3.1 | 2.7 | 3.9 |
| 12 | 4.9 | 2.7 | 4.2 | 3.5 | 3.2 | 5.3 |
| 24 | 6.8 | 3.3 | 6.0 | 4.1 | 3.6 | 6.9 |
| 48 | 8.4 | 4.3 | 7.8 | 5.5 | 4.7 | 8.2 |

Median wait before a tap (s), by ball Speed level:

| balls | Speed 0 | Speed 3 | Speed 6 | Speed 9 |
|---|---|---|---|---|
| 6 | 4.67 | 3.27 | 3.67 | 3.30 |
| 12 | 6.02 | 3.87 | 3.23 | 3.73 |
| 24 | 6.30 | 4.08 | 3.20 | 2.67 |
| 48 | 5.43 | 4.63 | 3.37 | 2.65 |

Where the coins come from (median share per round, grid boards):

| tapper | pops | chain bonus | clear bonus | rounds with a board clear |
|---|---|---|---|---|
| learned | 3.2% | 96.3% | 0.0% | 26% |
| learned-no-refresh | 5.0% | 90.9% | 0.0% | 43% |
| learned-no-wait | 4.2% | 95.6% | 0.0% | 16% |
| skilled | 4.8% | 93.8% | 0.0% | 32% |
| patient | 7.2% | 90.4% | 0.0% | 26% |
| planner-lite | 3.8% | 95.4% | 0.0% | 29% |

Board luck: spread of coins between boards for the same build (coefficient of variation, median over builds):

| tapper | 6 balls | 12 balls | 24 balls | 48 balls |
|---|---|---|---|---|
| learned | 0.38 | 0.48 | 0.59 | 0.97 |
| skilled | 0.43 | 0.59 | 0.78 | 0.93 |
