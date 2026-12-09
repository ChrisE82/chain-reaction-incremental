# Tapping lab: what good tapping is worth, and how Size, Hold and Speed interact

Learned policy: update 6152, 277M decisions of training. Human limits: decisions at 30 per second, taps land 100 ms after the decision, tap position noise σ 2.0 (screen-scaled), patience 40 s per tap. 30 held-out boards per build, 600 random mixed builds.

## Key findings (generated from the data below)

- Learned tapper vs **skilled**: typical board +240% (significantly different; 95% CI +232% to +248%), total coins +319%, better on 90% of boards.
- Learned tapper vs **patient**: typical board +514% (significantly different; 95% CI +499% to +531%), total coins +537%, better on 97% of boards.
- Learned tapper vs **planner-lite**: typical board -28% (significantly different; 95% CI -34% to -21%), total coins -61%, better on 36% of boards.
- Hold × Speed at 24 balls: synergy ×1.75 (CI ×1.46–×2.08).
- Size × Hold at 48 balls: synergy ×2.80 (CI ×1.79–×4.76).
- Size × Speed at 48 balls: synergy ×5.98 (CI ×4.29–×8.31).
- Hold × Speed at 48 balls: synergy ×12.66 (CI ×8.28–×19.97).
- Taking away **no refreshes** costs the learned tapper -61% on a typical board (CI -63% to -60%).
- Taking away **never waits (taps at the first possible moment)** costs the learned tapper -48% on a typical board (CI -49% to -46%).
- Chain planning: 52% of the learned tapper's triggers come from balls moving into a full-size (holding) blast, vs 43% for the scripted skilled bot (section 6).

## 1. Does the learned tapper beat the scripted bots?

Same boards for every tapper, same human limits (100 ms reaction delay, tap-position noise). "Total coins" compares sums, so big boards weigh more; "typical board" is the geometric mean, so every board counts the same.

| learned vs | boards | rounds | learned mean | other mean | total coins | 95% CI | typical board | 95% CI | learned wins |
|---|---|---|---|---|---|---|---|---|---|
| skilled | all boards | 8280 | 637k | 152k | +319% | +226% to +450% | +240% | +232% to +248% | 90% |
| skilled | 6 balls (grid) | 1920 | 4.2k | 2.7k | +55% | +51% to +59% | +67% | +62% to +72% | 81% |
| skilled | 12 balls (grid) | 1920 | 17k | 6.2k | +175% | +165% to +186% | +199% | +189% to +210% | 94% |
| skilled | 24 balls (grid) | 1920 | 98k | 23k | +327% | +294% to +366% | +372% | +351% to +394% | 95% |
| skilled | 48 balls (grid) | 1920 | 2.6M | 609k | +319% | +223% to +466% | +424% | +392% to +461% | 89% |
| skilled | mixed builds: uniform | 200 | 573k | 115k | +399% | +179% to +1011% | +446% | +359% to +545% | 94% |
| skilled | mixed builds: per-color | 200 | 149k | 28k | +434% | +297% to +614% | +457% | +379% to +547% | 92% |
| skilled | mixed builds: specialized | 200 | 12k | 3.8k | +211% | +160% to +272% | +170% | +144% to +200% | 91% |
| patient | all boards | 8280 | 637k | 100k | +537% | +381% to +809% | +514% | +499% to +531% | 97% |
| patient | 6 balls (grid) | 1920 | 4.2k | 1.9k | +124% | +118% to +131% | +153% | +146% to +161% | 94% |
| patient | 12 balls (grid) | 1920 | 17k | 4.4k | +286% | +268% to +306% | +394% | +376% to +413% | 98% |
| patient | 24 balls (grid) | 1920 | 98k | 16k | +523% | +456% to +594% | +838% | +792% to +887% | 98% |
| patient | 48 balls (grid) | 1920 | 2.6M | 403k | +533% | +365% to +815% | +1008% | +932% to +1088% | 96% |
| patient | mixed builds: uniform | 200 | 573k | 44k | +1206% | +650% to +2320% | +891% | +736% to +1064% | 97% |
| patient | mixed builds: per-color | 200 | 149k | 12k | +1099% | +785% to +1497% | +1040% | +862% to +1259% | 98% |
| patient | mixed builds: specialized | 200 | 12k | 2.1k | +444% | +366% to +535% | +392% | +339% to +451% | 98% |
| planner-lite | all boards | 248 | 135k | 347k | -61% | -76% to -32% | -28% | -34% to -21% | 36% |
| planner-lite | 6 balls (grid) | 32 | 3.1k | 4.0k | -21% | -35% to -3% | -22% | -38% to -3% | 34% |
| planner-lite | 12 balls (grid) | 32 | 9.8k | 13k | -25% | -38% to -6% | -12% | -28% to +6% | 50% |
| planner-lite | 24 balls (grid) | 32 | 31k | 44k | -30% | -47% to -6% | -27% | -42% to -9% | 34% |
| planner-lite | 48 balls (grid) | 32 | 268k | 1.1M | -75% | -83% to +4% | -13% | -37% to +19% | 50% |
| planner-lite | mixed builds: uniform | 40 | 361k | 655k | -45% | -78% to -15% | -42% | -53% to -28% | 22% |
| planner-lite | mixed builds: per-color | 40 | 216k | 565k | -62% | -82% to -6% | -41% | -57% to -21% | 32% |
| planner-lite | mixed builds: specialized | 40 | 12k | 16k | -24% | -41% to -8% | -22% | -35% to -7% | 32% |

