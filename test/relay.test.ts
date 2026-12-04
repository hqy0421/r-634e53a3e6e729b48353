import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/http/server.ts";
import { RelayJournal } from "../src/relay/store.ts";
import { relaySample } from "../src/relay/sample.ts";
import { legTrace, projectRelay, runnerTrace, teamTrace } from "../src/relay/scoring.ts";

function session() {
  const journal = new RelayJournal(relaySample());
  const read = () => journal.read();
  const send = (kind: string, actor: string, data: Record<string, unknown> = {}) =>
    journal.submit({ kind, actor, baseVersion: journal.read().version, ...data }).result as any;
  return { journal, read, send };
}

test("a substitute running two legs keeps two separate scored results; the same-leg supplement is evidence only", () => {
  const { read } = session();
  const state = read();

  // 周牧 (R-ZHOU, substitute) ran EP1 leg 1 and EP1 leg 3.
  const zhouLegs = state.legs.filter((leg) => leg.runner === "R-ZHOU");
  assert.equal(zhouLegs.length, 2);
  assert.notEqual(zhouLegs[0].id, zhouLegs[1].id);
  assert.deepEqual(
    zhouLegs.map((leg) => [leg.leg, leg.ms, leg.team, Boolean(leg.verifier)]).sort((a, b) => a[0] - b[0]),
    [[1, 52100, "EP1", true], [3, 52400, "EP1", true]],
  );

  // The verified same-leg camera supplement for EP1 leg 3 exists but is not a result.
  const primaryLeg3 = state.legs.find((leg) => leg.team === "EP1" && leg.leg === 3)!;
  const supplement = state.supplements.find((item) => item.ms === 52455)!;
  assert.ok(supplement.verifier);
  assert.equal(supplement.legId, primaryLeg3.id);
  assert.equal(state.legs.filter((leg) => leg.team === "EP1" && leg.leg === 3).length, 1);

  const board = projectRelay(state);
  const ep1 = board.teams.find((row) => row.id === "EP1")!;
  assert.equal(ep1.complete, true);
  assert.equal(ep1.ratified, 3);
  // Total is the sum of the two Zhou results + Chen's leg; the 52455 supplement is excluded.
  assert.equal(ep1.totalMs, 52100 + 51800 + 52400);
  const slot3 = ep1.legs.find((slot) => slot.leg === 3)!;
  assert.equal(slot3.legId, primaryLeg3.id);
  assert.equal(slot3.supplementCount, 1);
  assert.equal(slot3.verifiedSupplementCount, 1);

  const trace = runnerTrace(state, "R-ZHOU");
  assert.equal(trace.runner.name, "周牧（替补）");
  assert.equal(trace.legs.length, 2);
  assert.deepEqual(
    trace.legs.map((view) => [view.trace.leg.leg, view.trace.leg.ms, view.trace.leg.team]).sort((a, b) => a[0] - b[0]),
    [[1, 52100, "EP1"], [3, 52400, "EP1"]],
  );
});

test("a team with only two ratified legs gets no qualification seat despite the fastest partial time", () => {
  const { read } = session();
  const state = read();
  const board = projectRelay(state);

  const ep3 = board.teams.find((row) => row.id === "EP3")!;
  assert.equal(ep3.ratified, 2);
  assert.equal(ep3.totalSlots, 3);
  assert.equal(ep3.complete, false);
  assert.equal(ep3.rank, null);
  assert.equal(ep3.qualified, false);
  assert.equal(ep3.totalMs, 47800 + 48100); // 95 900 — the smallest partial total
  assert.deepEqual(board.fastestIncomplete, ["EP3"]);

  for (const row of board.teams.filter((team) => team.complete)) {
    assert.ok(row.totalMs > ep3.totalMs, `${row.id} full total should exceed EP3's two-leg partial`);
  }
  assert.deepEqual(board.qualifiers, ["EP2", "EP1"]);
  assert.deepEqual(board.teams.filter((row) => row.qualified).map((row) => row.id), ["EP2", "EP1"]);

  // The protected edition 1 recorded the same exclusion.
  const edition = state.editions[0];
  assert.equal(edition.number, 1);
  assert.deepEqual(edition.qualifiers, ["EP2", "EP1"]);
  const ep3Edition = (edition.board as any[]).find((row) => row.id === "EP3");
  assert.equal(ep3Edition.complete, false);
  assert.equal(ep3Edition.rank, null);
  assert.equal(ep3Edition.qualified, false);
  const ep4Edition = (edition.board as any[]).find((row) => row.id === "EP4");
  assert.equal(ep4Edition.qualified, false); // third complete team, seats = 2
});

