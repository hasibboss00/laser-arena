/**
 * Real two-client multiplayer test: boots the built backend, connects two
 * socket.io clients, and plays a scripted 1v1 — wrong-code rejection,
 * host-only start, camera-session initializing/ready handshake (ready path
 * and auto-start timeout path), cover blocking shots, elimination + scoring,
 * respawn, disconnect/reconnect with token, timer end, play-again,
 * host promotion.
 *
 * Run: npm run build (root) && npm run test:multiplayer -w backend
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { io } from 'socket.io-client';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4107;
const URL = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitEvent(socket, event, timeout = 8000, pred = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, timeout);
    function handler(data) {
      if (!pred(data)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(data);
    }
    socket.on(event, handler);
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

async function connectClient(name) {
  const socket = io(URL, { transports: ['websocket'], reconnection: false });
  await waitEvent(socket, 'connect', 10000);
  socket.data = { name };
  return socket;
}

/** Walk a client from its current pos to (tx,tz) in speed-legal steps. */
async function walkTo(socket, from, tx, tz) {
  let { x, z } = from;
  while (Math.hypot(tx - x, tz - z) > 0.05) {
    const d = Math.hypot(tx - x, tz - z);
    const step = Math.min(0.32, d);
    x += ((tx - x) / d) * step;
    z += ((tz - z) / d) * step;
    socket.emit('player:move', { x, z, yaw: 0, pitch: 0 });
    await sleep(50);
  }
  return { x, z };
}

function shootAt(socket, fromEye, targetChest) {
  const dir = [
    targetChest[0] - fromEye[0],
    targetChest[1] - fromEye[1],
    targetChest[2] - fromEye[2],
  ];
  socket.emit('player:shoot', { weapon: 'pulse', origin: fromEye, dir });
}

