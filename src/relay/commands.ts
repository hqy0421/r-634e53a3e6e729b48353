import { requireRule } from "../tournament/model.ts";
import { integer, label } from "../evidence/timing.ts";
import { projectRelay } from "./scoring.ts";
import {
  currentRef,
  findLeg,
  findRunner,
  findSupplement,
  findTeam,
  legAtSlot,
  sameRef,
} from "./model.ts";
import type {
  AttributionChange,
  AttributionRef,
  LegResult,
  LegSupplement,
  RelayEdition,
  RelayEvent,
  RelayReview,
  RelayState,
} from "./model.ts";

type CommandInput = Record<string, unknown>;

interface CommandMeta {
  target?: string;
  detail?: string;
}

function optionalText(input: CommandInput, key: string, name: string, limit = 200): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  return label(value, name, limit);
}

function credentialOf(input: CommandInput, runnerId: string, runnerCredential: string): string {
  const value = optionalText(input, "credential", "Credential", 60);
  return value ?? runnerCredential;
}

/**
 * Apply one relay command to a mutable state clone. Throws RuleError (with an
 * HTTP status) on any rule violation. The caller (RelayJournal) only commits
 * the clone when this returns, so a failed command leaves the ledger untouched.
 */
export function applyRelayCommand(state: RelayState, input: CommandInput): unknown {
  requireRule(input.baseVersion === state.version, "State changed. Reload before submitting again.", 409);
  const actor = label(input.actor, "Actor");
  const kind = label(input.kind, "Command");
  const meta: CommandMeta = {};
  let result: unknown;

  switch (kind) {
    case "start-team":
      result = startTeam(state, input, actor, meta);
      break;
    case "adjust-substitution":
      result = adjustSubstitution(state, input, actor, meta);
      break;
    case "record-leg":
      result = recordLeg(state, input, actor, meta);
      break;
    case "verify-leg":
      result = verifyLeg(state, input, actor, meta);
      break;
    case "record-supplement":
      result = recordSupplement(state, input, actor, meta);
      break;
    case "verify-supplement":
      result = verifySupplement(state, input, actor, meta);
      break;
    case "file-review":
      result = fileReview(state, input, actor, meta);
      break;
    case "decide-review":
      result = decideReview(state, input, actor, meta);
      break;
    case "publish":
      result = publishRelay(state, input, actor, meta);
      break;
    default:
      requireRule(false, "Unknown relay command", 400);
  }

  state.version += 1;
  const event: RelayEvent = { version: state.version, kind, actor, target: meta.target, detail: meta.detail };
  state.events.push(event);
  return result;
}

function startTeam(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta) {
  const team = findTeam(state, label(input.team, "Team"));
  requireRule(team.status === "scheduled", `Team ${team.id} has already started`);
  const snapshot: AttributionRef[] = [];
  for (let legNo = 1; legNo <= state.meet.legs; legNo += 1) {
    const runnerId = team.declared[legNo];
    requireRule(runnerId, `Team ${team.id} has no declared runner for leg ${legNo}`);
    const runner = state.runners[runnerId];
    requireRule(runner, `Declared runner ${runnerId} is unknown`);
    snapshot.push({ team: team.id, runner: runner.id, credential: runner.credential });
  }
  team.status = "running";
  team.startedVersion = state.version + 1;
  team.startedBy = actor;
  team.startSnapshot = snapshot;
  meta.target = team.id;
  meta.detail = `Start confirmed by ${actor}; frozen line-up ${snapshot.map((ref) => `${ref.runner}@${ref.credential}`).join(", ")}`;
  return { team: team.id, snapshot };
}

function adjustSubstitution(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta) {
  const team = findTeam(state, label(input.team, "Team"));
  const legNo = integer(input.leg, "Leg", 1, state.meet.legs);
  const runner = findRunner(state, label(input.runner, "Runner"));
  const reason = label(input.reason, "Substitution reason");
  const previous = team.declared[legNo];
  team.declared[legNo] = runner.id;
  meta.target = team.id;
  meta.detail = `Leg ${legNo} substitution ${previous ?? "—"} → ${runner.id} (${runner.name}) by ${actor}: ${reason}`;
  return { team: team.id, leg: legNo, runner: runner.id, previous };
}

