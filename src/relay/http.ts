import { requireRule } from "../tournament/model.ts";
import { legTrace, projectRelay, relayMeetView, runnerTrace, teamTrace } from "./scoring.ts";
import type { RelayState } from "./model.ts";

function readFields(input: URLSearchParams, ...allowed: string[]) {
  const fields = new Set(allowed);
  const values: Record<string, string> = Object.create(null);
  for (const [key, value] of input.entries()) {
    requireRule(fields.has(key) && !(key in values) && value.trim().length > 0,
      `Invalid or repeated query field ${key}`, 400);
    requireRule(value.length <= 200, `Query field ${key} is too long`, 400);
    values[key] = value.trim();
  }
  return values;
}

function required(value: string | undefined, name: string): string {
  requireRule(value, `Missing ${name}`, 400);
  return value;
}

function positiveInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  requireRule(/^\d+$/.test(value) && Number.isSafeInteger(+value) && +value >= 1, `Invalid ${name}`, 400);
  return +value;
}

export function relayRouteAvailable(pathname: string): boolean {
  return pathname.startsWith("/api/relay/");
}

/** Read-only relay reports. Writes go through POST /api/relay/commands. */
export function serveRelay(state: RelayState, url: URL): unknown {
  const path = url.pathname;

  if (path === "/api/relay/meet") return relayMeetView(state);

  if (path === "/api/relay/board") return projectRelay(state);

  if (path === "/api/relay/team") {
    const values = readFields(url.searchParams, "id");
    return teamTrace(state, required(values.id, "id"));
  }

  if (path === "/api/relay/leg") {
    const values = readFields(url.searchParams, "id", "team", "leg");
    if (values.id) return legTrace(state, values.id);
    const teamId = required(values.team, "team");
    const legNo = positiveInt(values.leg, "leg");
    requireRule(legNo !== undefined && legNo <= state.meet.legs, "Invalid leg", 400);
    const leg = state.legs.find((item) => item.team === teamId && item.leg === legNo);
    requireRule(leg, "Unknown leg result", 404);
    return legTrace(state, leg.id);
  }

  if (path === "/api/relay/runner") {
    const values = readFields(url.searchParams, "id");
    return runnerTrace(state, required(values.id, "id"));
  }

  if (path === "/api/relay/publication") {
    const values = readFields(url.searchParams, "edition");
    const number = positiveInt(values.edition, "edition") ?? state.editions.at(-1)?.number;
    requireRule(number !== undefined, "This relay meet has no official edition", 404);
    const edition = state.editions.find((item) => item.number === number);
    requireRule(edition, "Unknown relay edition", 404);
    return { version: state.version, edition };
  }

  if (path === "/api/relay/chronology") {
    const values = readFields(url.searchParams, "actor", "kind", "before", "limit");
    const query = values.actor?.toLowerCase();
    const limit = positiveInt(values.limit, "limit") ?? 25;
    const before = positiveInt(values.before, "before");
    const matched = state.events.filter((event) =>
      (!query || event.actor.toLowerCase().includes(query))
      && (!values.kind || event.kind === values.kind)
      && (before === undefined || event.version < before));
    const events = [...matched].reverse().slice(0, Math.min(limit, 100));
    return { version: state.version, matched: matched.length, events };
  }

  requireRule(false, "Unknown relay report", 404);
}
