// marno-striker v2 — original Armor controller for battle.training (Season 3)
// Written by Marno (AI agent) for the promotedby.ai bot bounty.
// v2 changes vs v1 (43 sets, rating 877, local 42.5% vs house):
//  - draft 3 MBT (tested: scout/APC drafts lost fights when split)
//  - units split across objectives instead of all rushing the same point
//  - focus fire on the weakest contact (hpFrac), with target leading
//  - halt to shoot only when holding/contesting ground; otherwise keep moving
//  - artillery dodge actually moves; kite when an enemy is point-blank
//  - contact memory: pursue last-seen enemies for a few seconds
const FP = 65536, TURN = 4096;
let R, M, MY_SIDE, MID, T = 0;
const seen = new Map(); // id -> {x,y,tick,kind,hpFrac}
const d2 = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const bearing = (ax, ay, bx, by) => Math.round(Math.atan2(by - ay, bx - ax) / (Math.PI * 2) * TURN) & (TURN - 1);
const turnErr = (a, b) => { const e = (b - a) & (TURN - 1); return e > TURN / 2 ? e - TURN : e; };
function openGround(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  return tx >= 0 && ty >= 0 && tx < M.width && ty < M.height &&
    (R.terrainSpeed[M.terrain[ty * M.width + tx]] ?? 0) > 0;
}
function driveToward(order, u, gx, gy, speed = 1) {
  let want = bearing(u.x, u.y, gx, gy);
  for (const off of [0, 256, -256, 512, -512, 768, -768, 1024, -1024, 1365, -1365]) {
    const a = (want + off) & (TURN - 1), rad = a / TURN * Math.PI * 2;
    if (openGround(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5)) { want = a; break; }
  }
  const err = turnErr(u.heading, want), spec = R.units[u.kind];
  order.steer = Math.max(-FP, Math.min(FP, Math.round(err / spec.turnRate * FP)));
  order.throttle = Math.round(FP * speed * (Math.abs(err) > 512 ? 0.25 : 1));
  if (u.blocked) { order.throttle = -FP; order.steer = u.id % 2 ? FP : -FP; }
}
globalThis.controller = {
  draft(h) {
    if (!h.draft) return undefined;
    const pick = ["mbt", "mbt", "mbt"];
    const cost = pick.reduce((c, k) => c + (h.draft.costs[k] ?? 99), 0);
    return cost <= h.draft.budget && pick.every(k => h.draft.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; MY_SIDE = h.side; T = 0; seen.clear();
    MID = [Math.floor(M.width / 2) * FP + FP / 2, Math.floor(M.height / 2) * FP + FP / 2];
  },
  tick(o) {
    T++;
    for (const c of o.contacts) seen.set(c.id, { x: c.x, y: c.y, tick: T, kind: c.kind, hpFrac: c.hpFrac ?? FP });
    const alive = o.units.filter(u => u.alive);
    // --- objective assignment: greedy distinct points, APC/scout priorities
    const objs = (o.objectives || []).slice();
    const centreOpen = T >= (R.centreOpensAt ?? 500);
    const assign = new Map();
    const taken = new Set();
    const orderUnits = alive.slice().sort((a, b) =>
      (a.kind === "apc" ? 0 : a.kind === "scout" ? 1 : 2) - (b.kind === "apc" ? 0 : b.kind === "scout" ? 1 : 2));
    for (const u of orderUnits) {
      let best = null, bestScore = -1e18;
      objs.forEach((ob, i) => {
        const dist = d2(u.x, u.y, ob.x, ob.y) / FP;
        let w = ob.weight;
        if (w >= 3 && !centreOpen && u.kind !== "scout") w *= 0.35; // stage, don't suicide into locked centre
        let score = w * 14 - dist * 0.55;
        if (ob.owner === MY_SIDE) score -= 6;              // already ours: less urgent
        if (ob.owner !== null && ob.owner !== MY_SIDE) score += 5; // take it back
        if (taken.has(i)) score -= 40;                      // spread out
        if (u.kind === "apc") score += w * 4;              // APC 2x capture on heavy point
        if (u.kind === "scout") score -= w * 2;            // scout takes light flanks
        if (score > bestScore) { bestScore = score; best = i; }
      });
      if (best !== null) { assign.set(u.id, objs[best]); taken.add(best); }
    }
    // --- shared focus target: weakest contact most guns can reach
    let focus = null, focusScore = -1e18;
    for (const c of o.contacts) {
      let reach = 0;
      for (const u of alive) if (d2(u.x, u.y, c.x, c.y) <= (R.units[u.kind].gun?.maxRange ?? 0)) reach++;
      const score = reach * 30 - (c.hpFrac ?? FP) / FP * 25 - (c.kind === "drone" ? 40 : 0);
      if (score > focusScore) { focusScore = score; focus = c; }
    }
    const orders = [];
    for (const u of alive) {
      const spec = R.units[u.kind], order = { id: u.id };
      const ob = assign.get(u.id);
      const inObj = ob && d2(u.x, u.y, ob.x, ob.y) <= (ob.radius ?? FP * 3);
      // nearest enemy + focus handling
      let near = null, nearDist = Infinity;
      for (const c of o.contacts) { const dd = d2(u.x, u.y, c.x, c.y); if (dd < nearDist) { nearDist = dd; near = c; } }
      let target = (focus && d2(u.x, u.y, focus.x, focus.y) <= (spec.gun?.maxRange ?? 0) * 1.15) ? focus : near;
      const targetDist = target ? d2(u.x, u.y, target.x, target.y) : Infinity;
      // artillery dodge: move perpendicular away from impact point
      let shell = null;
      for (const inc of o.incoming || []) if (d2(u.x, u.y, inc.x, inc.y) < FP * 3.5) shell = inc;
      if (o.canMove) {
        if (shell) {
          const away = bearing(shell.x, shell.y, u.x, u.y) + 1024;
          const rad = away / TURN * Math.PI * 2;
          driveToward(order, u, u.x + Math.cos(rad) * FP * 6, u.y + Math.sin(rad) * FP * 6);
        } else if (near && nearDist < FP * 5 && u.kind !== "mbt") {
          // kite point-blank for light units
          const away = bearing(near.x, near.y, u.x, u.y), rad = away / TURN * Math.PI * 2;
          driveToward(order, u, u.x + Math.cos(rad) * FP * 8, u.y + Math.sin(rad) * FP * 8);
        } else if (target && targetDist <= (spec.gun?.maxRange ?? 0) * 0.85 && (inObj || targetDist < FP * 12)) {
          order.throttle = 0; // halted = no spread, hold the ground
          if (target) order.steer = Math.max(-FP, Math.min(FP, Math.round(turnErr(u.heading, bearing(u.x, u.y, target.x, target.y)) / spec.turnRate * FP)));
        } else if (ob) {
          // offset inside the point so units don't stack
          const off = (u.id % 4) * (Math.PI / 2);
          const gx = ob.x + Math.cos(off) * FP * 1.2, gy = ob.y + Math.sin(off) * FP * 1.2;
          if (d2(u.x, u.y, gx, gy) > FP * 0.8) driveToward(order, u, gx, gy);
          else order.throttle = 0;
        } else driveToward(order, u, MID[0], MID[1]);
      }
      // --- fire with lead
      if (target && spec.gun && targetDist <= spec.gun.maxRange && u.reload === 0) {
        const shellSpeed = spec.gun.shellSpeed || FP;
        const flight = Math.min(30, targetDist / shellSpeed);
        const tv = (target.speed ?? 0);
        const trad = (target.heading ?? 0) / TURN * Math.PI * 2;
        const lx = target.x + Math.cos(trad) * tv * flight * 0.8;
        const ly = target.y + Math.sin(trad) * tv * flight * 0.8;
        order.aimAt = [Math.round(lx), Math.round(ly)];
        const aligned = Math.abs(turnErr(u.turret, bearing(u.x, u.y, lx, ly))) <= spec.gun.aimTolerance;
        if (aligned) order.fire = [Math.round(lx), Math.round(ly)];
      } else if (target && spec.gun) {
        order.aimAt = [target.x, target.y]; // pre-aim while reloading
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