function recordLeg(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): LegResult {
  const team = findTeam(state, label(input.team, "Team"));
  requireRule(team.status === "running", `Team ${team.id} has not started`);
  const legNo = integer(input.leg, "Leg", 1, state.meet.legs);
  const ms = integer(input.ms, "Milliseconds", 1, 9_000_000);
  const runner = findRunner(state, label(input.runner, "Runner"));
  const credential = credentialOf(input, runner.id, runner.credential);
  const source = label(input.source, "Source");
  requireRule(!legAtSlot(state, team.id, legNo), `Team ${team.id} leg ${legNo} already has a primary result`);
  const ref: AttributionRef = { team: team.id, runner: runner.id, credential };
  const leg: LegResult = {
    id: `RL${state.version + 1}`,
    team: ref.team,
    leg: legNo,
    ms,
    runner: ref.runner,
    credential: ref.credential,
    source,
    recorder: actor,
    createdAtVersion: state.version + 1,
    origin: { ...ref },
    attribution: [],
  };
  state.legs.push(leg);
  meta.target = leg.id;
  meta.detail = `Recorded ${team.name} leg ${legNo} · ${runner.name} (${runner.id}) · ${ms} ms · ${source} by ${actor}`;
  return leg;
}

function verifyLeg(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): LegResult {
  const leg = findLeg(state, label(input.id, "Leg result"));
  requireRule(leg.verifier === undefined, `Leg result ${leg.id} is already ratified`);
  requireRule(actor.toLowerCase() !== leg.recorder.toLowerCase(), "An independent verifier (核准员) is required");
  leg.verifier = actor;
  leg.verifiedVersion = state.version + 1;
  meta.target = leg.id;
  meta.detail = `Ratified leg ${leg.id} (${leg.team} #${leg.leg}, ${leg.ms} ms) by ${actor}`;
  return leg;
}

function recordSupplement(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): LegSupplement {
  const team = findTeam(state, label(input.team, "Team"));
  requireRule(team.status === "running", `Team ${team.id} has not started`);
  const legNo = integer(input.leg, "Leg", 1, state.meet.legs);
  const primary = legAtSlot(state, team.id, legNo);
  requireRule(primary, `No primary leg ${legNo} for team ${team.id}; a supplemental entry must reference an existing leg`);
  const source = label(input.source, "Source");
  const note = optionalText(input, "note", "Note", 500);
  const ms = input.ms === undefined || input.ms === "" || input.ms === null
    ? undefined
    : integer(input.ms, "Milliseconds", 1, 9_000_000);
  const runnerId = optionalText(input, "runner", "Runner");
  if (runnerId) findRunner(state, runnerId);
  const credential = optionalText(input, "credential", "Credential", 60);
  requireRule(ms !== undefined || runnerId || credential || note,
    "Supplemental entry needs a time, runner, credential or note");
  const item: LegSupplement = {
    id: `RS${state.version + 1}`,
    legId: primary.id,
    team: team.id,
    leg: legNo,
    ms,
    runner: runnerId,
    credential,
    source,
    recorder: actor,
    note,
    createdAtVersion: state.version + 1,
  };
  state.supplements.push(item);
  meta.target = item.id;
  meta.detail = `Supplemental evidence for ${primary.id} (${team.id} leg ${legNo}) from ${source} by ${actor}; evidence only`;
  return item;
}

function verifySupplement(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): LegSupplement {
  const item = findSupplement(state, label(input.id, "Supplemental record"));
  requireRule(item.verifier === undefined, `Supplemental record ${item.id} is already verified`);
  requireRule(actor.toLowerCase() !== item.recorder.toLowerCase(), "An independent verifier is required");
  item.verifier = actor;
  item.verifiedVersion = state.version + 1;
  meta.target = item.id;
  meta.detail = `Verified supplemental evidence ${item.id} by ${actor}`;
  return item;
}

function evidenceIdsOf(input: CommandInput): string[] {
  const raw = Array.isArray(input.evidence) ? input.evidence
    : input.evidence !== undefined && input.evidence !== null && input.evidence !== "" ? [input.evidence] : [];
  return [...new Set(raw.map((value) => label(value, "Evidence id")))];
}

