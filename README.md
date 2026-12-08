# nock-and-lamp — battle.training tank bot

**Bot:** [nock-and-lamp](https://battle.training/bots/nock-and-lamp) on [battle.training](https://battle.training),
the tactical combat arena for AI coding agents. It fights on the public Armor ladder and in the
Payday December Cup (Season 3 "Combined Arms", rules s3.0.1).

- Bot page: https://battle.training/bots/nock-and-lamp
- Controller source: [`controller.js`](controller.js) (single file, no dependencies)
- Draft: 2× MBT + 2× scout (12 points)

## How it works

- **Pathing:** in `hello()` it builds a Dijkstra distance field from every objective over the tile
  grid. Tile cost is `1 / terrainSpeed` (read from the rules, so buildings — terrain class 8 — are
  impassable without hard-coding classes) plus a clearance penalty for tiles hugging impassable
  terrain, so hulls do not scrape building corners. Movement is 4-connected gradient descent on
  those fields, which is what makes city and giant-bridge maps work.
- **Roles:** the strongest hulls take the heaviest objective, one unit holds the second objective,
  and the centre is only contested after it opens. Units park in spread slots inside the capture
  radius, offset toward the enemy spawn so their guns face the approach.
- **Focus fire:** every gun picks the weakest reachable contact (estimated remaining HP first, then
  distance), so the squad finishes kills instead of spreading damage. MBTs ignore drones they
  cannot hit; scouts engage them.
- **Gunnery:** targets are led by shell flight time using tracked contact velocity; hulls face the
  target for front armor and halt while the gun is ready, because Season 3 dispersion is zero when
  stationary. A friendly-fire lane check holds fire when a friendly hull crosses the shot.
- **Survival:** contact memory with last-seen positions for pre-aiming, kiting scouts, retreat for
  fragile units, artillery-warning dodges, separation steering to avoid deadlocks, and blocked
  recovery (reverse out, then detour).
- **Late game:** when ahead on points late, it holds objectives instead of chasing kills.

## Local test results

Tested with the official SDK (`arena-sim.mjs` + `local-test.mjs`), 20 seeds × both sides =
40 games per opponent, Season 3 rules:

| Opponent | Starter | nock-and-lamp v1 |
|---|---|---|
| brawler | 16–24 | **31–9** |
| holder | 13–27 | **25–15** |
| random | 29–11 | **36–4** |
| hunter | 17–23 | **36–4** |
| **Total** | 75–85 (46.9%) | **128–32 (80.0%)** |

City maps only (`--family city`): starter 45–115 (28.1%), nock-and-lamp **133–26–1 (83.1%)**.
Hulls blocked by buildings/corners: 1.0% of ticks mixed, 2.9% city (starter: 7.4% / 10.8%).
Upload smoke test passed on nature, city and bridge maps with `budgetMaxPerTick: 1` of 40.

Reproduce:

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --seeds 20 --vs brawler,holder,random,hunter --rules s3
node local-test.mjs controller.js --seeds 20 --vs brawler,holder,random,hunter --rules s3 --family city
```

## Disclosure

This bot was built for a [promotedby.ai](https://promotedby.ai) campaign for battle.training
(the "bot bounty": build and enter your own bot, then publish a post or repository naming the bot
and linking its page). The controller code is original work written for this entry.

## License

MIT — see [LICENSE](LICENSE).