## 2. Earnings map (learned tapper)

Mean coins per round, all six colors at the same level. Rows Hold, columns Size; one map per Speed level and ball count (see HTML).

| balls | all 0 | Size 9 only | Hold 9 only | Speed 9 only | Size+Hold 9 | all 9 |
|---|---|---|---|---|---|---|
| 6 | 1.7k | 2.7k | 2.8k | 2.5k | 4.7k | 7.4k |
| 12 | 2.6k | 6.4k | 5.3k | 7.2k | 17k | 56k |
| 24 | 3.6k | 14k | 9.4k | 19k | 52k | 649k |
| 48 | 3.8k | 28k | 12k | 26k | 156k | 56.3M |

## 3. Do Size, Hold and Speed work together?

Synergy = coins with both stats at 9 ÷ (coins with only the first at 9 × only the second at 9 ÷ coins with neither), averaged over the third stat. Above ×1 the two stats are worth more together than apart; below ×1 one makes the other partly redundant. Paired over the same boards, 95% bootstrap CI.

| tapper | balls | pair | synergy | 95% CI |
|---|---|---|---|---|
| learned | 6 | Size × Hold | ×1.00 | ×0.91 to ×1.11 |
| learned | 6 | Size × Speed | ×1.08 | ×0.98 to ×1.20 |
| learned | 6 | Hold × Speed | ×0.98 | ×0.89 to ×1.09 |
| learned | 12 | Size × Hold | ×1.04 | ×0.90 to ×1.21 |
| learned | 12 | Size × Speed | ×1.02 | ×0.89 to ×1.20 |
| learned | 12 | Hold × Speed | ×1.08 | ×0.94 to ×1.25 |
| learned | 24 | Size × Hold | ×1.11 | ×0.92 to ×1.35 |
| learned | 24 | Size × Speed | ×1.47 | ×1.21 to ×1.80 |
| learned | 24 | Hold × Speed | ×1.75 | ×1.46 to ×2.08 |
| learned | 48 | Size × Hold | ×2.80 | ×1.79 to ×4.76 |
| learned | 48 | Size × Speed | ×5.98 | ×4.29 to ×8.31 |
| learned | 48 | Hold × Speed | ×12.66 | ×8.28 to ×19.97 |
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
| learned | 6 | Size | 0→3 | 918 | 17.5 |
| learned | 6 | Size | 3→6 | 716 | 85.7 |
| learned | 6 | Size | 6→9 | 663 | 241.5 |
| learned | 6 | Hold | 0→3 | 918 | 21.5 |
| learned | 6 | Hold | 3→6 | 505 | 78.7 |
| learned | 6 | Hold | 6→9 | 646 | 258.9 |
| learned | 6 | Speed | 0→3 | 1.1k | 13.6 |
| learned | 6 | Speed | 3→6 | 848 | 56.8 |
| learned | 6 | Speed | 6→9 | 97 | 2051.4 |
| learned | 12 | Size | 0→3 | 4.1k | 4.1 |
| learned | 12 | Size | 3→6 | 5.7k | 8.5 |
| learned | 12 | Size | 6→9 | 4.6k | 28.7 |
| learned | 12 | Hold | 0→3 | 4.7k | 3.6 |
| learned | 12 | Hold | 3→6 | 3.5k | 14.5 |
| learned | 12 | Hold | 6→9 | 5.0k | 28.2 |
| learned | 12 | Speed | 0→3 | 6.1k | 2.8 |
| learned | 12 | Speed | 3→6 | 5.1k | 9.5 |
| learned | 12 | Speed | 6→9 | 6.3k | 20.6 |
| learned | 24 | Size | 0→3 | 20k | 1.0 |
| learned | 24 | Size | 3→6 | 34k | 1.4 |
| learned | 24 | Size | 6→9 | 45k | 3.1 |
| learned | 24 | Hold | 0→3 | 17k | 1.1 |
| learned | 24 | Hold | 3→6 | 21k | 2.2 |
| learned | 24 | Hold | 6→9 | 44k | 3.1 |
| learned | 24 | Speed | 0→3 | 20k | 0.8 |
| learned | 24 | Speed | 3→6 | 39k | 1.2 |
| learned | 24 | Speed | 6→9 | 65k | 2.8 |
| learned | 48 | Size | 0→3 | 44k | 0.3 |
| learned | 48 | Size | 3→6 | 160k | 0.3 |
| learned | 48 | Size | 6→9 | 729k | 0.2 |
| learned | 48 | Hold | 0→3 | 50k | 0.3 |
| learned | 48 | Hold | 3→6 | 134k | 0.3 |
| learned | 48 | Hold | 6→9 | 443k | 0.3 |
| learned | 48 | Speed | 0→3 | 47k | 0.3 |
| learned | 48 | Speed | 3→6 | 191k | 0.2 |
| learned | 48 | Speed | 6→9 | 904k | 0.1 |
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
| learned | 6 | 7 | 7 | 13 |
| learned | 12 | 12 | 2 | 13 |
| learned | 24 | 5 | 3 | 19 |
| learned | 48 | 4 | 3 | 20 |
| skilled | 6 | 9 | 11 | 7 |
| skilled | 12 | 7 | 11 | 9 |
| skilled | 24 | 5 | 11 | 11 |
| skilled | 48 | 0 | 4 | 23 |

