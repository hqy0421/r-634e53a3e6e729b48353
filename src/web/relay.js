/* East Pier three-leg relay referee desk — vanilla JS, no dependencies. */
let meet = null;
let pending = false;

const byId = (id) => document.getElementById(id);
const teamName = (id) => meet?.teams.find((team) => team.id === id)?.name ?? id;
const runnerName = (id) => meet?.runners.find((runner) => runner.id === id)?.name ?? id;
const status = (message, isError = false) => {
  const el = byId("status");
  el.textContent = message;
  el.style.color = isError ? "#8a1f1f" : "#775016";
};

function node(tag, value) {
  const element = document.createElement(tag);
  if (value !== undefined && value !== null) element.textContent = String(value);
  return element;
}

function table(headers, rows) {
  if (!rows.length) return node("p", "暂无记录。");
  const result = node("table");
  const header = result.createTHead().insertRow();
  for (const name of headers) header.append(node("th", name));
  const body = result.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.append(node("td", value));
  }
  return result;
}

function setOptions(select, options) {
  if (!select) return;
  const previous = select.value;
  select.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
  if (options.some(([id]) => id === previous)) select.value = previous;
}

async function request(path) {
  const response = await fetch(path);
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error ?? `请求失败 (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function postCommand(payload) {
  const response = await fetch("/api/relay/commands", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error ?? `命令被拒绝 (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function msText(ms) {
  return ms === undefined || ms === null ? "—" : `${ms} ms`;
}

function legChip(slot) {
  const chip = node("div");
  chip.className = `leg-chip ${slot.state}`;
  if (slot.state === "missing") {
    chip.append(node("strong", `第${slot.leg}棒 · 缺记录`));
    return chip;
  }
  const mark = slot.state === "ratified" ? "✓ 已核准" : "待核准";
  chip.append(node("strong", `第${slot.leg}棒 · ${slot.runnerName ?? slot.runner}`));
  chip.append(node("div", `${msText(slot.ms)} · ${mark}`));
  if (slot.credential) chip.title = `凭证 ${slot.credential} · 记录 ${slot.recorder ?? ""} · 核准 ${slot.verifier ?? "—"}`;
  if (slot.attributionChanged) {
    const badge = node("span", "已改判");
    badge.className = "badge warn";
    chip.append(" ", badge);
  }
  const trace = node("button", "追踪");
  trace.type = "button";
  trace.addEventListener("click", () => showLeg(slot.legId));
  chip.append(trace);
  return chip;
}

function renderSummary() {
  const box = byId("summary");
  box.replaceChildren(
    node("p", `${meet.meet.name}（${meet.meet.location}）· 每人三棒 · 晋级席位 ${meet.seats} · 台账版本 v${meet.version}`),
  );
  const qualifiers = node("p", "当前晋级：");
  for (const id of meet.qualifiers) {
    const badge = node("span", `${id} · ${teamName(id)}`);
    badge.className = "badge ok";
    qualifiers.append(badge, " ");
  }
  if (!meet.qualifiers.length) qualifiers.append(node("strong", "尚无齐棒团队"));
  box.append(qualifiers);
  const note = byId("incomplete-note");
  if (meet.fastestIncomplete.length) {
    note.textContent = `注意：${meet.fastestIncomplete.map((id) => `${id} ${teamName(id)}`).join("、")} 的已核准部分用时最短，但棒次未齐（只核准两棒或更少），按规则不给晋级席位。`;
  } else {
    note.textContent = "";
  }
}

function renderBoard() {
  const box = byId("board");
  box.replaceChildren();
  const result = node("table");
  const header = result.createTHead().insertRow();
  for (const name of ["名次", "团队", "齐棒/核准", "第1棒", "第2棒", "第3棒", "核准合计", "最快棒", "席位"]) {
    header.append(node("th", name));
  }
  const body = result.createTBody();
  for (const row of meet.teams) {
    const tr = body.insertRow();
    if (!row.complete) tr.className = "incomplete";
    tr.append(node("td", row.rank ?? "—"));
    const teamCell = node("td");
    teamCell.append(node("strong", `${row.id} · ${row.name}`));
    teamCell.append(node("div", row.status === "running" ? "已起跑" : "待起跑"));
    tr.append(teamCell);
    tr.append(node("td", `${row.ratified}/${row.totalSlots}${row.complete ? " · 齐棒" : " · 未齐"}`));
    for (const slot of row.legs) {
      const td = node("td");
      td.append(legChip(slot));
      tr.append(td);
    }
    tr.append(node("td", msText(row.complete ? row.totalMs : row.totalMs)));
    tr.append(node("td", row.bestMs === null ? "—" : msText(row.bestMs)));
    const seat = node("td");
    seat.append(node("span", row.qualified ? "晋级" : "—", row.qualified ? "seat-yes" : "seat-no"));
    tr.append(seat);
  }
  box.append(result);
}

function renderReviews() {
  const box = byId("reviews");
  box.replaceChildren(table(
    ["复核", "棒次", "提交人", "理由", "证据（已核准）", "主张归属", "裁决"],
    meet.reviews.map((review) => [
      review.id,
      `${review.legId} · 第${review.leg}棒`,
      review.filedBy,
      review.claim.reason,
      review.evidenceItems.map((item) => `${item.id}${item.verifier ? "✓" : "?"}`).join(", ") || "—",
      `${review.targetTeamName} / ${review.targetRunnerName}`,
      review.decision
        ? `${review.decision.outcome === "accepted" ? "接受" : "驳回"} · ${review.decision.by} · ${review.decision.reason}`
        : `待裁决（basis ${review.effectiveNow ? "有效" : "已变化"}）`,
    ]),
  ));
}

function renderEditions() {
  setOptions(byId("edition-select"), [...meet.editions].reverse().map((edition) =>
    [String(edition.number), `第 ${edition.number} 版 · v${edition.version} · ${edition.qualifiers.join(",") || "无晋级"}`]));
  const list = byId("editions-list");
  list.replaceChildren();
  for (const edition of [...meet.editions].reverse()) {
    const block = node("div");
    block.className = "trace-block";
    block.append(node("p", `第 ${edition.number} 版 · 版本 v${edition.version} · ${edition.by} · ${edition.reason}`));
    block.append(node("p", `冻结起跑团队：${edition.teams.join(", ") || "—"}；晋级：${edition.qualifiers.join(", ") || "无"}`));
    const button = node("button", `查看第 ${edition.number} 版明细`);
    button.type = "button";
    button.addEventListener("click", () => showEdition(edition.number));
    block.append(button);
    list.append(block);
  }
}

async function renderChronology() {
  const data = await request("/api/relay/chronology?limit=60");
  byId("chronology").replaceChildren(table(
    ["v", "操作", "操作员", "对象", "说明"],
    data.events.map((event) => [event.version, event.kind, event.actor, event.target ?? "—", event.detail ?? ""]),
  ));
}

function populateSelects() {
  const teamOptions = meet.teams.map((team) => [team.id, `${team.id} · ${team.name}`]);
  const runnerOptions = meet.runners.map((runner) => [runner.id, `${runner.id} · ${runner.name}（${runner.credential}）`]);
  document.querySelectorAll("[data-team-options]").forEach((select) => setOptions(select, teamOptions));
  document.querySelectorAll("[data-runner-options]").forEach((select) => {
    const options = select.hasAttribute("allow-empty") ? [["", "— 不填写 —"], ...runnerOptions] : runnerOptions;
    setOptions(select, options);
  });
  setOptions(byId("leg-select"), meet.legs.map((leg) =>
    [leg.id, `${leg.id} · ${teamName(leg.team)} 第${leg.leg}棒 · ${runnerName(leg.runner)} · ${leg.ms}ms`]));
  setOptions(byId("runner-select"), runnerOptions);
  setOptions(byId("team-select"), teamOptions);
  setOptions(byId("data-all-legs") ?? document.querySelector('[data-all-legs]'),
    meet.legs.map((leg) =>
      [leg.id, `${leg.id} · ${teamName(leg.team)} 第${leg.leg}棒 · ${runnerName(leg.runner)} · ${leg.ms}ms${leg.verifier ? " ✓核准" : " 待核"}`]));
  setOptions(document.querySelector('[data-unverified-legs]'),
    meet.legs.filter((leg) => !leg.verifier).map((leg) =>
      [leg.id, `${leg.id} · ${teamName(leg.team)} 第${leg.leg}棒 · ${leg.ms}ms · 记录 ${leg.recorder}`]));
  setOptions(document.querySelector('[data-unverified-supplements]'),
    meet.supplements.filter((item) => !item.verifier).map((item) =>
      [item.id, `${item.id} · ${item.team} 第${item.leg}棒 · ${item.source} · ${item.recorder}`]));
  setOptions(document.querySelector('[data-verified-supplements]'),
    meet.supplements.filter((item) => item.verifier).map((item) =>
      [item.id, `${item.id} · ${item.team} 第${item.leg}棒 · ${item.source} · 核准 ${item.verifier}`]));
  setOptions(document.querySelector('[data-pending-reviews]'),
    meet.reviews.filter((review) => !review.decision).map((review) =>
      [review.id, `${review.id} · ${review.legId} · 提交 ${review.filedBy}`]));
}

function renderLegTrace(trace) {
  const box = byId("leg-detail");
  box.replaceChildren();
  const leg = trace.leg;
  box.append(node("h4", `棒次 ${leg.id} · 第${leg.leg}棒 · ${msText(leg.ms)}`));
  box.append(table(["字段", "值"], [
    ["当前归属团队", `${leg.team} · ${teamName(leg.team)}`],
    ["实际跑手", `${leg.runner} · ${trace.runnerName}`],
    ["凭证", leg.credential],
    ["计时来源", leg.source],
    ["记录员 / 核准员", `${leg.recorder} / ${leg.verifier ?? "待核准"}`],
    ["原始归属", `${trace.origin.team} · ${teamName(trace.origin.team)} / ${trace.origin.runner}`],
  ]));
  const history = node("div");
  history.className = "trace-block";
  history.append(node("strong", "归属改判记录（只影响本棒）"));
  if (!trace.changed) history.append(node("p", "无改判：原始归属即当前归属。"));
  for (const change of leg.attribution) {
    history.append(node("p", `v${change.version} · ${change.by}：${change.from.team}/${change.from.runner} → ${change.team}/${change.runner}（凭证 ${change.credential}）· 复核 ${change.reviewId} · ${change.reason}`));
  }
  box.append(history);
  const ev = node("div");
  ev.className = "trace-block";
  ev.append(node("strong", "同棒补录证据（不单独计分）"));
  ev.append(table(["补录", "毫秒", "主张跑手", "来源", "记录/核准", "备注"],
    trace.supplements.map((item) => [
      item.id, msText(item.ms), item.runner ? `${item.runner} · ${runnerName(item.runner)}` : "—",
      item.source, `${item.recorder} / ${item.verifier ?? "未核准"}`, item.note ?? "—",
    ])));
  box.append(ev);
}

async function showLeg(id) {
  if (!id) return;
  try { renderLegTrace(await request(`/api/relay/leg?id=${encodeURIComponent(id)}`)); }
  catch (error) { byId("leg-detail").replaceChildren(node("p", error.message)); }
}

async function showRunner(id) {
  const box = byId("runner-detail");
  box.replaceChildren(node("p", "加载中…"));
  try {
    const trace = await request(`/api/relay/runner?id=${encodeURIComponent(id)}`);
    box.replaceChildren();
    box.append(node("h4", `${trace.runner.name}（${trace.runner.id}）· 凭证 ${trace.runner.credential} · ${trace.runner.kind === "substitute" ? "替补" : "正式"}`));
    const rows = trace.legs.map((view) => [
      view.trace.leg.id, `第${view.trace.leg.leg}棒`, msText(view.trace.leg.ms),
      `${view.currentTeamName}（${view.trace.leg.team}）`,
      `${view.originTeamName}`,
      view.trace.leg.verifier ? "已核准" : "待核准",
    ]);
    box.append(table(["棒记录", "棒次", "成绩", "当前归属队", "原始归属队", "核准"], rows));
    if (trace.history.length) {
      box.append(node("p", `另有 ${trace.history.length} 条历史归属涉及该跑手，见棒次追踪。`));
    }
  } catch (error) { box.replaceChildren(node("p", error.message)); }
}

async function showTeam(id) {
  const box = byId("team-detail");
  box.replaceChildren(node("p", "加载中…"));
  try {
    const trace = await request(`/api/relay/team?id=${encodeURIComponent(id)}`);
    box.replaceChildren();
    box.append(node("h4", `${trace.team.id} · ${trace.team.name} · ${trace.team.status === "running" ? "已起跑" : "待起跑"}`));
    box.append(table(["棒次", "当前棒记录", "实际跑手", "凭证", "成绩", "状态"],
      trace.board.legs.map((slot) => [
        `第${slot.leg}棒`, slot.legId ?? "—", slot.runnerName ?? "—", slot.credential ?? "—",
        msText(slot.ms), slot.state === "ratified" ? "已核准" : slot.state === "pending" ? "待核准" : "缺记录",
      ])));
    if (trace.startSnapshot) {
      const snap = node("div");
      snap.className = "trace-block";
      snap.append(node("strong", "起跑时冻结的申报阵容"));
      snap.append(table(["棒次", "申报跑手", "凭证"],
        trace.startSnapshot.map((ref, index) => [`第${index + 1}棒`, `${ref.runner} · ${runnerName(ref.runner)}`, ref.credential])));
      box.append(snap);
    }
    if (trace.substitutions.length) {
      const subs = node("div");
      subs.className = "trace-block";
      subs.append(node("strong", "替补调整留痕"));
      subs.append(table(["版本", "裁判", "说明"], trace.substitutions.map((event) => [event.version, event.actor, event.detail])));
      box.append(subs);
    }
  } catch (error) { box.replaceChildren(node("p", error.message)); }
}

async function showEdition(number) {
  const box = byId("edition-detail");
  box.replaceChildren(node("p", "加载中…"));
  try {
    const data = await request(`/api/relay/publication?edition=${encodeURIComponent(number)}`);
    const edition = data.edition;
    box.replaceChildren(
      node("h4", `第 ${edition.number} 版快照 · ${edition.by} · ${edition.reason}`),
      node("p", `晋级席位（${edition.seats}）：${edition.qualifiers.join(", ") || "无"}`),
      table(["名次", "团队", "核准", "合计 ms", "齐棒", "晋级"],
        edition.board.map((row) => [row.rank ?? "—", `${row.id} ${row.name}`, `${row.ratified}/${row.totalSlots}`,
          row.totalMs, row.complete ? "是" : "否", row.qualified ? "是" : "否"])),
    );
  } catch (error) { box.replaceChildren(node("p", error.message)); }
}

async function refresh() {
  meet = await request("/api/relay/meet");
  renderSummary();
  renderBoard();
  renderReviews();
  renderEditions();
  populateSelects();
  await renderChronology().catch((error) => status(error.message, true));
}

function wirePickers() {
  document.querySelectorAll("form[data-pick]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const id = new FormData(form).get("id") ?? new FormData(form).get("edition");
      const kind = form.dataset.pick;
      if (kind === "leg") showLeg(String(id));
      if (kind === "runner") showRunner(String(id));
      if (kind === "team") showTeam(String(id));
      if (kind === "edition") showEdition(String(id));
    });
  });
  byId("refresh-board").addEventListener("click", () => refresh().then(() => status("已刷新")).catch((e) => status(e.message, true)));
}

function wireCommands() {
  document.querySelectorAll("form[data-relay-command]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (pending || !meet) return;
      const kind = form.dataset.relayCommand;
      const fields = Object.fromEntries(new FormData(form));
      for (const key of ["leg", "ms"]) if (key in fields && fields[key] !== "") fields[key] = Number(fields[key]);
      for (const [key, value] of Object.entries(fields)) if (value === "") delete fields[key];
      if (kind === "file-review" && fields.evidence) fields.evidence = [fields.evidence];
      pending = true;
      form.querySelector("button").disabled = true;
      try {
        const result = await postCommand({ kind, baseVersion: meet.version, ...fields });
        await refresh();
        status(`命令 ${kind} 已接受（台账 v${result.version}）`);
      } catch (error) {
        if (error.status === 409) {
          try { await refresh(); } catch (refreshError) { status(refreshError.message, true); }
        }
        status(error.message, true);
      } finally {
        pending = false;
        form.querySelector("button").disabled = false;
      }
    });
  });
}

wirePickers();
wireCommands();
refresh().then(() => status("台账已加载，可开始裁判操作。")).catch((error) => status(error.message, true));
