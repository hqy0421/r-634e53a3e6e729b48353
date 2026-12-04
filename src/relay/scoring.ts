import { requireRule } from "../tournament/model.ts";
import {
  currentRef,
  findRunner,
  sameRef,
} from "./model.ts";
import type {
  AttributionRef,
  LegResult,
  LegState,
  RelayReview,
  RelayState,
  Team,
} from "./model.ts";

export interface LegSlotView {
  leg: number;
  state: LegState;
  legId?: string;
  ms?: number;
  runner?: string;
  runnerName?: string;
  credential?: string;
  source?: string;
  recorder?: string;
  verifier?: string;
  verifiedVersion?: number;
  /** True when an accepted review changed this leg's effective attribution. */
  attributionChanged: boolean;
  /** Team the leg was first recorded against (may differ from current). */
  originTeam?: string;
  currentTeam?: string;
  /** Verified + unverified same-leg supplements attached as evidence. */
  supplementCount: number;
  verifiedSupplementCount: number;
}

export interface TeamBoardRow {
  id: string;
  name: string;
  status: Team["status"];
  declared: Record<number, string>;
  startedVersion?: number;
  legs: LegSlotView[];
  /** Number of legs carrying an independently verified (核准) primary result. */
  ratified: number;
  totalSlots: number;
  /** 齐棒: every leg has a ratified primary result with a runner + credential. */
  complete: boolean;
  /** Sum of ratified leg times — the only total that can rank a team. */
  totalMs: number;
  /** Sum of every recorded primary time (including not-yet-核准 readings). */
  recordedMs: number;
  bestMs: number | null;
  rank: number | null;
  qualified: boolean;
}

export interface RelayBoard {
  version: number;
  meet: RelayState["meet"];
  seats: number;
  teams: TeamBoardRow[];
  qualifiers: string[];
  /** Incomplete teams whose ratified partial total is the smallest in the meet. */
  fastestIncomplete: string[];
}

function slotView(state: RelayState, team: Team, legNo: number): LegSlotView {
  const leg = state.legs.find((item) => item.team === team.id && item.leg === legNo);
  const supplements = state.supplements.filter((item) => item.legId === leg?.id);
  if (!leg) {
    return {
      leg: legNo, state: "missing", attributionChanged: false,
      supplementCount: 0, verifiedSupplementCount: 0,
    };
  }
  const ratified = Boolean(leg.verifier);
  const runner = state.runners[leg.runner];
  return {
    leg: legNo,
    state: ratified ? "ratified" : "pending",
    legId: leg.id,
    ms: leg.ms,
    runner: leg.runner,
    runnerName: runner?.name,
    credential: leg.credential,
    source: leg.source,
    recorder: leg.recorder,
    verifier: leg.verifier,
    verifiedVersion: leg.verifiedVersion,
    attributionChanged: leg.attribution.length > 0,
    originTeam: leg.origin.team,
    currentTeam: leg.team,
    supplementCount: supplements.length,
    verifiedSupplementCount: supplements.filter((item) => item.verifier).length,
  };
}

export function projectRelay(state: RelayState): RelayBoard {
  const rows: TeamBoardRow[] = state.teams.map((team) => {
    const legs = Array.from({ length: state.meet.legs }, (_, index) => slotView(state, team, index + 1));
    const ratifiedLegs = legs.filter((slot) => slot.state === "ratified" && slot.runner && slot.credential);
    const totalMs = ratifiedLegs.reduce((sum, slot) => sum + (slot.ms ?? 0), 0);
    const recordedMs = legs.reduce((sum, slot) => sum + (slot.ms ?? 0), 0);
    const complete = ratifiedLegs.length === state.meet.legs;
    const bestMs = ratifiedLegs.length ? Math.min(...ratifiedLegs.map((slot) => slot.ms ?? Infinity)) : null;
    return {
      id: team.id, name: team.name, status: team.status, declared: { ...team.declared },
      startedVersion: team.startedVersion, legs,
      ratified: ratifiedLegs.length, totalSlots: state.meet.legs, complete,
      totalMs, recordedMs, bestMs, rank: null, qualified: false,
    };
  });

  // Complete (齐棒) teams rank on time; incomplete teams never receive a rank
  // or a seat, no matter how small their partial total is.
  const complete = rows.filter((row) => row.complete)
    .sort((a, b) => a.totalMs - b.totalMs
      || (a.bestMs ?? Infinity) - (b.bestMs ?? Infinity)
      || a.id.localeCompare(b.id, "en"));
  complete.forEach((row, index) => { row.rank = index + 1; });
  const qualifiers = complete.slice(0, state.meet.seats).map((row) => row.id);
  for (const row of rows) row.qualified = row.rank !== null && row.rank <= state.meet.seats;

  const incomplete = rows.filter((row) => !row.complete);
  const minPartial = incomplete.length ? Math.min(...incomplete.map((row) => row.totalMs)) : null;
  const fastestIncomplete = minPartial === null
    ? []
    : incomplete.filter((row) => row.totalMs === minPartial).map((row) => row.id);

  // Presentation order: ranked complete teams first, then incomplete teams by
  // their ratified partial time so the "fastest but short a leg" case is visible.
  const incompleteSorted = incomplete.sort((a, b) => a.totalMs - b.totalMs || a.id.localeCompare(b.id, "en"));
  return {
    version: state.version, meet: state.meet, seats: state.meet.seats,
    teams: [...complete, ...incompleteSorted], qualifiers, fastestIncomplete,
  };
}