test("ratification requires an independent verifier and a verified third leg flips qualification", () => {
  const { read, send } = session();
  // EP3 currently has legs 1 and 2 ratified and no leg 3.
  const recorded = send("record-leg", "Timing C", { team: "EP3", leg: 3, ms: 47900, runner: "R-TANG", source: "Loop 3" });
  const afterRecord = projectRelay(read()).teams.find((row) => row.id === "EP3")!;
  assert.equal(afterRecord.ratified, 2); // recorded but not 核准
  assert.equal(afterRecord.complete, false);

  assert.throws(() => send("verify-leg", "timing c", { id: recorded.id }), /independent/i);
  send("verify-leg", "Timing D", { id: recorded.id });

  const board = projectRelay(read());
  const ep3 = board.teams.find((row) => row.id === "EP3")!;
  assert.equal(ep3.ratified, 3);
  assert.equal(ep3.complete, true);
  assert.equal(ep3.totalMs, 143800);
  assert.equal(ep3.rank, 1);
  assert.deepEqual(board.qualifiers, ["EP3", "EP2"]);

  // A second primary for the same slot is rejected.
  assert.throws(
    () => send("record-leg", "Timing C", { team: "EP3", leg: 3, ms: 47901, runner: "R-TANG", source: "Loop 3" }),
    /already has a primary result/,
  );

  // Supplement verification also needs separation of duties; review evidence must be verified.
  const supplement = send("record-supplement", "Clerk X", { team: "EP2", leg: 1, ms: 50150, source: "Camera" });
  assert.throws(() => send("verify-supplement", "Clerk X", { id: supplement.id }), /independent/);
  const ep2Leg1 = read().legs.find((leg) => leg.team === "EP2" && leg.leg === 1)!;
  // Unverified evidence cannot support a review.
  assert.throws(
    () => send("file-review", "Entry desk", {
      legId: ep2Leg1.id, evidence: [supplement.id], targetTeam: "EP2", targetRunner: "R-SUN",
      targetCredential: "CR-EP2-01", reason: "test",
    }),
    /independently verified/,
  );
  send("verify-supplement", "Lead Y", { id: supplement.id });
  // Once verified, an attribution identical to the current one is rejected.
  assert.throws(
    () => send("file-review", "Entry desk", {
      legId: ep2Leg1.id, evidence: [supplement.id], targetTeam: "EP2", targetRunner: "R-SUN",
      targetCredential: "CR-EP2-01", reason: "test",
    }),
    /identical/,
  );
});

