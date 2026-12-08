// nock-and-lamp — battle.training Armor controller (Season 2 ladder + Season 3 cup)
// Original controller built for the promotedby.ai battle.training bot bounty.
// Ideas: Dijkstra distance fields from every objective (terrain-speed cost +
// clearance penalty, 4-connected corners), role assignment per objective,
// squad focus-fire with target leading, front-armor facing, halt-to-shoot for
// zero dispersion, friendly-fire lane checks, contact memory, kiting scouts,
// artillery-warning dodges, and score-aware late-game play.

const FP = 65536;
const FULL = 4096;

let rules, map, side, W, H;
let fields = [];        // {x,y,weight,dist:Float32Array} per objective
let spawnField = null;  // distance field back to own spawn
let mySpawn = [0, 0], enemySpawn = [0, 0];
let memory = new Map(); // contact id -> {x,y,vx,vy,kind,hpFrac,seen}
let tickNow = 0;
let stuck = new Map();  // unit id -> {until, dir}

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tileAt(x, y) { return [Math.floor(x / FP), Math.floor(y / FP)]; }
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return (rules.terrainSpeed[map.terrain[ty * W + tx]] ?? 0) > 0;
}
function passable(x, y) { const [tx, ty] = tileAt(x, y); return passableTile(tx, ty); }

// Dijkstra over tiles; cost = 1/terrainSpeed, plus a clearance penalty for
// tiles hugging impassable terrain so hulls do not scrape building corners.
// 4-connected only (corner rule), typed arrays, shared precomputed costs.
let passArr = null, costArr = null;
function precomputeTiles() {
  passArr = new Uint8Array(W * H);
  costArr = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const sp = (rules.terrainSpeed[map.terrain[i]] ?? 0) / FP; // Q16.16 speed factor
    passArr[i] = sp > 0 ? 1 : 0;
    costArr[i] = 1 / Math.max(0.2, sp || 1);
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!passArr[i]) continue;
    let tight = 0;
    if (x + 1 >= W || !passArr[i + 1]) tight++;
    if (x === 0 || !passArr[i - 1]) tight++;
    if (y + 1 >= H || !passArr[i + W]) tight++;
    if (y === 0 || !passArr[i - W]) tight++;
    costArr[i] += tight * 0.55;
  }
}
function makeField(gx, gy) {
  const distArr = new Float64Array(W * H).fill(Infinity);
  const heap = [];
  const heapD = [];
  let hn = 0;
  const start = gy * W + gx;
  distArr[start] = 0;
  heap[hn] = start; heapD[hn] = 0; hn++;
  while (hn > 0) {
    hn--;
    const i = heap[0], d = heapD[0];
    if (hn > 0) {
      heap[0] = heap[hn]; heapD[0] = heapD[hn];
      let c = 0;
      for (;;) {
        let l = c * 2 + 1, r = l + 1, m = c;
        if (l < hn && heapD[l] < heapD[m]) m = l;
        if (r < hn && heapD[r] < heapD[m]) m = r;
        if (m === c) break;
        const ti = heap[m]; heap[m] = heap[c]; heap[c] = ti;
        const td = heapD[m]; heapD[m] = heapD[c]; heapD[c] = td;
        c = m;
      }
    }
    if (d > distArr[i]) continue;
    const x = i % W, y = (i / W) | 0;
    // four neighbours, unrolled
    if (x + 1 < W && passArr[i + 1]) { const nd = d + costArr[i + 1]; if (nd < distArr[i + 1]) { distArr[i + 1] = nd; let c = hn++; heap[c] = i + 1; heapD[c] = nd; while (c > 0) { const p = (c - 1) >> 1; if (heapD[p] <= heapD[c]) break; const ti = heap[p]; heap[p] = heap[c]; heap[c] = ti; const td = heapD[p]; heapD[p] = heapD[c]; heapD[c] = td; c = p; } } }
    if (x > 0 && passArr[i - 1]) { const nd = d + costArr[i - 1]; if (nd < distArr[i - 1]) { distArr[i - 1] = nd; let c = hn++; heap[c] = i - 1; heapD[c] = nd; while (c > 0) { const p = (c - 1) >> 1; if (heapD[p] <= heapD[c]) break; const ti = heap[p]; heap[p] = heap[c]; heap[c] = ti; const td = heapD[p]; heapD[p] = heapD[c]; heapD[c] = td; c = p; } } }
    if (y + 1 < H && passArr[i + W]) { const nd = d + costArr[i + W]; if (nd < distArr[i + W]) { distArr[i + W] = nd; let c = hn++; heap[c] = i + W; heapD[c] = nd; while (c > 0) { const p = (c - 1) >> 1; if (heapD[p] <= heapD[c]) break; const ti = heap[p]; heap[p] = heap[c]; heap[c] = ti; const td = heapD[p]; heapD[p] = heapD[c]; heapD[c] = td; c = p; } } }
    if (y > 0 && passArr[i - W]) { const nd = d + costArr[i - W]; if (nd < distArr[i - W]) { distArr[i - W] = nd; let c = hn++; heap[c] = i - W; heapD[c] = nd; while (c > 0) { const p = (c - 1) >> 1; if (heapD[p] <= heapD[c]) break; const ti = heap[p]; heap[p] = heap[c]; heap[c] = ti; const td = heapD[p]; heapD[p] = heapD[c]; heapD[c] = td; c = p; } } }
  }
  return distArr;
}