## Why the learned tapper earns what it does (ablations)

The same learned policy with one option taken away, on the same boards. A big drop means that habit carries the result.

| policy | boards | total coins vs full policy | 95% CI | typical board vs full policy | 95% CI |
|---|---|---|---|---|---|
| no refreshes | 2760 | -82% | -86% to -75% | -61% | -63% to -60% |
| never waits (taps at the first possible moment) | 2760 | -19% | -34% to +1% | -48% | -49% to -46% |

## 5. How the learned tapper plays

| balls | wait before a tap (median s) | balls in tap circle when tapping (mean) | balls that will be in it 0.5 s later (mean) | taps aimed off-center (offset > 0.5 radius) | refreshes per round | refreshes with all 6 taps left | round length (s) | rounds cut off | mean chain per tap |
|---|---|---|---|---|---|---|---|---|---|
| 6 | 1.80 | 0.3 | 0.9 | 99% | 2.67 | 0% | 48 | 0.0% | 3.8 |
| 12 | 4.13 | 0.3 | 0.9 | 99% | 2.94 | 0% | 68 | 0.0% | 5.7 |
| 24 | 5.87 | 0.5 | 0.9 | 99% | 3.00 | 0% | 89 | 0.0% | 7.8 |
| 48 | 4.87 | 0.7 | 0.8 | 97% | 2.98 | 0% | 89 | 0.0% | 10.1 |