test("accepting one leg attribution reassigns only that leg; the runner's other leg stays with the original team", () => {
  const { read, send } = session();
  const before = read();
  const ep1Leg3 = before.legs.find((leg) => leg.team === "EP1" && leg.leg === 3)!;
  const ep1Leg1 = before.legs.find((leg) => leg.team === "EP1" && leg.leg === 1)!;
  assert.equal(ep1Leg3.runner, "R-ZHOU");
  assert.equal(ep1Leg1.runner, "R-ZHOU");
  assert.deepEqual(projectRelay(before).qualifiers, ["EP2", "EP1"]);

  // A fresh same-leg supplement for the disputed leg is recorded first.
  const moveEvidence = send("record-supplement", "Review Clerk", {
    team: "EP1", leg: 3, ms: 52390, runner: "R-ZHOU", credential: "CR-SUB-ZHOU",
    source: "Handoff camera", note: "凭证显示该棒为周牧为灯塔队补第3棒的交接",
  });
  assert.throws(
    () => send("file-review", "Entry desk", {
      legId: ep1Leg3.id, evidence: [moveEvidence.id],
      targetTeam: "EP3", targetRunner: "R-ZHOU", targetCredential: "CR-SUB-ZHOU",
      reason: "串队补录",
    }),
    /independently verified/,
  );
  send("verify-supplement", "Review Lead", { id: moveEvidence.id });

  const review = send("file-review", "Entry desk", {
    legId: ep1Leg3.id, evidence: [moveEvidence.id],
    targetTeam: "EP3", targetRunner: "R-ZHOU", targetCredential: "CR-SUB-ZHOU",
    reason: "东码头替补频繁调整，第3棒记录串到疾风队，凭证与镜头指向灯塔队空位",
  });
  assert.throws(
    () => send("decide-review", "Entry desk", { id: review.id, outcome: "accepted", reason: "cannot self-adjudicate" }),
    /independent adjudicator/,
  );
  const decided = send("decide-review", "Jury", {
    id: review.id, outcome: "accepted", reason: "凭证与复核镜头一致，仅改判该棒归属",
  });
  assert.equal(decided.decision.outcome, "accepted");

  const after = read();
  const moved = after.legs.find((leg) => leg.id === ep1Leg3.id)!;
  const sibling = after.legs.find((leg) => leg.id === ep1Leg1.id)!;

  // The single corrected leg moves team but keeps its baton position, time and runner.
  assert.equal(moved.team, "EP3");
  assert.equal(moved.leg, 3);
  assert.equal(moved.runner, "R-ZHOU");
  assert.equal(moved.credential, "CR-SUB-ZHOU");
  assert.equal(moved.ms, 52400); // the retained result is untouched
  assert.equal(moved.attribution.length, 1);
  assert.deepEqual(moved.attribution[0].from, { team: "EP1", runner: "R-ZHOU", credential: "CR-SUB-ZHOU" });
  assert.deepEqual({ team: moved.attribution[0].team, runner: moved.attribution[0].runner, credential: moved.attribution[0].credential },
    { team: "EP3", runner: "R-ZHOU", credential: "CR-SUB-ZHOU" });
  assert.equal(moved.attribution[0].reviewId, review.id);

  // The runner's OTHER leg is still attributed to the original team and has no change.
  assert.equal(sibling.team, "EP1");
  assert.equal(sibling.runner, "R-ZHOU");
  assert.equal(sibling.leg, 1);
  assert.deepEqual(sibling.attribution, []);

  const board = projectRelay(after);
  const ep1 = board.teams.find((row) => row.id === "EP1")!;
  const ep3 = board.teams.find((row) => row.id === "EP3")!;
  assert.equal(ep1.complete, false);
  assert.equal(ep1.ratified, 2); // leg 1 + leg 2 remain; leg 3 moved away
  assert.equal(ep1.rank, null);
  assert.equal(ep1.qualified, false);
  assert.equal(ep1.totalMs, 52100 + 51800);
  const ep1Leg3Slot = ep1.legs.find((slot) => slot.leg === 3)!;
  assert.equal(ep1Leg3Slot.state, "missing");

  assert.equal(ep3.complete, true);
  assert.equal(ep3.ratified, 3);
  assert.equal(ep3.totalMs, 47800 + 48100 + 52400);
  assert.equal(ep3.rank, 1);
  const ep3Leg3 = ep3.legs.find((slot) => slot.leg === 3)!;
  assert.equal(ep3Leg3.legId, moved.id);
  assert.equal(ep3Leg3.state, "ratified"); // original 核准 survives the re-attribution
  assert.equal(ep3Leg3.attributionChanged, true);
  assert.equal(ep3Leg3.originTeam, "EP1");
  assert.deepEqual(board.qualifiers, ["EP3", "EP2"]);

  // The runner trace still lists both retained legs, now under different teams.
  const trace = runnerTrace(after, "R-ZHOU");
  assert.equal(trace.legs.length, 2);
  const ordered = trace.legs.map((view) => [view.trace.leg.id, view.trace.leg.leg, view.trace.leg.ms, view.trace.leg.team])
    .sort((a, b) => b[1] - a[1]);
  assert.deepEqual(ordered, [
    [ep1Leg3.id, 3, 52400, "EP3"],
    [ep1Leg1.id, 1, 52100, "EP1"],
  ]);

  // Evidence trail follows the moved leg: both supplements and the review remain inspectable.
  const traceLeg = legTrace(after, moved.id);
  assert.equal(traceLeg.supplements.length, 2); // seed camera supplement + new evidence
  assert.ok(traceLeg.reviews.some((item) => item.id === review.id));
  assert.equal(traceLeg.current.team, "EP3");
  assert.equal(traceLeg.origin.team, "EP1");

  // Later-started teams and their credentials remain intact and queryable.
  const ep4 = teamTrace(after, "EP4");
  assert.equal(ep4.board.complete, true);
  assert.equal(ep4.board.totalMs, 53000 + 53100 + 53200);
  assert.deepEqual(ep4.board.legs.map((slot) => [slot.leg, slot.runner, slot.credential]),
    [[1, "R-MA", "CR-EP4-01"], [2, "R-FENG", "CR-EP4-02"], [3, "R-DU", "CR-EP4-03"]]);
  const gao = runnerTrace(after, "R-GAO");
  assert.equal(gao.legs.length, 1);
  assert.equal(gao.legs[0].trace.leg.team, "EP3");
  assert.equal(gao.legs[0].trace.leg.credential, "CR-EP3-01");
  assert.equal(gao.legs[0].currentTeamName, "东码头灯塔队");

  // The frozen start snapshot for EP1 still names the original declared runners,
  // while the live leg records show the actual substitute.
  const ep1Trace = teamTrace(after, "EP1");
  assert.deepEqual(ep1Trace.startSnapshot?.map((ref) => ref.runner), ["R-LIN", "R-CHEN", "R-ZHAO"]);
  assert.equal(ep1Trace.substitutions.length, 2);

  // The event ledger records the decision.
  assert.ok(after.events.some((event) => event.kind === "decide-review" && event.target === review.id
    && /only .* re-attributed/.test(event.detail ?? "")));
});