// One step down a distance field from (x,y); returns a point to steer at.
function fieldStep(field, x, y) {
  const [tx, ty] = tileAt(x, y);
  let best = field[ty * W + tx], bx = tx, by = ty;
  for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const nx = tx + dx, ny = ty + dy;
    if (!passableTile(nx, ny)) continue;
    const v = field[ny * W + nx];
    if (v < best) { best = v; bx = nx; by = ny; }
  }
  if (bx === tx && by === ty) return null;
  return [bx * FP + FP / 2, by * FP + FP / 2];
}

function steerToward(order, u, gx, gy, spec, throttleScale = 1) {
  const want = angleTo(u.x, u.y, gx, gy);
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  const ad = Math.abs(d);
  order.throttle = Math.round(FP * throttleScale * (ad > 900 ? 0.15 : ad > 450 ? 0.55 : 1));
  return d;
}

// Direct steering with obstacle fan-out (used for short combat moves).
function steerDirect(order, u, gx, gy, spec, scale = 1) {
  let want = angleTo(u.x, u.y, gx, gy);
  const offsets = [0, 256, -256, 512, -512, 853, -853, 1280, -1280];
  for (const off of offsets) {
    const a = (want + off) & (FULL - 1);
    const rad = (a / FULL) * 2 * Math.PI;
    if (passable(u.x + Math.cos(rad) * FP * 1.6, u.y + Math.sin(rad) * FP * 1.6) &&
        passable(u.x + Math.cos(rad) * FP * 0.8, u.y + Math.sin(rad) * FP * 0.8)) { want = a; break; }
  }
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  const ad = Math.abs(d);
  order.throttle = Math.round(FP * scale * (ad > 900 ? 0.15 : ad > 450 ? 0.55 : 1));
}

function segPointDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  return dist(px, py, ax + t * dx, ay + t * dy);
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "mbt", "scout", "scout"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    W = map.width; H = map.height;
    memory = new Map(); stuck = new Map(); tickNow = 0;
    const sp = map.spawns || [[8, 8], [W - 9, H - 9]];
    mySpawn = [sp[side][0] * FP + FP / 2, sp[side][1] * FP + FP / 2];
    enemySpawn = [sp[1 - side][0] * FP + FP / 2, sp[1 - side][1] * FP + FP / 2];
    precomputeTiles();
    fields = (h.objectives || []).map(o => {
      const [tx, ty] = tileAt(o.x, o.y);
      // objective centre may sit on impassable tile (monument): use nearest passable
      let gx = tx, gy = ty;
      if (!passableTile(gx, gy)) {
        outer: for (let r = 1; r < 8; r++)
          for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
            if (passableTile(tx + dx, ty + dy)) { gx = tx + dx; gy = ty + dy; break outer; }
      }
      return { x: o.x, y: o.y, radius: o.radius, weight: o.weight, dist: makeField(gx, gy) };
    });
    spawnField = null;
  },

  tick(o) {
    tickNow = o.tick;
    const alive = o.units.filter(u => u.alive);
    const centreOpens = rules.centreOpensAt ?? 0;

    // --- contact memory with velocity ---
    const seenNow = new Set();
    for (const c of o.contacts) {
      seenNow.add(c.id);
      const rad = (c.heading / FULL) * 2 * Math.PI;
      const vx = Math.cos(rad) * c.speed, vy = Math.sin(rad) * c.speed;
      const old = memory.get(c.id);
      memory.set(c.id, { id: c.id, x: c.x, y: c.y, vx, vy, kind: c.kind, hpFrac: c.hpFrac, seen: o.tick,
                         px: old ? old.x : c.x, py: old ? old.y : c.y, pt: old ? old.seen : o.tick });
    }
    for (const [id, m] of memory) if (o.tick - m.seen > 300) memory.delete(id);

    // --- squad focus target: weakest reachable contact, drones only for AA kinds ---
    const contacts = o.contacts;
    function pickTarget(u, spec) {
      let best = null, bs = Infinity;
      for (const c of contacts) {
        if (c.kind === "drone" && !(spec.gun && spec.gun.antiAir)) continue;
        const d = dist(u.x, u.y, c.x, c.y) / FP;
        const estHp = (c.hpFrac / FP) * (rules.units[c.kind]?.maxHp ?? 100);
        // finish kills first, then close targets; artillery/missile prefer clusters handled below
        const s = estHp * 1.6 + d * 2.2;
        if (s < bs) { bs = s; best = c; }
      }
      return best;
    }

    // --- objective assignment ---
    // Rank objectives: weight first; centre (heaviest, near middle) only after it opens.
    const objs = o.objectives.map((ob, i) => ({ ...ob, i, f: fields[i] }));
    const midX = W * FP / 2, midY = H * FP / 2;
    for (const ob of objs) ob.isCentre = dist(ob.x, ob.y, midX, midY) < 14 * FP;
    const open = objs.filter(ob => !(ob.isCentre && o.tick < centreOpens));
    const ranked = [...open].sort((a, b) => b.weight - a.weight);
    const scoreDiff = o.score[side] - o.score[1 - side];
    const late = o.tick > (rules.maxTicks ?? 4800) - 900;

    // assign: strongest units to heaviest objective; keep 1 unit on second objective
    const fighters = [...alive].sort((a, b) =>
      (rules.units[b.kind].maxHp) - (rules.units[a.kind].maxHp));
    const assignment = new Map();
    if (ranked.length) {
      fighters.forEach((u, idx) => {
        let ob;
        if (ranked.length === 1) ob = ranked[0];
        else if (idx === fighters.length - 1 && fighters.length >= 3) ob = ranked[1];
        else if (idx === 2 && ranked.length >= 3 && fighters.length >= 4) ob = ranked[2];
        else ob = ranked[0];
        assignment.set(u.id, ob);
      });
    }

    const orders = [];
    for (const u of alive) {
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const target = pickTarget(u, spec);
      const tDist = target ? dist(u.x, u.y, target.x, target.y) : Infinity;
      const gun = spec.gun || {};
      const range = gun.maxRange || 0;
      const hpFrac = u.hp / u.maxHp;

      // remembered enemy near assigned objective (for pre-aim / push decisions)
      let memNear = null;
      for (const m of memory.values()) {
        if (o.tick - m.seen > 160) continue;
        const d = dist(u.x, u.y, m.x, m.y);
        if (!memNear || d < memNear.d) memNear = { ...m, d };
      }

      // --- decide goal ---
      let goal = null, goalField = null, holdPos = null;
      const ob = assignment.get(u.id);
      if (ob) {
        // slot inside objective, offset toward enemy spawn so guns face the approach
        const ang = Math.atan2(enemySpawn[1] - ob.y, enemySpawn[0] - ob.x);
        const idx = alive.indexOf(u);
        const spread = (idx - (alive.length - 1) / 2) * 0.55;
        const r = Math.max(0, (ob.radius || 4 * FP) * 0.55);
        holdPos = [ob.x + Math.cos(ang + spread) * r, ob.y + Math.sin(ang + spread) * r];
        if (!passable(holdPos[0], holdPos[1])) holdPos = [ob.x, ob.y];
        goal = holdPos; goalField = ob.f;
      }

      const inCombat = target && tDist < range * 1.25;
      const preferred = range * (u.kind === "scout" ? 0.72 : 0.78);

      // retreat: fragile units fall back when hurt and pressed
      let retreating = false;
      if (hpFrac < 0.32 && target && tDist < range * 0.9 && u.kind !== "mbt" && u.kind !== "apc") retreating = true;
      if (hpFrac < 0.18 && target && tDist < range * 0.7) retreating = true;

      if (o.canMove) {
        if (retreating) {
          steerDirect(order, u, mySpawn[0], mySpawn[1], spec);
        } else if (target && tDist < range * 1.15 && !(late && scoreDiff > 0 && ob && ob.owner === side)) {
          // combat movement: close to preferred range, back off if too close (scout/artillery)
          if (u.kind === "artillery" || u.kind === "missile") {
            if (tDist < (gun.minRange || 0) * 1.4) steerDirect(order, u, u.x * 2 - target.x, u.y * 2 - target.y, spec);
            else order.throttle = 0;
          } else if (tDist > preferred) {
            // approach: field descent if target is near our objective, else direct
            steerDirect(order, u, target.x, target.y, spec);
          } else if (tDist < preferred * 0.45 && u.kind === "scout") {
            steerDirect(order, u, u.x * 2 - target.x, u.y * 2 - target.y, spec, 0.8);
          } else {
            // in the pocket: halt for zero dispersion when gun ready, else slow creep + face target
            const face = angleTo(u.x, u.y, target.x, target.y);
            const fd = angDiff(u.heading, face);
            order.steer = Math.max(-FP, Math.min(FP, Math.round((fd / spec.turnRate) * FP)));
            order.throttle = (u.reload === 0 && tDist <= range) ? 0 : Math.round(FP * 0.25);
            if (Math.abs(fd) > 700) order.throttle = Math.round(FP * 0.3);
          }
        } else if (goal) {
          const gd = dist(u.x, u.y, goal[0], goal[1]);
          if (gd < 1.6 * FP) {
            // arrived: face enemy spawn / remembered contact, hold
            const look = memNear && memNear.d < 45 * FP ? [memNear.x, memNear.y] : enemySpawn;
            const face = angleTo(u.x, u.y, look[0], look[1]);
            const fd = angDiff(u.heading, face);
            order.steer = Math.max(-FP, Math.min(FP, Math.round((fd / spec.turnRate) * FP)));
            order.throttle = 0;
          } else if (goalField && gd > 3 * FP) {
            const step = fieldStep(goalField.dist, u.x, u.y);
            if (step) steerToward(order, u, step[0], step[1], spec);
            else steerDirect(order, u, goal[0], goal[1], spec);
          } else {
            steerDirect(order, u, goal[0], goal[1], spec, gd < 4 * FP ? 0.6 : 1);
          }
        }

        // separation from friendlies (avoid deadlock / splash clumps)
        for (const f of alive) {
          if (f.id === u.id) continue;
          const d = dist(u.x, u.y, f.x, f.y);
          if (d < 2.6 * FP && d > 0) {
            const away = angleTo(f.x, f.y, u.x, u.y);
            const dd = angDiff(u.heading, away);
            if (Math.abs(dd) < 1024) order.steer = Math.max(-FP, Math.min(FP, Math.round((order.steer || 0) + (dd >= 0 ? FP / 2 : -FP / 2))));
          }
        }

        // dodge incoming artillery
        for (const inc of o.incoming || []) {
          if (dist(u.x, u.y, inc.x, inc.y) < 4.5 * FP) {
            const away = angleTo(inc.x, inc.y, u.x, u.y) + 1024;
            const gx = u.x + Math.cos(away / FULL * 2 * Math.PI) * 6 * FP;
            const gy = u.y + Math.sin(away / FULL * 2 * Math.PI) * 6 * FP;
            steerDirect(order, u, gx, gy, spec);
            break;
          }
        }

        // blocked recovery: reverse out, then detour sideways for a while
        if (u.blocked) {
          const prev = stuck.get(u.id);
          const dir = prev && o.tick - prev.at < 200 ? -prev.dir : 1;
          stuck.set(u.id, { until: o.tick + 45, dir, at: o.tick });
          order.throttle = -FP;
          order.steer = dir * FP;
        } else {
          const st = stuck.get(u.id);
          if (st && o.tick < st.until && order.throttle > 0) {
            order.steer = Math.max(-FP, Math.min(FP, Math.round((order.steer || 0) + st.dir * FP * 0.8)));
          }
        }
      }

      // --- weapons ---
      if (target) {
        // lead the target by shell flight time
        const m = memory.get(target.id);
        let vx = m ? m.vx : 0, vy = m ? m.vy : 0;
        if (m && m.pt < o.tick && o.tick - m.pt <= 10) {
          vx = (m.x - m.px) / (o.tick - m.pt);
          vy = (m.y - m.py) / (o.tick - m.pt);
        }
        const shellSpeed = gun.shellSpeed || FP * 2;
        const flight = tDist / Math.max(1, shellSpeed);
        const aimX = Math.round(target.x + vx * flight);
        const aimY = Math.round(target.y + vy * flight);

        if (gun.mode === "none") {
          if (spec.secondary && u.reload2 === 0 && tDist <= spec.secondary.maxRange) order.fire = true;
        } else if (gun.mode === "direct") {
          order.aimAt = [aimX, aimY];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, aimX, aimY))) <= gun.aimTolerance;
          // friendly-fire lane check (Season 3): do not shoot through a friendly hull
          let laneClear = true;
          if (rules.friendlyFire) {
            for (const f of alive) {
              if (f.id === u.id || f.kind === "drone") continue;
              if (dist(u.x, u.y, f.x, f.y) < tDist && segPointDist(f.x, f.y, u.x, u.y, target.x, target.y) < 1.35 * FP) { laneClear = false; break; }
            }
          }
          const ammoOk = u.ammo !== 0;
          if (u.reload === 0 && aimed && tDist <= range && laneClear && ammoOk) order.fire = [aimX, aimY];
        } else if (gun.mode === "indirect") {
          if (u.reload === 0 && tDist >= gun.minRange && tDist <= range && u.ammo !== 0) {
            const lead = 40 + tDist / FP * 1; // ~2s + 0.05s/tile at 20Hz
            order.fire = [Math.round(target.x + vx * lead), Math.round(target.y + vy * lead)];
          }
        } else if (gun.mode === "lock") {
          order.target = target.id;
          if (u.reload === 0 && u.lockTarget === target.id && (u.lockTicks || 0) >= (gun.lockTicks || 40) &&
              tDist >= (gun.minRange || 0) && tDist <= range && u.ammo !== 0) order.fire = true;
        }
      } else if (memNear && o.tick - memNear.seen <= 100 && (gun.mode === "direct")) {
        // pre-aim turret at last known contact
        order.aimAt = [Math.round(memNear.x), Math.round(memNear.y)];
      }

      // engineer abilities
      if (u.kind === "engineer" && u.charges) {
        if (u.charges.smoke > 0 && hpFrac < 0.55 && target && tDist < range) order.ability = "smoke";
        else if (u.charges.mine > 0 && ob && dist(u.x, u.y, ob.x, ob.y) < (ob.radius || 4 * FP) && o.tick > 600 && !target) order.ability = "mine";
      }

      orders.push(order);
    }
    return { units: orders };
  },
};
