import { requireRule } from "../tournament/model.ts";

/**
 * East Pier three-leg relay (东码头三棒接力) domain.
 *
 * The relay is a separate bounded context from the circuit meet: a *team*
 * fields three *baton legs* (棒), and every leg result records the *actual
 * runner* who carried the baton together with their credential (凭证).
 *
 * The invariants enforced here are:
 *  - A runner (often a substitute) may cover two legs. Each leg is its own
 *    LegResult and keeps its own time; the two records never collapse.
 *  - A same-leg supplemental entry (LegSupplement) is evidence only: it never
 *    becomes a second leg result and never enters the score by itself.
 *  - A team qualifies for a seat only when all three legs are ratified
 *    (verified/核准). A team with two ratified legs is excluded even when its
 *    partial total is the fastest.
 *  - An accepted attribution review re-points exactly one LegResult at a
 *    (team, runner, credential). No other leg — including another leg run by
 *    the same person — is touched.
 *  - Every correction is appended to the ledger; original attributions,
 *    credentials, supplements and later-started teams stay queryable.
 */

export const RELAY_DOMAIN = "east-pier-relay" as const;
export const RELAY_SCHEMA = 1 as const;
export const DEFAULT_LEGS = 3;
export const MAX_MS = 9_000_000;
export const MAX_REASON = 500;

export type LegState = "ratified" | "pending" | "missing";

/** Who/what a leg is attributed to at a point in time. */
export interface AttributionRef {
  team: string;
  runner: string;
  credential: string;
}

export interface Runner {
  id: string;
  name: string;
  /** Official credential / identity token shown at the handoff (实际人选凭证). */
  credential: string;
  kind: "regular" | "substitute";
  /** Home team the runner is registered with. */
  team: string;
}

export interface Team {
  id: string;
  name: string;
  status: "scheduled" | "running";
  /** Planned line-up: leg number (1..legs) -> runner id, adjusted by substitutions. */
  declared: Record<number, string>;
  startedVersion?: number;
  startedBy?: string;
  /** Frozen declared line-up captured at start; later substitutions never rewrite it. */
  startSnapshot?: AttributionRef[];
}

/**
 * The authoritative result for one baton leg. There is at most one primary
 * LegResult per effective (team, leg) slot; attribution moves the record
 * between teams via accepted reviews instead of deleting or duplicating it.
 */
export interface LegResult {
  id: string;
  /** Current effective team attribution (the team the leg counts for). */
  team: string;
  leg: number;
  /** Leg time in milliseconds — the retained result for this leg. */
  ms: number;
  /** Current effective actual runner. */
  runner: string;
  /** Credential presented for this leg. */
  credential: string;
  source: string;
  recorder: string;
  /** Independent 核准 (ratification) operator; absent until verified. */
  verifier?: string;
  verifiedVersion?: number;
  createdAtVersion: number;
  /** Immutable attribution at first recording. */
  origin: AttributionRef;
  /** Applied re-attributions, oldest first. Current ref is the last `to`. */
  attribution: AttributionChange[];
}

export interface AttributionChange extends AttributionRef {
  /** Previous effective attribution. */
  from: AttributionRef;
  version: number;
  by: string;
  reason: string;
  reviewId: string;
}

/**
 * A supplemental same-leg entry (同棒补录). It participates in review as
 * evidence only; it is never scored as a leg and never replaces the primary
 * unless an accepted decision explicitly re-attributes the leg.
 */
export interface LegSupplement {
  id: string;
  /** The primary leg this supplement evidences (follows re-attribution). */
  legId: string;
  /** Team/leg context the supplement was recorded against. */
  team: string;
  leg: number;
  ms?: number;
  runner?: string;
  credential?: string;
  source: string;
  recorder: string;
  verifier?: string;
  verifiedVersion?: number;
  note?: string;
  createdAtVersion: number;
}

export interface AttributionClaim extends AttributionRef {
  /** Attribution the leg had when the review was filed (optimistic basis). */
  basis: AttributionRef;
  evidence: string[];
  reason: string;
}

export interface RelayReview {
  id: string;
  legId: string;
  /** Team context of the leg at filing. */
  team: string;
  leg: number;
  filedBy: string;
  claim: AttributionClaim;
  decision?: {
    outcome: "accepted" | "denied";
    by: string;
    reason: string;
    version: number;
  };
  /** Version at which an accepted claim was applied to the leg. */
  appliedVersion?: number;
}

/** Immutable published snapshot of the live board. */
export interface RelayEdition {
  number: number;
  version: number;
  by: string;
  reason: string;
  seats: number;
  /** Teams that had started when the edition was frozen. */
  teams: string[];
  qualifiers: string[];
  /** Serialised TeamBoardRow[] at publication time. */
  board: unknown[];
}

export interface RelayEvent {
  version: number;
  kind: string;
  actor: string;
  target?: string;
  detail?: string;
}

export interface RelayMeet {
  id: string;
  name: string;
  location: string;
  legs: number;
  seats: number;
}

export interface RelayState {
  schema: typeof RELAY_SCHEMA;
  domain: typeof RELAY_DOMAIN;
  version: number;
  meet: RelayMeet;
  runners: Record<string, Runner>;
  teams: Team[];
  legs: LegResult[];
  supplements: LegSupplement[];
  reviews: RelayReview[];
  editions: RelayEdition[];
  events: RelayEvent[];
}

export function currentRef(leg: LegResult): AttributionRef {
  return { team: leg.team, runner: leg.runner, credential: leg.credential };
}

export function sameRef(a: AttributionRef, b: AttributionRef): boolean {
  return a.team === b.team && a.runner === b.runner && a.credential === b.credential;
}

export function findTeam(state: RelayState, id: string): Team {
  const team = state.teams.find((item) => item.id === id);
  requireRule(team, "Unknown relay team", 404);
  return team;
}

export function findRunner(state: RelayState, id: string): Runner {
  const runner = state.runners[id];
  requireRule(runner, "Unknown runner", 404);
  return runner;
}

export function findLeg(state: RelayState, id: string): LegResult {
  const leg = state.legs.find((item) => item.id === id);
  requireRule(leg, "Unknown leg result", 404);
  return leg;
}

export function findSupplement(state: RelayState, id: string): LegSupplement {
  const item = state.supplements.find((row) => row.id === id);
  requireRule(item, "Unknown supplemental record", 404);
  return item;
}

/** The primary result occupying an effective (team, leg) slot, if any. */
export function legAtSlot(state: RelayState, teamId: string, legNo: number): LegResult | undefined {
  return state.legs.find((item) => item.team === teamId && item.leg === legNo);
}