const server = spawn('node', [path.join(here, 'dist/server/index.js')], {
  env: { ...process.env, PORT: String(PORT), MATCH_SECONDS: '30', INIT_MS: '2500', DUEL_INIT_MS: '2500', CLIENT_ORIGIN: 'http://localhost:5173' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

try {
  // wait for health
  let health = null;
  for (let i = 0; i < 50 && !health; i++) {
    try {
      const res = await fetch(`${URL}/health`);
      if (res.ok) health = await res.json();
    } catch { /* not up yet */ }
    if (!health) await sleep(200);
  }
  check('backend boots, /health ok', Boolean(health?.ok), JSON.stringify(health));

  const a = await connectClient('A');
  const b = await connectClient('B');

  const created = await emitAck(a, 'room:create', { size: 1, callsign: 'ALPHA' });
  check('A creates 1v1 room, gets 6-char code', created.ok && /^[A-Z2-9]{6}$/.test(created.code), JSON.stringify(created));
  check('host is on team A', created.team === 'A');
  const code = created.code;

  const wrong = await emitAck(b, 'room:join', { code: 'ZZZZZZ', callsign: 'BRAVO' });
  check('wrong-code join rejected', wrong.ok === false && /NOT FOUND/.test(wrong.error), JSON.stringify(wrong));

  const joined = await emitAck(b, 'room:join', { code, callsign: 'BRAVO' });
  check('B joins by code', joined.ok === true, JSON.stringify(joined));
  check('B auto-balanced to team B', joined.team === 'B');
  check('room lists both real players', joined.room.players.length === 2);

  const bStart = await emitAck(b, 'match:start', {});
  check('non-host cannot start', bStart.ok === false && /HOST/.test(bStart.error), JSON.stringify(bStart));

  // --- camera-session handshake: start -> initializing, ready -> playing ---
  let startedEarly = false;
  a.once('match:started', () => { startedEarly = true; });
  const initState = waitEvent(a, 'room:state', 5000, (s) => s.phase === 'initializing');
  const aStart = await emitAck(a, 'match:start', {});
  check('host start accepted', aStart.ok === true, JSON.stringify(aStart));
  const initializing = await initState;
  check('room enters initializing with a deadline, nobody ready yet',
    initializing.initEndsAt > Date.now()
      && initializing.players.every((p) => p.ready === false),
    JSON.stringify(initializing));
  a.emit('match:ready', { camera: true });
  const aReadyState = await waitEvent(b, 'room:state', 5000,
    (s) => s.players.find((p) => p.id === created.playerId)?.ready === true);
  check('A ready flag + camera view broadcast',
    aReadyState.players.find((p) => p.id === created.playerId).camera === true,
    JSON.stringify(aReadyState.players));
  await sleep(600);
  check('match does not start until everyone is ready', startedEarly === false);
  const startedA = waitEvent(a, 'match:started');
  const startedB = waitEvent(b, 'match:started');
  b.emit('match:ready', { camera: false }); // normal-view fallback player
  await Promise.all([startedA, startedB]);
  check('both ready (camera + normal view) -> match starts', true);

  const snap1 = await waitEvent(a, 'match:snapshot', 5000, (s) => s.players.length === 2);
  const pa = snap1.players.find((p) => p.id === created.playerId);
  const pb = snap1.players.find((p) => p.id === joined.playerId);
  check('snapshot has both players alive at spawns', Boolean(pa?.alive && pb?.alive), JSON.stringify(snap1.players));
  check('spawns on opposite ends', pa.z > 10 && pb.z < -10, `A z=${pa.z} B z=${pb.z}`);

  // --- cover blocks shots: B walks behind the tall cover at (-5.5, 3.5) ---
  await sleep(2300); // let spawn shields expire
  let bPos = await walkTo(b, { x: pb.x, z: pb.z }, -5.5, 0);
  const aEye = [pa.x, 1.62, pa.z];
  const shotBlocked = waitEvent(a, 'match:shot', 5000, (s) => s.shooterId === created.playerId);
  shootAt(a, aEye, [bPos.x, 1.2, bPos.z]);
  const blocked = await shotBlocked;
  check('tall cover blocks the shot (no hit)', blocked.hitId === null, JSON.stringify(blocked));
  const snapBlocked = await waitEvent(a, 'match:snapshot', 5000);
  const pbAfterBlock = snapBlocked.players.find((p) => p.id === joined.playerId);
  check('B took no damage behind cover', pbAfterBlock.health === 100, `health=${pbAfterBlock.health}`);

  // --- B returns to the open lane; A eliminates B with 3 pulse hits ---
  bPos = await walkTo(b, bPos, pb.x, pb.z);
  const bHits = [];
  b.on('match:hit', (h) => bHits.push(h));
  const elimEvent = waitEvent(a, 'match:elimination', 8000);
  for (let i = 0; i < 3; i++) {
    shootAt(a, aEye, [bPos.x, 1.2, bPos.z]);
    await sleep(280);
  }
  const elim = await elimEvent;
  check('elimination event: ALPHA eliminated BRAVO', elim.killerName === 'ALPHA' && elim.victimName === 'BRAVO', JSON.stringify(elim));
  check('team A score = 3 hits + elimination = 130', elim.teamScores.A === 130, JSON.stringify(elim.teamScores));
  check('B received 3 server hit events (66/32/0 health)',
    bHits.length === 3 && bHits[0].health === 66 && bHits[1].health === 32 && bHits[2].health === 0 && bHits[2].eliminated,
    JSON.stringify(bHits));

  const snapDead = await waitEvent(a, 'match:snapshot', 5000,
    (s) => s.players.find((p) => p.id === joined.playerId)?.alive === false);
  check('snapshot shows B dead', Boolean(snapDead));

  const respawn = await waitEvent(b, 'match:respawn', 6000, (r) => r.playerId === joined.playerId);
  check('B respawns at team spawn after ~2s', respawn.z < -10, JSON.stringify(respawn));
  const snapAlive = await waitEvent(a, 'match:snapshot', 5000,
    (s) => s.players.find((p) => p.id === joined.playerId)?.alive === true);
  check('snapshot shows B alive again with shield',
    snapAlive.players.find((p) => p.id === joined.playerId).shield === true);

  // --- disconnect + reconnect with token keeps identity/team ---
  b.disconnect();
  await sleep(400);
  const b2 = await connectClient('B2');
  const rejoined = await emitAck(b2, 'room:rejoin', { code, token: joined.token });
  check('B rejoins with session token, same player id + team',
    rejoined.ok && rejoined.playerId === joined.playerId && rejoined.team === 'B',
    JSON.stringify(rejoined));

  const badRejoin = await emitAck(b2, 'room:rejoin', { code, token: 'deadbeef' });
  check('bad token rejoin rejected', badRejoin.ok === false);

  // --- timer end: A leads 130-0, winner A ---
  console.log('  … waiting for the 30s test match timer to end');
  const end = await waitEvent(a, 'match:end', 40000);
  check('match ends on timer, winner is team A', end.winner === 'A', JSON.stringify(end.teamScores));
  const alphaStats = end.players.find((p) => p.id === created.playerId);
  check('final stats: ALPHA 1 elim, 130 score', alphaStats.eliminations === 1 && alphaStats.score === 130, JSON.stringify(alphaStats));

  // --- play again returns room to lobby, scores reset ---
  const againState = waitEvent(b2, 'room:state', 5000, (s) => s.phase === 'lobby');
  const again = await emitAck(a, 'room:again', {});
  check('host PLAY AGAIN accepted', again.ok === true, JSON.stringify(again));
  const lobby = await againState;
  check('room back in lobby, scores reset', lobby.teamScores.A === 0 && lobby.teamScores.B === 0);

  // --- timeout path: B never readies, match auto-starts at the deadline ---
  const init2 = waitEvent(a, 'room:state', 5000, (s) => s.phase === 'initializing');
  const aStart2 = await emitAck(a, 'match:start', {});
  check('host starts second match', aStart2.ok === true, JSON.stringify(aStart2));
  await init2;
  a.emit('match:ready', { camera: true });
  const t0 = Date.now();
  await waitEvent(a, 'match:started', 8000);
  const waited = Date.now() - t0;
  check('auto-start after init timeout when a player never readies',
    waited >= 1800 && waited < 7000, `waited=${waited}ms`);
  const snap2 = await waitEvent(a, 'match:snapshot', 5000, (s) => s.players.length === 2);
  check('timeout-started match is playable (snapshot flowing)', Boolean(snap2));


  // --- LIVE DUEL: real-person video duel rooms ---
  const c = await connectClient('C');
  const d = await connectClient('D');
  const e = await connectClient('E');
  const duelCreated = await emitAck(c, 'room:create', { mode: 'duel', callsign: 'CHARLIE' });
  check('duel room created with mode=duel, 1v1', duelCreated.ok && duelCreated.room.mode === 'duel' && duelCreated.room.teamSize === 1, JSON.stringify(duelCreated.room));
  check('duel without variant defaults to remote', duelCreated.room.variant === 'remote', JSON.stringify(duelCreated.room));
  const duelJoined = await emitAck(d, 'room:join', { code: duelCreated.code, callsign: 'DELTA' });
  check('opponent joins duel, server reports duel mode', duelJoined.ok && duelJoined.room.mode === 'duel' && duelJoined.team === 'B', JSON.stringify(duelJoined));

  const outsider = await emitAck(e, 'duel:signal', { kind: 'offer', data: { type: 'offer', sdp: 'x' } });
  check('signaling from non-member rejected', outsider.ok === false, JSON.stringify(outsider));
  const teamSignal = await emitAck(b2, 'duel:signal', { kind: 'offer', data: { type: 'offer', sdp: 'x' } });
  check('signaling in a team room rejected', teamSignal.ok === false && /DUEL/.test(teamSignal.error), JSON.stringify(teamSignal));

  const offerSeen = waitEvent(d, 'duel:signal', 5000, (m) => m.kind === 'offer');
  const offerAck = await emitAck(c, 'duel:signal', { kind: 'offer', data: { type: 'offer', sdp: 'fake-sdp-offer' } });
  const offerMsg = await offerSeen;
  check('WebRTC offer relayed to opponent only', offerAck.ok && offerMsg.data.sdp === 'fake-sdp-offer' && offerMsg.fromId === duelCreated.playerId, JSON.stringify(offerMsg));
  const answerSeen = waitEvent(c, 'duel:signal', 5000, (m) => m.kind === 'answer');
  await emitAck(d, 'duel:signal', { kind: 'answer', data: { type: 'answer', sdp: 'fake-sdp-answer' } });
  check('WebRTC answer relayed back', (await answerSeen).data.sdp === 'fake-sdp-answer');
  const iceSeen = waitEvent(d, 'duel:signal', 5000, (m) => m.kind === 'ice');
  await emitAck(c, 'duel:signal', { kind: 'ice', data: { candidate: 'candidate:1', sdpMid: '0' } });
  check('ICE candidate relayed', (await iceSeen).data.candidate === 'candidate:1');

  const duelInit = waitEvent(c, 'room:state', 5000, (st) => st.phase === 'initializing');
  const duelStart = await emitAck(c, 'match:start', {});
  check('duel host start accepted', duelStart.ok === true, JSON.stringify(duelStart));
  await duelInit;
  const duelStarted = waitEvent(c, 'match:started', 8000);
  c.emit('match:ready', { camera: true });
  d.emit('match:ready', { camera: true });
  await duelStarted;
  check('duel starts when both cameras ready', true);
  await sleep(2300); // spawn shields expire

  const dDuelHits = [];
  d.on('match:hit', (h) => dDuelHits.push(h));
  const headShot = waitEvent(c, 'duel:shot', 5000, (sh) => sh.shooterId === duelCreated.playerId);
  c.emit('duel:shoot', { weapon: 'pulse', zone: 'head' });
  const head = await headShot;
  check('headshot damage = 34 x2 = 68, health 32', head.damage === 68 && head.targetHealth === 32 && head.zone === 'head', JSON.stringify(head));

  // fire-rate validation: immediate second shot must be dropped
  let extraShots = 0;
  const countExtra = () => { extraShots++; };
  c.on('duel:shot', countExtra);
  c.emit('duel:shoot', { weapon: 'pulse', zone: 'head' });
  await sleep(120);
  c.off('duel:shot', countExtra);
  check('fire-rate validation drops too-fast shot', extraShots === 0, `extra=${extraShots}`);

  await sleep(250);
  const torsoShot = waitEvent(c, 'duel:shot', 5000, (sh) => sh.zone === 'torso');
  const duelElim = waitEvent(c, 'match:elimination', 5000);
  c.emit('duel:shoot', { weapon: 'pulse', zone: 'torso' });
  const torso = await torsoShot;
  const dElim = await duelElim;
  check('torso hit 34 eliminates at 32 health, score 120', torso.damage === 34 && torso.eliminated && dElim.teamScores.A === 120, JSON.stringify({ torso, scores: dElim.teamScores }));
  check('victim got zone hit events (head 32 -> torso 0)',
    dDuelHits.length === 2 && dDuelHits[0].zone === 'head' && dDuelHits[0].health === 32 && dDuelHits[1].health === 0,
    JSON.stringify(dDuelHits));

  const duelRespawn = waitEvent(d, 'match:respawn', 6000, (r) => r.playerId === duelJoined.playerId);
  await duelRespawn;
  await sleep(300);
  const shieldShot = waitEvent(c, 'duel:shot', 5000);
  c.emit('duel:shoot', { weapon: 'pulse', zone: 'head' });
  const shielded = await shieldShot;
  check('respawn shield blocks duel damage', shielded.shielded === true && shielded.damage === 0, JSON.stringify(shielded));

  await sleep(2100); // shield expires
  const limbShot = waitEvent(c, 'duel:shot', 5000, (sh) => sh.zone === 'limb');
  c.emit('duel:shoot', { weapon: 'rapid', zone: 'limb' });
  const limb = await limbShot;
  check('limb hit damage = round(16 x0.6) = 10', limb.damage === 10 && limb.targetHealth === 90, JSON.stringify(limb));

  await sleep(150);
  const missShot = waitEvent(c, 'duel:shot', 5000, (sh) => sh.zone === null);
  c.emit('duel:shoot', { weapon: 'rapid', zone: null });
  const miss = await missShot;
  check('miss (hidden/no body part) deals no damage', miss.damage === 0 && miss.hitId === null && miss.targetHealth === 90, JSON.stringify(miss));

  // ammo validation: rapid mag is 24, 2 used. Fire misses until the
  // magazine is empty (extra attempts are dropped), then confirm a further
  // shot does not fire during reload, and fires again after it.
  let rapidShots = 0;
  const countRapid = (sh) => { if (sh.shooterId === duelCreated.playerId) rapidShots++; };
  c.on('duel:shot', countRapid);
  for (let i = 0; i < 26; i++) {
    c.emit('duel:shoot', { weapon: 'rapid', zone: null });
    await sleep(120);
  }
  await sleep(250);
  const firedAtEmpty = rapidShots;
  c.emit('duel:shoot', { weapon: 'rapid', zone: null }); // empty/reloading -> no shot
  await sleep(300);
  check('ammo validation: empty magazine does not fire',
    firedAtEmpty >= 20 && rapidShots === firedAtEmpty, `fired=${rapidShots} atEmpty=${firedAtEmpty}`);
  await sleep(2000); // auto-reload (1.7s) completes
  c.emit('duel:shoot', { weapon: 'rapid', zone: null });
  await sleep(350);
  c.off('duel:shot', countRapid);
  check('shot fires again after reload', rapidShots === firedAtEmpty + 1, `fired=${rapidShots}`);

  c.disconnect();
  d.disconnect();
  e.disconnect();

  // --- GUN DUEL: co-located rear-camera variant, nothing streamed ---
  const f = await connectClient('F');
  const g = await connectClient('G');
  const gunCreated = await emitAck(f, 'room:create', { mode: 'duel', variant: 'gun', callsign: 'FOXTROT' });
  check('gun duel room created with variant=gun, 1v1',
    gunCreated.ok && gunCreated.room.mode === 'duel' && gunCreated.room.variant === 'gun' && gunCreated.room.teamSize === 1,
    JSON.stringify(gunCreated.room));
  const gunJoined = await emitAck(g, 'room:join', { code: gunCreated.code, callsign: 'GOLF' });
  check('opponent joins gun duel, server reports variant=gun',
    gunJoined.ok && gunJoined.room.variant === 'gun' && gunJoined.team === 'B',
    JSON.stringify(gunJoined.room));
  const gunSignal = await emitAck(f, 'duel:signal', { kind: 'offer', data: { type: 'offer', sdp: 'x' } });
  check('signaling in a gun room rejected (nothing streamed)',
    gunSignal.ok === false && /REMOTE/.test(gunSignal.error), JSON.stringify(gunSignal));
  const gunInit = waitEvent(f, 'room:state', 5000, (st) => st.phase === 'initializing');
  const gunStart = await emitAck(f, 'match:start', {});
  check('gun duel host start accepted', gunStart.ok === true, JSON.stringify(gunStart));
  await gunInit;
  const gunStarted = waitEvent(f, 'match:started', 8000);
  f.emit('match:ready', { camera: true });
  g.emit('match:ready', { camera: true });
  await gunStarted;
  check('gun duel starts when both guns ready', true);
  await sleep(2300); // spawn shields expire
  const gunHead = waitEvent(f, 'duel:shot', 5000, (sh) => sh.shooterId === gunCreated.playerId);
  f.emit('duel:shoot', { weapon: 'pulse', zone: 'head' });
  const gunHeadShot = await gunHead;
  check('gun headshot damage = 68, target health 32',
    gunHeadShot.damage === 68 && gunHeadShot.targetHealth === 32, JSON.stringify(gunHeadShot));
  await sleep(250);
  const gunMiss = waitEvent(f, 'duel:shot', 5000, (sh) => sh.zone === null);
  f.emit('duel:shoot', { weapon: 'pulse', zone: null });
  const gunMissShot = await gunMiss;
  check('gun miss (enemy hidden/dodged) deals no damage',
    gunMissShot.damage === 0 && gunMissShot.targetHealth === 32, JSON.stringify(gunMissShot));
  f.disconnect();
  g.disconnect();

  // --- host leaves -> promotion ---
  const promoted = waitEvent(b2, 'room:state', 5000, (s) => s.hostId === joined.playerId);
  a.emit('room:leave');
  const afterLeave = await promoted;
  check('host promoted to B after A leaves', afterLeave.players.length === 1 && afterLeave.players[0].host === true);

  b2.disconnect();
  a.disconnect();
} catch (err) {
  failed++;
  console.log(`  FAIL  unexpected error: ${err.message}`);
} finally {
  server.kill('SIGTERM');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
