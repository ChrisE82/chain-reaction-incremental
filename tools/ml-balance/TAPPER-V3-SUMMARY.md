# Tapper v3: short summary

v3 was trained under your rules: refresh only when a tap is allowed, and up to 40 s of waiting per tap. It also has 2 s and 4 s look-ahead, so it can see balls heading into blasts that are still holding.

Training: 6 h on fixed boards (277M decisions, stopped at a plateau), then 3 h of fine-tuning on full runs. It ran unattended on the PC. The full report is `reports/tapping-lab-v3/tapping-lab.html`.

## 1. In full runs it clears about 6 more rounds than the skilled bot
300 held-out runs per row, same seeds and same shopping for every tapper:

| shopping | v3 (full-run tuned) | skilled bot | difference (95% CI) |
|---|---|---|---|
| follows the in-game hint | median 12 rounds | 9 | **+5.9** (+4.9 to +6.9) |
| default param shopper | median 18 rounds | 10 | **+5.6** (+4.9 to +6.4) |
| builder | median 8 rounds | 7.5 | +0.7 (+0.1 to +1.4) |

The old tapper (v2 rules, fine-tuned) managed +1.1 to +2.2. With the builder shopper, rounds are lost to shopping, not tapping.

## 2. On single boards it earns 3.4× what the skilled bot earns
Typical board +240% (CI +232% to +248%), better on 90% of boards. The gap grows with ball count: +67% at 6 balls, +424% at 48. The superhuman planner-lite is still about 28% better, so there is room left.

## 3. What good tapping is now
- **Refresh after a chain ends, while popped balls are still respawning.** That swaps a half-empty board for a full one. Taps right after a refresh chain 35–70% longer. Without refreshes it earns 61% less. It never refreshes before its first tap.
- **Wait for the shot.** The median wait is 3.7 s, but 27% of taps come after more than 10 s and 5% after more than 30 s. Forcing early taps costs 48%.
- **Plan the chain, as you described.** 52% of the balls it sets off moved into a blast that had already reached full size. The skilled bot gets 43% and the patient bot 27%. The superhuman planner reaches 54%, so v3 is close.
- **Aim where the balls are going.** About 0.3 balls are in the circle at the tap and about 0.9 half a second later.

## 4. Size, Hold and Speed
- Synergy grows with ball count. At 48 balls, Hold × Speed is ×12.7, Size × Speed ×6.0 and Size × Hold ×2.8.
- The best next upgrade per coin is **Speed** in 13 of 27 builds at 6 balls and in 19–20 of 27 at 24–48 balls. That is close to a single dominant choice from mid-game on.
- **Runaway:** at 48 balls, all stats at 9 earn 56M per round, against 3.8k with all at 0.

## 5. For you to decide (nothing changed)
1. **Refresh-while-respawning** is still the strongest tapping tool after the fix. Is that intended, or should a refresh also wait until the board has refilled?
2. **Speed is the near-dominant upgrade** for good tappers.
3. **Rounds are long:** good play takes 50–90 s per round.

## Limits
- The human limits are assumptions: 100 ms delay, about 1 mm of tap scatter and 40 s of patience.
- v2 in the chain-planning table was trained under the old rules and re-run under the new ones, with its own 8 s patience.
- A Spark blast drifts, so for Spark the "moved into a holding blast" count can include the blast moving onto the ball.