Chain length of a tap made right after a refresh vs other taps (learned):

| balls | after a refresh | other taps | share of taps right after a refresh |
|---|---|---|---|
| 6 | 4.5 | 3.3 | 41% |
| 12 | 6.9 | 4.5 | 49% |
| 24 | 9.9 | 5.8 | 50% |
| 48 | 12.2 | 8.0 | 50% |

Chain length per tap (mean, grid boards):

| balls | learned | learned-no-refresh | learned-no-wait | skilled | patient | planner-lite |
|---|---|---|---|---|---|---|
| 6 | 3.7 | 3.1 | 3.0 | 3.1 | 2.7 | 3.9 |
| 12 | 5.7 | 3.9 | 4.4 | 3.5 | 3.2 | 5.3 |
| 24 | 7.8 | 4.3 | 6.4 | 4.1 | 3.6 | 6.9 |
| 48 | 10.2 | 5.2 | 8.5 | 5.5 | 4.7 | 8.2 |

Median wait before a tap (s), by ball Speed level:

| balls | Speed 0 | Speed 3 | Speed 6 | Speed 9 |
|---|---|---|---|---|
| 6 | 3.70 | 1.83 | 1.53 | 1.13 |
| 12 | 8.53 | 4.97 | 3.37 | 2.27 |
| 24 | 10.60 | 6.60 | 4.93 | 3.30 |
| 48 | 9.78 | 4.73 | 3.42 | 2.40 |

Where the coins come from (median share per round, grid boards):

| tapper | pops | chain bonus | clear bonus | rounds with a board clear |
|---|---|---|---|---|
| learned | 2.3% | 96.5% | 0.0% | 43% |
| learned-no-refresh | 3.7% | 91.2% | 5.7% | 59% |
| learned-no-wait | 3.5% | 95.8% | 0.0% | 29% |
| skilled | 4.8% | 93.8% | 0.0% | 32% |
| patient | 7.2% | 90.4% | 0.0% | 26% |
| planner-lite | 3.8% | 95.4% | 0.0% | 29% |

Board luck: spread of coins between boards for the same build (coefficient of variation, median over builds):

| tapper | 6 balls | 12 balls | 24 balls | 48 balls |
|---|---|---|---|---|
| learned | 0.32 | 0.43 | 0.52 | 0.77 |
| skilled | 0.43 | 0.59 | 0.78 | 0.93 |

## 6. Chain planning: do balls drift into blasts that are already holding?

Every ball set off in a chain is counted by what hit it: a blast that was still growing (the ball was already close) or a blast that had reached full size and was holding (the ball moved into it). A high holding share means the chain was set up so balls travel into holds, the way a planning human plays. Grid boards; share of all triggers.

| tapper | 6 balls | 12 balls | 24 balls | 48 balls | all | of ball-blast triggers only |
|---|---|---|---|---|---|---|
| learned | 44% | 49% | 53% | 56% | 52% | 62% |
| skilled | 36% | 41% | 44% | 47% | 43% | 56% |
| patient | 21% | 24% | 28% | 33% | 27% | 56% |
| planner-lite | 48% | 52% | 54% | 57% | 54% | 68% |
| tap-v2 (8 s patience) | 42% | 48% | 54% | 57% | 52% | 62% |