test("a denied review changes nothing; a stale second acceptance cannot overwrite the new basis", () => {
  const { read, send } = session();
  const leg = read().legs.find((item) => item.team === "EP4" && item.leg === 2)!;
  const supplement = read().supplements.find((item) => item.team === "EP4" && item.leg === 2)!;

  const denied = send("file-review", "Entry desk", {
    legId: leg.id, evidence: [supplement.id],
    targetTeam: "EP4", targetRunner: "R-MA", targetCredential: "CR-EP4-01",
    reason: "another claim",
  });
  send("decide-review", "Jury", { id: denied.id, outcome: "denied", reason: "证据不足" });
  const afterDenied = read();
  assert.equal(afterDenied.legs.find((item) => item.id === leg.id)!.runner, "R-FENG");
  assert.equal(projectRelay(afterDenied).qualifiers.join(","), "EP2,EP1");

  // Two reviews filed against the same basis; the first accepted moves the leg,
  // the second can no longer satisfy the effective-basis check.
  const ep1Leg3 = read().legs.find((item) => item.team === "EP1" && item.leg === 3)!;
  const evidence = read().supplements.find((item) => item.ms === 52455)!;
  const first = send("file-review", "Entry desk", {
    legId: ep1Leg3.id, evidence: [evidence.id],
    targetTeam: "EP3", targetRunner: "R-ZHOU", targetCredential: "CR-SUB-ZHOU", reason: "first",
  });
  const second = send("file-review", "Entry desk", {
    legId: ep1Leg3.id, evidence: [evidence.id],
    targetTeam: "EP3", targetRunner: "R-ZHOU", targetCredential: "CR-SUB-ZHOU", reason: "second",
  });
  send("decide-review", "Jury", { id: first.id, outcome: "accepted", reason: "panel" });
  const beforeSecond = read();
  assert.throws(
    () => send("decide-review", "Jury", { id: second.id, outcome: "accepted", reason: "stale basis" }),
    /changed after this review was filed/,
  );
  assert.deepEqual(read(), beforeSecond); // failed command is atomic
  assert.equal(read().reviews.find((item) => item.id === second.id)!.decision, undefined);
});

test("publishing freezes an edition; a later correction creates a new edition and keeps the old one", () => {
  const { read, send } = session();
  assert.equal(read().editions.length, 1);
  const leg = read().legs.find((item) => item.team === "EP1" && item.leg === 3)!;
  const evidence = read().supplements.find((item) => item.ms === 52455)!;
  const review = send("file-review", "Entry desk", {
    legId: leg.id, evidence: [evidence.id],
    targetTeam: "EP3", targetRunner: "R-ZHOU", targetCredential: "CR-SUB-ZHOU", reason: "correct",
  });
  send("decide-review", "Jury", { id: review.id, outcome: "accepted", reason: "verified" });
  // The corrected board differs from edition 1, so a new edition is published.
  const edition2 = send("publish", "Results desk", { reason: "归属改判后重新发布" });
  assert.equal(edition2.number, 2);
  assert.deepEqual(edition2.qualifiers, ["EP3", "EP2"]);
  // Republishing the identical live board is rejected as no-op.
  assert.throws(() => send("publish", "Results desk", { reason: "same again" }), /No score change/);
  const state = read();
  assert.deepEqual(state.editions[0].qualifiers, ["EP2", "EP1"]);
  assert.deepEqual(state.editions[1].qualifiers, ["EP3", "EP2"]);
  assert.equal(state.editions[0].board.length, 4);
  // The first edition's stored board still shows EP1 leg 3 as Zhou on EP1.
  const ed1Ep1 = (state.editions[0].board as any[]).find((row) => row.id === "EP1");
  assert.equal(ed1Ep1.legs[2].legId, leg.id);
  assert.equal(ed1Ep1.legs[2].runner, "R-ZHOU");
  assert.equal(ed1Ep1.legs[2].currentTeam, "EP1");
});