export interface LegTrace {
  leg: LegResult;
  origin: AttributionRef;
  current: AttributionRef;
  changed: boolean;
  supplements: RelayState["supplements"];
  reviews: RelayReview[];
  runnerName: string;
}

export function legTrace(state: RelayState, legId: string): LegTrace {
  const leg = state.legs.find((item) => item.id === legId);
  requireRule(leg, "Unknown leg result", 404);
  return {
    leg,
    origin: { ...leg.origin },
    current: currentRef(leg),
    changed: leg.attribution.length > 0,
    supplements: state.supplements.filter((item) => item.legId === leg.id),
    reviews: state.reviews.filter((review) => review.legId === leg.id),
    runnerName: state.runners[leg.runner]?.name ?? leg.runner,
  };
}

export interface TeamTrace {
  team: Team;
  board: TeamBoardRow;
  startSnapshot?: AttributionRef[];
  substitutions: RelayState["events"];
  legs: LegTrace[];
  reviews: RelayReview[];
}

export function teamTrace(state: RelayState, teamId: string): TeamTrace {
  const team = state.teams.find((item) => item.id === teamId);
  requireRule(team, "Unknown relay team", 404);
  const board = projectRelay(state).teams.find((row) => row.id === teamId)!;
  const legs = state.legs
    .filter((leg) => leg.origin.team === teamId || leg.team === teamId)
    .sort((a, b) => a.leg - b.leg || a.createdAtVersion - b.createdAtVersion)
    .map((leg) => legTrace(state, leg.id));
  return {
    team,
    board,
    startSnapshot: team.startSnapshot ? team.startSnapshot.map((ref) => ({ ...ref })) : undefined,
    substitutions: state.events.filter((event) => event.kind === "adjust-substitution" && event.target === teamId),
    legs,
    reviews: state.reviews.filter((review) => review.team === teamId
      || state.legs.some((leg) => leg.id === review.legId && (leg.origin.team === teamId || leg.team === teamId))),
  };
}

export interface RunnerLegView {
  trace: LegTrace;
  /** Team the leg is currently credited to. */
  currentTeamName: string;
  /** Team the leg was originally recorded for. */
  originTeamName: string;
}

export interface RunnerTrace {
  runner: RelayState["runners"][string];
  /** Every leg the runner is currently the effective runner on. */
  legs: RunnerLegView[];
  /** Legs where this runner appears in an attribution change (claim/history). */
  history: RunnerLegView[];
}

export function runnerTrace(state: RelayState, runnerId: string): RunnerTrace {
  const runner = findRunner(state, runnerId);
  const teamName = (id: string) => state.teams.find((team) => team.id === id)?.name ?? id;
  const toView = (leg: LegResult): RunnerLegView => ({
    trace: legTrace(state, leg.id),
    currentTeamName: teamName(leg.team),
    originTeamName: teamName(leg.origin.team),
  });
  const current = state.legs.filter((leg) => leg.runner === runnerId).map(toView);
  const seen = new Set(current.map((view) => view.trace.leg.id));
  const historical = state.legs
    .filter((leg) => !seen.has(leg.id) && (
      leg.origin.runner === runnerId || leg.attribution.some((change) => change.runner === runnerId || change.from.runner === runnerId)))
    .map(toView);
  return { runner, legs: current, history: historical };
}

export interface ReviewView extends RelayReview {
  leg?: LegResult;
  evidenceItems: RelayState["supplements"];
  basisTeamName: string;
  targetTeamName: string;
  targetRunnerName: string;
  effectiveNow: boolean;
}

export function reviewView(state: RelayState, review: RelayReview): ReviewView {
  const leg = state.legs.find((item) => item.id === review.legId);
  const evidenceItems = review.claim.evidence
    .map((id) => state.supplements.find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  return {
    ...review,
    leg,
    evidenceItems,
    basisTeamName: state.teams.find((team) => team.id === review.claim.basis.team)?.name ?? review.claim.basis.team,
    targetTeamName: state.teams.find((team) => team.id === review.claim.team)?.name ?? review.claim.team,
    targetRunnerName: state.runners[review.claim.runner]?.name ?? review.claim.runner,
    effectiveNow: Boolean(leg && sameRef(currentRef(leg), review.claim.basis)),
  };
}

export function relayMeetView(state: RelayState) {
  const board = projectRelay(state);
  return {
    version: state.version,
    domain: state.domain,
    meet: state.meet,
    seats: state.meet.seats,
    runners: Object.values(state.runners),
    teams: board.teams,
    qualifiers: board.qualifiers,
    fastestIncomplete: board.fastestIncomplete,
    legs: state.legs,
    supplements: state.supplements,
    reviews: state.reviews.map((review) => reviewView(state, review)),
    editions: state.editions,
    events: state.events,
  };
}
