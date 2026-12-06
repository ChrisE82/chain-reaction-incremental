# Tapping lab: short summary

The full report is `reports/tapping-lab-v2/tapping-lab.html`; it was generated automatically, with no agent involved. One RL tapper was trained for 98M decisions (about 2 h on the PC) across random builds of 6–48 balls and Size, Hold and Speed levels 0–10. It plays under human limits: 30 decisions/s, taps land 100 ms late, about 1 mm of tap scatter, and at most 8 s of waiting per tap. It was tested on 8,280 held-out boards that it never trained on.

## 1. The learned tapper is about 2× better than the "skilled" bot

| compared with | typical board | 95% CI | learned wins on |
|---|---|---|---|
| skilled bot | **+106%** | +101% to +112% | 73% of boards |
| patient bot | +273% | +262% to +284% | 88% |
| planner-lite (superhuman: plays out every candidate tap) | −57% | −61% to −53% | 13% |

The skilled bot gets a 6-second exact preview of the future, and the learned tapper still beats it. Planner-lite shows there is still room above what the learned tapper does.

## 2. What good tapping turned out to be

- **Refresh right after a tap, never at the start of a round.** The most common pattern is tap, refresh, tap, refresh, tap, refresh, tap, tap, tap. A refresh replaces the half-empty board, where popped balls are still respawning, with a full one. Taps right after a refresh chain 12–43% longer. Taking refresh away costs **−66%**.
- **Wait for the moment.** It waits about 4 s before each tap: 5–6 s when balls are slow (Speed 0) and about 2.7 s when they are fast (Speed 9). Making it tap at the first possible moment costs **−34%**.
- **Tap where the balls are going, not where they are.** At the moment of the tap, about 0.3 balls are inside the circle. Half a second later about 0.9 are, because the circle is placed in their path.

## 3. Size, Hold and Speed

- **6–12 balls:** the three stats add up with little synergy. The best next upgrade per coin is usually Size (16 of 27 builds at 6 balls).
- **24–48 balls:** strong synergy, with **Hold × Speed** the strongest pair (×2.2 at 24 balls, ×17 at 48). The best next upgrade is **Speed** in 18–20 of 27 builds. That is close to one dominant choice on big boards.
- **The hand-coded bots misjudge Speed.** For the skilled bot, Speed above level 3 at 6 balls, or above level 6 at 12 balls, *lowers* income in the median build. For the learned tapper they are among the best. Any earlier balance conclusion about Speed that rested on the scripted bots should be rechecked.
- For the learned tapper, no Size, Hold or Speed upgrade lowered income (none with a 95% CI below zero).

## 4. Balance flags (your call; nothing was changed)

1. **Runaway on big boards.** At 48 balls, every upgrade pays for itself in under 1 round. An all-9 build earns 48.6M per round, against 1.6k at level 0. This is the same snowball Step A found.
2. **Refresh is the strongest tapping tool, and it is best used to skip respawns.** Is that intended?
3. **The best play is slow.** With about 4 s of waiting per tap, rounds take about a minute. The strongest strategy may not be the most fun one.
4. **Board luck is large.** The same build on different boards varies by 40–100% (coefficient of variation 0.4–1.0).

## 5. Limits of this result

- Training covered no relics, no special balls and no Value levels. In the earnings map, all colors share the same levels.
- The human limits (100 ms, about 1 mm of scatter, 8 s of patience) are assumptions and can be changed. Different limits can change the findings.
- The learned tapper is not optimal: planner-lite is still about 2.3× better on a typical board. Training had plateaued (about +6% on a typical board over the last quarter of training).

## Questions for you

- Are the human limits right? I'd keep them.
- Is refresh-after-tap intended?
- Next step in the plan: feed the learned tapper, or a lookup built from it, into the shopping/balance search. I recommend doing that.