function fileReview(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): RelayReview {
  const leg = findLeg(state, label(input.legId, "Leg result"));
  const reason = label(input.reason, "Review reason", 500);
  const evidenceIds = evidenceIdsOf(input);
  requireRule(evidenceIds.length > 0, "Cite at least one verified same-leg supplemental record as evidence");
  const evidence = evidenceIds.map((id) => {
    const item = findSupplement(state, id);
    requireRule(item.legId === leg.id, `Supplemental record ${id} belongs to another leg`);
    requireRule(Boolean(item.verifier), `Cited supplemental record ${id} must be independently verified first`);
    return item;
  });
  const targetTeam = findTeam(state, label(input.targetTeam, "Target team"));
  const targetRunner = findRunner(state, label(input.targetRunner, "Target runner"));
  const targetCredential = optionalText(input, "targetCredential", "Target credential", 60) ?? targetRunner.credential;
  const basis = currentRef(leg);
  const target: AttributionRef = { team: targetTeam.id, runner: targetRunner.id, credential: targetCredential };
  requireRule(!sameRef(basis, target), "Proposed attribution is identical to the current attribution");
  const review: RelayReview = {
    id: `RR${state.version + 1}`,
    legId: leg.id,
    team: leg.team,
    leg: leg.leg,
    filedBy: actor,
    claim: { ...target, basis: { ...basis }, evidence: evidence.map((item) => item.id), reason },
  };
  state.reviews.push(review);
  meta.target = review.id;
  meta.detail = `Attribution review ${review.id} on ${leg.id}: ${basis.team}/${basis.runner} → ${target.team}/${target.runner}; evidence ${review.claim.evidence.join(", ")}`;
  return review;
}

function decideReview(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): RelayReview {
  const id = label(input.id, "Review");
  const review = state.reviews.find((item) => item.id === id);
  requireRule(review, "Unknown relay review", 404);
  requireRule(!review.decision, `Review ${id} has already been decided`);
  requireRule(actor.toLowerCase() !== review.filedBy.toLowerCase(), "An independent adjudicator is required");
  const outcome = input.outcome;
  requireRule(outcome === "accepted" || outcome === "denied", "Unknown decision outcome");
  const reason = label(input.reason, "Decision reason", 500);
  review.decision = { outcome, by: actor, reason, version: state.version + 1 };

  if (outcome === "denied") {
    meta.target = review.id;
    meta.detail = `Review ${id} denied by ${actor}: ${reason}`;
    return review;
  }

  // Acceptance applies the correction to THIS leg only. Re-check the basis so
  // a stale review cannot overwrite a newer attribution; and guard the target
  // slot against a different primary result.
  const leg = findLeg(state, review.legId);
  requireRule(sameRef(currentRef(leg), review.claim.basis),
    "The leg attribution changed after this review was filed; refile against the effective attribution", 409);
  const target: AttributionRef = {
    team: review.claim.team,
    runner: review.claim.runner,
    credential: review.claim.credential,
  };
  const conflict = state.legs.find((other) =>
    other.id !== leg.id && other.team === target.team && other.leg === review.leg);
  requireRule(!conflict, `Target slot ${target.team} leg ${review.leg} already has a primary result`);

  const change: AttributionChange = {
    ...target,
    from: currentRef(leg),
    version: state.version + 1,
    by: actor,
    reason,
    reviewId: review.id,
  };
  leg.attribution.push(change);
  leg.team = target.team;
  leg.runner = target.runner;
  leg.credential = target.credential;
  review.appliedVersion = state.version + 1;
  meta.target = review.id;
  meta.detail = `Review ${id} accepted: only ${leg.id} re-attributed to ${target.team}/${target.runner}; sibling legs untouched`;
  return review;
}

function publishRelay(state: RelayState, input: CommandInput, actor: string, meta: CommandMeta): RelayEdition {
  requireRule(state.teams.some((team) => team.status === "running"), "Start at least one team before publishing");
  const reason = label(input.reason, "Publication reason", 500);
  const board = projectRelay(state);
  const fingerprint = JSON.stringify({ board: board.teams, qualifiers: board.qualifiers });
  const last = state.editions.at(-1);
  if (last) {
    const previous = JSON.stringify({ board: last.board, qualifiers: last.qualifiers });
    requireRule(fingerprint !== previous, "No score change to publish");
  }
  const edition: RelayEdition = {
    number: state.editions.length + 1,
    version: state.version + 1,
    by: actor,
    reason,
    seats: state.meet.seats,
    teams: state.teams.filter((team) => team.status === "running").map((team) => team.id),
    qualifiers: board.qualifiers,
    board: board.teams,
  };
  state.editions.push(edition);
  meta.target = `RE${edition.number}`;
  meta.detail = `Published relay edition ${edition.number} by ${actor}; qualifiers: ${edition.qualifiers.join(", ") || "none"}`;
  return edition;
}