test("version conflicts are 409 and a durable snapshot reloads the relay ledger", () => {
  const folder = mkdtempSync(join(tmpdir(), "relay-journal-"));
  try {
    const file = join(folder, "relay.json");
    const journal = new RelayJournal(relaySample(), file);
    const baseVersion = journal.read().version;
    journal.submit({
      kind: "adjust-substitution", actor: "Steward A", baseVersion,
      team: "EP1", leg: 2, runner: "R-CHEN", reason: "confirm Chen",
    });
    assert.throws(
      () => journal.submit({
        kind: "adjust-substitution", actor: "Steward A", baseVersion,
        team: "EP1", leg: 2, runner: "R-CHEN", reason: "stale",
      }),
      /State changed/,
    );
    const reloaded = new RelayJournal(relaySample(), file);
    assert.deepEqual(reloaded.read(), journal.read());
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("HTTP relay desk serves board and traces and applies the full correction flow", async (context) => {
  const app = createApp();
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  context.after(() => new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve())));
  const address = app.address();
  assert(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}`;

  const get = async (path: string) => (await fetch(root + path)).json();
  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(root + "/api/relay/commands", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const json = await response.json();
    return { status: response.status, json };
  };

  const html = await (await fetch(root + "/relay")).text();
  assert.match(html, /东码头三棒接力/);
  assert.match(await (await fetch(root + "/relay.js")).text(), /api\/relay\/commands/);

  const meet = await get("/api/relay/meet");
  assert.equal(meet.meet.id, "ep-relay");
  assert.equal(meet.meet.legs, 3);
  assert.deepEqual(meet.qualifiers, ["EP2", "EP1"]);
  const ep1Leg3 = meet.legs.find((leg: any) => leg.team === "EP1" && leg.leg === 3);
  assert.ok(ep1Leg3);

  const zhou = await get("/api/relay/runner?id=R-ZHOU");
  assert.equal(zhou.legs.length, 2);
  const edition1 = await get("/api/relay/publication?edition=1");
  assert.deepEqual(edition1.edition.qualifiers, ["EP2", "EP1"]);

  let version = meet.version;
  const supplement = await post({
    kind: "record-supplement", actor: "Review Clerk", baseVersion: version,
    team: "EP1", leg: 3, source: "Handoff camera", note: "HTTP evidence",
  });
  assert.equal(supplement.status, 200);
  version = supplement.json.version;
  const verified = await post({ kind: "verify-supplement", actor: "Review Lead", baseVersion: version, id: supplement.json.result.id });
  assert.equal(verified.status, 200);
  version = verified.json.version;
  const filed = await post({
    kind: "file-review", actor: "Entry desk", baseVersion: version, legId: ep1Leg3.id,
    evidence: [supplement.json.result.id], targetTeam: "EP3", targetRunner: "R-ZHOU",
    targetCredential: "CR-SUB-ZHOU", reason: "HTTP flow correction",
  });
  assert.equal(filed.status, 200);
  version = filed.json.version;
  const decided = await post({
    kind: "decide-review", actor: "Jury", baseVersion: version, id: filed.json.result.id,
    outcome: "accepted", reason: "HTTP accepted",
  });
  assert.equal(decided.status, 200);
  version = decided.json.version;

  const board = await get("/api/relay/board");
  assert.deepEqual(board.qualifiers, ["EP3", "EP2"]);
  const legTraceView = await get(`/api/relay/leg?id=${ep1Leg3.id}`);
  assert.equal(legTraceView.current.team, "EP3");
  assert.equal(legTraceView.origin.team, "EP1");
  const zhouAfter = await get("/api/relay/runner?id=R-ZHOU");
  assert.deepEqual(zhouAfter.legs.map((view: any) => [view.trace.leg.leg, view.trace.leg.team]).sort(),
    [[1, "EP1"], [3, "EP3"]]);
  const ep4 = await get("/api/relay/team?id=EP4");
  assert.equal(ep4.board.complete, true);
  assert.equal(ep4.board.totalMs, 159300);

  // Stale write is rejected with 409 and does not advance the version.
  const stale = await post({
    kind: "publish", actor: "Results desk", baseVersion: meet.version, reason: "stale",
  });
  assert.equal(stale.status, 409);
  assert.match(stale.json.error, /State changed/);
  const meetAfter = await get("/api/relay/meet");
  assert.equal(meetAfter.version, version);

  // Unknown relay report and unknown command are proper errors.
  const missing = await fetch(root + "/api/relay/leg?id=NOPE");
  assert.equal(missing.status, 404);
  const badCommand = await post({ kind: "nope", actor: "A", baseVersion: version });
  assert.equal(badCommand.status, 400);

  // The original circuit meet API still works alongside the relay desk.
  const carMeet = await get("/api/meet");
  assert.equal(carMeet.stages.length, 4);
});
