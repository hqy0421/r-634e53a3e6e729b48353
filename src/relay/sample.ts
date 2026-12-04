import { applyRelayCommand } from "./commands.ts";
import { RELAY_DOMAIN, RELAY_SCHEMA } from "./model.ts";
import type { RelayState } from "./model.ts";

/**
 * Synthetic East Pier three-leg relay meet (东码头三棒接力).
 *
 * The seed deliberately stages the headline cases from the race brief:
 *  - EP1's substitute 周牧 (R-ZHOU) covers leg 1 AND leg 3: two independent
 *    verified leg results, each keeping its own time.
 *  - EP1 leg 3 also has a verified same-leg camera supplement (evidence only).
 *  - EP3 has only two ratified legs and the smallest partial total, so the
 *    live/official qualification seats go to EP2 and EP1 instead.
 *  - EP4 carries a pending attribution review for the steward desk.
 *  - Edition 1 is published before any later correction.
 */
export function relaySample(): RelayState {
  const state: RelayState = {
    schema: RELAY_SCHEMA,
    domain: RELAY_DOMAIN,
    version: 0,
    meet: { id: "ep-relay", name: "东码头三棒接力", location: "East Pier · 东码头", legs: 3, seats: 2 },
    runners: {
      "R-LIN": { id: "R-LIN", name: "林岚", credential: "CR-EP1-01", kind: "regular", team: "EP1" },
      "R-CHEN": { id: "R-CHEN", name: "陈舟", credential: "CR-EP1-02", kind: "regular", team: "EP1" },
      "R-ZHAO": { id: "R-ZHAO", name: "赵屿", credential: "CR-EP1-03", kind: "regular", team: "EP1" },
      "R-ZHOU": { id: "R-ZHOU", name: "周牧（替补）", credential: "CR-SUB-ZHOU", kind: "substitute", team: "EP1" },
      "R-SUN": { id: "R-SUN", name: "孙潮", credential: "CR-EP2-01", kind: "regular", team: "EP2" },
      "R-QIAN": { id: "R-QIAN", name: "钱汐", credential: "CR-EP2-02", kind: "regular", team: "EP2" },
      "R-HE": { id: "R-HE", name: "何浪", credential: "CR-EP2-03", kind: "regular", team: "EP2" },
      "R-SUBWU": { id: "R-SUBWU", name: "吴涌（替补）", credential: "CR-SUB-WU", kind: "substitute", team: "EP2" },
      "R-GAO": { id: "R-GAO", name: "高灯", credential: "CR-EP3-01", kind: "regular", team: "EP3" },
      "R-LUO": { id: "R-LUO", name: "罗塔", credential: "CR-EP3-02", kind: "regular", team: "EP3" },
      "R-TANG": { id: "R-TANG", name: "唐岸", credential: "CR-EP3-03", kind: "regular", team: "EP3" },
      "R-MA": { id: "R-MA", name: "马远", credential: "CR-EP4-01", kind: "regular", team: "EP4" },
      "R-FENG": { id: "R-FENG", name: "冯起", credential: "CR-EP4-02", kind: "regular", team: "EP4" },
      "R-DU": { id: "R-DU", name: "杜衡", credential: "CR-EP4-03", kind: "regular", team: "EP4" },
    },
    teams: [
      { id: "EP1", name: "东码头疾风队", status: "scheduled", declared: { 1: "R-LIN", 2: "R-CHEN", 3: "R-ZHAO" } },
      { id: "EP2", name: "东码头潮汐队", status: "scheduled", declared: { 1: "R-SUN", 2: "R-QIAN", 3: "R-HE" } },
      { id: "EP3", name: "东码头灯塔队", status: "scheduled", declared: { 1: "R-GAO", 2: "R-LUO", 3: "R-TANG" } },
      { id: "EP4", name: "东码头港湾队", status: "scheduled", declared: { 1: "R-MA", 2: "R-FENG", 3: "R-DU" } },
    ],
    legs: [],
    supplements: [],
    reviews: [],
    editions: [],
    events: [],
  };

  const send = (kind: string, actor: string, fields: Record<string, unknown> = {}) =>
    applyRelayCommand(state, { kind, actor, baseVersion: state.version, ...fields });
  const timingLeg = (team: string, leg: number, runner: string, ms: number, source = `East Pier Loop ${leg}`) => {
    const recorded = send("record-leg", "Timing C", { team, leg, ms, runner, source }) as { id: string };
    send("verify-leg", "Timing D", { id: recorded.id });
    return recorded.id;
  };

  // Every team confirms its start; the declared line-up is frozen per team.
  for (const team of state.teams) send("start-team", "Grid desk", { team: team.id });

  // EP1: frequent substitute changes — 周牧 covers both leg 1 and leg 3.
  send("adjust-substitution", "Steward A", { team: "EP1", leg: 1, runner: "R-ZHOU", reason: "林岚赛前发热，替补周牧顶替第1棒" });
  timingLeg("EP1", 1, "R-ZHOU", 52100, "East Pier Loop 1");
  timingLeg("EP1", 2, "R-CHEN", 51800, "East Pier Loop 2");
  send("adjust-substitution", "Steward A", { team: "EP1", leg: 3, runner: "R-ZHOU", reason: "赵屿交接前扭伤，周牧兼跑第3棒" });
  const ep1Leg3 = timingLeg("EP1", 3, "R-ZHOU", 52400, "East Pier Loop 3");

  // Same-leg supplemental entry for EP1 leg 3: verified, but evidence only.
  const ep1Supplement = send("record-supplement", "Review Clerk", {
    team: "EP1", leg: 3, ms: 52455, runner: "R-ZHAO", credential: "CR-EP1-03",
    source: "Review camera", note: "复核镜头中第3棒交接凭证为赵屿；补录时间 52455 ms",
  }) as { id: string };
  send("verify-supplement", "Review Lead", { id: ep1Supplement.id });

  // EP2: a complete, clean team with the fastest full total.
  timingLeg("EP2", 1, "R-SUN", 50200);
  timingLeg("EP2", 2, "R-QIAN", 50400);
  timingLeg("EP2", 3, "R-HE", 50900);

  // EP3: only two ratified legs. Its partial total (95 900 ms) is the smallest,
  // but the missing leg 3 bars it from every qualification seat.
  timingLeg("EP3", 1, "R-GAO", 47800);
  timingLeg("EP3", 2, "R-LUO", 48100);

  // EP4: complete; a supplemental credential dispute is pending adjudication.
  timingLeg("EP4", 1, "R-MA", 53000);
  const ep4Leg2 = timingLeg("EP4", 2, "R-FENG", 53100);
  timingLeg("EP4", 3, "R-DU", 53200);
  const ep4Supplement = send("record-supplement", "Review Clerk", {
    team: "EP4", leg: 2, ms: 53120, runner: "R-DU", credential: "CR-EP4-03",
    source: "Review camera", note: "第2棒交接凭证疑似杜衡的 CR-EP4-03",
  }) as { id: string };
  send("verify-supplement", "Review Lead", { id: ep4Supplement.id });
  send("file-review", "Entry desk", {
    legId: ep4Leg2, evidence: [ep4Supplement.id],
    targetTeam: "EP4", targetRunner: "R-DU", targetCredential: "CR-EP4-03",
    reason: "交接镜头与凭证显示第2棒实际跑手为杜衡，请求改判该棒归属",
  });

  // Protected official edition 1.
  send("publish", "Results desk", { reason: "东码头三棒接力首轮核准发布" });

  return state;
}
