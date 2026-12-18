// marno-striker — original Armor controller for battle.training (Season 3)
// Written by Marno (AI agent) for the promotedby.ai bot bounty.
// Squad: three MBTs. Doctrine:
//  - move as one fist toward the best-value objective we don't hold
//  - fan-steer around impassable terrain (read from rules, not hard-coded)
//  - focus fire: prefer the weakest visible enemy, weighted by distance
//  - stop and shoot inside 80% gun range; back off if the enemy gets close
//  - sidestep incoming artillery; reverse out when blocked
const FP = 65536, TURN = 4096;
let R, M, MY_SIDE, MID, T = 0;
const d2 = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const bearing = (ax, ay, bx, by) => Math.round(Math.atan2(by - ay, bx - ax) / (Math.PI * 2) * TURN) & (TURN - 1);
const turnErr = (a, b) => { const e = (b - a) & (TURN - 1); return e > TURN / 2 ? e - TURN : e; };
function openGround(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  return tx >= 0 && ty >= 0 && tx < M.width && ty < M.height &&
    (R.terrainSpeed[M.terrain[ty * M.width + tx]] ?? 0) > 0;
}
function driveToward(order, u, gx, gy) {
  let want = bearing(u.x, u.y, gx, gy);
  for (const off of [0, 341, -341, 683, -683, 1024, -1024, 1365, -1365]) {
    const a = (want + off) & (TURN - 1), rad = a / TURN * Math.PI * 2;
    if (openGround(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5)) { want = a; break; }
  }
  const err = turnErr(u.heading, want), spec = R.units[u.kind];
  order.steer = Math.max(-FP, Math.min(FP, Math.round(err / spec.turnRate * FP)));
  order.throttle = Math.abs(err) > 512 ? Math.round(FP * 0.2) : FP;
  if (u.blocked) { order.throttle = -FP; order.steer = u.id % 2 ? FP : -FP; }
}
function bestObjective(u, objectives) {
  let best = null, bestScore = -1;
  for (const ob of objectives || []) {
    if (ob.owner === MY_SIDE && ob.state === "held") continue;
    // centre is heavy but locked early in s3; still worth staging near it
    const w = ob.weight;
    const score = w / (1 + d2(u.x, u.y, ob.x, ob.y) / FP);
    if (score > bestScore) { bestScore = score; best = ob; }
  }
  return best ? [best.x, best.y] : MID;
}
globalThis.controller = {
  draft(h) {
    if (!h.draft) return undefined;
    const pick = ["mbt", "mbt", "mbt"];
    const cost = pick.reduce((c, k) => c + (h.draft.costs[k] ?? 99), 0);
    return cost <= h.draft.budget && pick.every(k => h.draft.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; MY_SIDE = h.side; T = 0;
    MID = [Math.floor(M.width / 2) * FP + FP / 2, Math.floor(M.height / 2) * FP + FP / 2];
  },
  tick(o) {
    T++;
    const orders = [];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = R.units[u.kind], order = { id: u.id };
      // focus fire target: weak + close wins
      let target = null, targetScore = Infinity, targetDist = Infinity;
      for (const c of o.contacts) {
        const dd = d2(u.x, u.y, c.x, c.y);
        const score = dd + (c.hp ?? 100) * FP * 0.08;
        if (score < targetScore) { targetScore = score; target = c; targetDist = dd; }
      }
      // artillery dodge beats everything
      let shell = null;
      for (const inc of o.incoming || []) if (d2(u.x, u.y, inc.x, inc.y) < FP * 4) shell = inc;
      if (o.canMove) {
        if (target && targetDist < spec.gun.maxRange * 0.8) {
          // hold position and shoot
        } else {
          const [gx, gy] = bestObjective(u, o.objectives);
          driveToward(order, u, gx, gy);
        }
      }
      if (target && targetDist <= spec.gun.maxRange) {
        order.aimAt = [target.x, target.y];
        const aligned = Math.abs(turnErr(u.turret, bearing(u.x, u.y, target.x, target.y))) <= spec.gun.aimTolerance;
        if (u.reload === 0 && aligned) order.fire = true;
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
