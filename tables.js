// tables.js — table + formula cards (infusion calculator, adrenaline infusions, phenytoin loading, anaemia & iron, Hunter criteria, toxidromes).
// A card has inputs[], tables[] { title, head[], rows[][], s, d, note }, formulas[] { id, name, expr, vars, units }, optional components[] (read-only bands).
// Loaded by app.js, which passes its helpers in. The pure functions (planFormulas, solve, fmt) are exported for tests/tables.test.mjs.
// A formula is calculated only when its right-hand side is plain arithmetic over its own declared vars (√ ∛ max min allowed),
// or a list of cut-points chosen by sex / one number ("F 1.5 · M ≥ 40 y 2.0 · M < 40 y 2.5 mm"); anything else is shown as text.
import { evalExpr } from "./anthro.js";

/* ===================================== pure helpers ===================================== */
const norm = s => String(s).replace(/[−–—]/g, "-").replace(/[×·]/g, "*").replace(/÷/g, "/");
// left side "mL/h", "conc (mcg/mL)", "mg" -> the variable name another formula would use for it ("mlh", "conc", "mg")
export const lhsKey = lhs => { const t = String(lhs).replace(/\(.*?\)/g, "").trim(); return /^mL\s*\/\s*h$/i.test(t) ? "mlh" : /^[A-Za-z_]\w*$/.test(t) ? t : null; };
// A var whose declared unit is "M/F" is categorical (sex): it takes "M" or "F", not a number.
const isCat = u => /^\s*M\s*\/\s*F\s*$/i.test(String(u || ""));
const FNS = ["sqrt", "cbrt", "max", "min", "abs", "ln", "log10"];
const CMP = { "<": (a, b) => a < b, "≤": (a, b) => a <= b, ">": (a, b) => a > b, "≥": (a, b) => a >= b };
// One case of a cut-point list: [M|F] [cmp limit unit[:]] [cmp] value [unit] — "F 1.5", "M ≥ 40 y 2.0", "< 6 mo: < 490 ms"
const CASE_RE = /^(?:([MF])\s+)?(?:([<≤>≥])\s*(\d+(?:\.\d+)?)\s*([a-z]+)?\s*:?\s*)?([<≤>≥])?\s*(\d+(?:\.\d+)?)\s*([a-z%]+)?$/i;
// Cut-points chosen by sex and/or one numeric var, cases separated by " · " and read in order (first match wins).
// Not calculated (null) unless every case parses, at least one case has a condition, and a condition's unit matches the var's declared unit.
export function planCases(f) {
  const parts = String(f.expr || "").split(/\s+·\s+/); if (parts.length < 2) return null;
  const vars = f.vars || {}, keys = Object.keys(vars), cat = keys.find(k => isCat(vars[k])), numv = keys.filter(k => k !== cat), cases = [];
  for (const s of parts) {
    const m = s.trim().match(CASE_RE); if (!m) return null;
    const [, sex, op, lim, cu, pre, val, vu] = m;
    if (sex && !cat) return null;
    if (op) { if (numv.length !== 1) return null; const u = String(vars[numv[0]]).trim().toLowerCase(); if (cu && u && cu.toLowerCase() !== u) return null; }
    cases.push({ sex: sex ? sex.toUpperCase() : null, op: op || null, lim: op ? +lim : null, pre: pre || "", val: +val, raw: val, unit: vu || "" });
  }
  if (!cases.some(c => c.sex || c.op)) return null;
  const used = [...(cases.some(c => c.sex) ? [cat] : []), ...(cases.some(c => c.op) ? [numv[0]] : [])];
  return { id: f.id, calc: true, kind: "cases", lhs: "", out: null, cases, cat, num: numv[0], vars: used, unit: f.units || cases.map(c => c.unit).find(Boolean) || "" };
}
// First case whose conditions hold. A case that cannot be decided yet (sex or the number not entered) stops the search: null.
export function pickCase(p, values, cats) {
  for (const c of p.cases) {
    if (c.sex) { const s = cats[p.cat]; if (!s) return null; if (s !== c.sex) continue; }
    if (c.op) { const x = values[p.num]; if (!Number.isFinite(x)) return null; if (!CMP[c.op](x, c.lim)) continue; }
    return c;
  }
  return null;
}
// Split "lhs = rhs" and decide whether the rhs can be evaluated: every identifier must be one of f.vars (matched without case) or a function.
export function planFormula(f) {
  const cp = planCases(f); if (cp) return cp;
  const expr = String(f.expr || ""), eq = expr.indexOf("="); // no "=" (e.g. Mentzer "MCV ÷ RBC"): the whole text is the right side
  const lhs = eq < 0 ? "" : expr.slice(0, eq).trim(); let rhs = (eq < 0 ? expr : expr.slice(eq + 1)).trim();
  const keys = Object.keys(f.vars || {}), byLower = Object.fromEntries(keys.map(k => [k.toLowerCase(), k])), unit = k => String(f.vars[k] ?? "").trim();
  if (keys.some(k => isCat(f.vars[k]))) return { id: f.id, calc: false };
  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  if ("mlh" in byLower) rhs = rhs.replace(/\bmL\s*\/\s*h\b/g, "mlh"); // "mL/h × conc" when the declared var is mlh
  // a compound unit written in place of its var: "µmol/L = µg/dL ÷ 20.7" with bll in µg/dL -> "bll ÷ 20.7" (only when one var has that unit)
  keys.forEach(k => { const u = unit(k); if (/\//.test(u) && keys.filter(x => unit(x) === u).length === 1) rhs = rhs.split(u).join(` ${k} `); });
  // a var's own unit written after it: "height cm × weight kg" -> "height × weight"
  keys.forEach(k => { const u = unit(k); if (u && u !== "date") rhs = rhs.replace(new RegExp(`(^|[^\\w])(${reEsc(k)})\\s+${reEsc(u)}(?![\\w])`, "gi"), "$1$2"); });
  const dates = keys.filter(k => unit(k) === "date");
  if (dates.length) rhs = rhs.replace(/(\d+(?:\.\d+)?)\s*(?:days?|d)\b/g, "$1").replace(/\s*\([^()]*=[^()]*\)\s*$/, ""); // "EDD − 280 days" -> "EDD − 280"; drop a "(= +1 year − 3 months + 7 days)" remark
  if (/[<>≤≥=↑↓]/.test(rhs) || /\b(AND|OR)\b/.test(rhs)) return { id: f.id, calc: false };
  rhs = rhs.replace(/([√∛])\s*(\([^()]*\)|[A-Za-z_]\w*|\d+(?:\.\d+)?)/g, (_, r, x) => `${r === "√" ? "sqrt" : "cbrt"}(${x})`); // √RR -> sqrt(RR), ∛RR -> cbrt(RR)
  // a var followed only by describing words up to the next operator stands for the var: "300 ÷ large squares R–R" -> "300 ÷ large", "STE ÷ S depth" -> "STE ÷ S"
  [...keys].sort((a, b) => b.length - a.length).forEach(k => {
    rhs = rhs.replace(new RegExp(`(^|[^\\w])(${k.replace(/\W/g, "\\$&")})((?:\\s+[A-Za-z][A-Za-z0-9–-]*)+)(?=\\s*$)`), (m, pre, key, words) =>
      words.trim().split(/\s+/).some(w => w.toLowerCase() in byLower || FNS.includes(w.toLowerCase())) ? m : pre + key);
  });
  const fnAt = (s, i, id) => FNS.includes(id.toLowerCase()) && /^\s*\(/.test(s.slice(i + id.length));
  const n = norm(rhs), ids = [], fnOk = [];
  n.replace(/[A-Za-z_][A-Za-z_0-9]*/g, (id, i) => { (fnAt(n, i, id) ? fnOk : ids).push(id); return id; });
  if (!ids.length || ids.some(i => !(i.toLowerCase() in byLower))) return { id: f.id, calc: false };
  rhs = n.replace(/[A-Za-z_][A-Za-z_0-9]*/g, (id, i) => fnAt(n, i, id) ? id.toLowerCase() : byLower[id.toLowerCase()]);
  const vars = [...new Set(ids.map(i => byLower[i.toLowerCase()]))];
  try { evalExpr(rhs, Object.fromEntries(vars.map(v => [v, 1]))); } catch { return { id: f.id, calc: false }; }
  // with date vars the result is a date (EDD − 280) or a number of days (today − LMP): moving every date by 1000 days moves a date result by 1000
  let rkind = null;
  const dv = vars.filter(v => dates.includes(v));
  if (dv.length) {
    const at = s => evalExpr(rhs, Object.fromEntries(vars.map(v => [v, (dates.includes(v) ? 20000 + s : 7)])));
    const shift = at(1000) - at(0);
    if (Math.abs(shift - 1000) < 1e-9) rkind = "date"; else if (Math.abs(shift) < 1e-9) rkind = "days"; else return { id: f.id, calc: false };
  }
  return { id: f.id, calc: true, lhs, out: lhsKey(lhs), rhs, vars, rkind };
}
// All formulas of a card. A value feeds other formulas only when exactly one formula produces that name (four "mL/h" formulas feed nothing).
// A result named like another formula's var in other letter case ("LMP" vs lmp) feeds that var.
export function planFormulas(formulas = []) {
  const plans = formulas.map(planFormula), count = {};
  const varKeys = Object.fromEntries(formulas.flatMap(f => Object.keys(f.vars || {})).map(k => [k.toLowerCase(), k]));
  plans.forEach(p => { if (p.calc && p.out && !Object.values(varKeys).includes(p.out) && varKeys[p.out.toLowerCase()]) p.out = varKeys[p.out.toLowerCase()]; });
  plans.forEach(p => { if (p.calc && p.out) count[p.out] = (count[p.out] || 0) + 1; });
  plans.forEach(p => { p.feeds = !!(p.calc && p.out && count[p.out] === 1); });
  return plans;
}
// a date typed as yyyy-mm-dd becomes a day number (days since 1970-01-01, UTC); day numbers format back to yyyy-mm-dd
export const dayNum = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? "").trim()); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 : NaN; };
export const fmtDate = n => Number.isFinite(n) ? new Date(Math.round(n) * 864e5).toISOString().slice(0, 10) : "—";
export const fmtDays = n => { if (!Number.isFinite(n)) return "—"; const d = Math.round(n); return `${Math.floor(d / 7)} w ${d % 7} d (${d} days)`; };
const pos = v => { if (v === "" || v == null) return NaN; const dn = dayNum(v); if (Number.isFinite(dn)) return dn; const n = +v; return Number.isFinite(n) && n >= 0 ? n : NaN; }; // 0 is allowed (0 mL syrup); a division by 0 gives no result
// Values typed by the user win; a blank var takes the value of the single formula that produces it.
// Returns { values, cats, derived, results, picked } — picked[id] is the chosen case of a cut-point formula.
export function solve(plans, typed = {}) {
  const values = {}, cats = {}, derived = {}, results = {}, picked = {};
  Object.entries(typed).forEach(([k, v]) => { const s = String(v ?? "").trim().toUpperCase(); if (s === "M" || s === "F") { cats[k] = s; return; } const n = pos(v); if (Number.isFinite(n)) values[k] = n; });
  for (let pass = 0; pass < plans.length + 1; pass++) {
    let changed = false;
    plans.forEach(p => {
      if (!p.calc) return;
      if (p.kind === "cases") { const c = pickCase(p, values, cats); picked[p.id] = c; results[p.id] = c ? c.val : NaN; return; }
      const ready = p.vars.every(v => Number.isFinite(values[v]));
      const r = ready ? evalExpr(p.rhs, values) : NaN;
      results[p.id] = Number.isFinite(r) && r >= 0 ? r : NaN;
      if (p.feeds && Number.isFinite(results[p.id]) && !Number.isFinite(pos(typed[p.out])) && values[p.out] !== results[p.id]) { values[p.out] = results[p.id]; derived[p.out] = p.id; changed = true; }
    });
    if (!changed) break;
  }
  return { values, cats, derived, results, picked };
}
// 3 significant figures, never fewer than the whole number: 0.18 · 2.5 · 41.7 · 1400
export const fmt = x => !Number.isFinite(x) ? "—" : Math.abs(x) >= 100 ? String(Math.round(x)) : String(+x.toPrecision(3));

/* ===================================== card module ===================================== */
export function createTableCards(H) {
  const { S, esc, $, $$, cardHeader, scPdfRows, srcCheck, scRef, scDag, TYPE_LABEL, app } = H;
  const V = () => S.sc.v;
  const mark = it => `${scDag(it?.d)}${it?.s ? scRef(it.s) : ""}`;
  const lvl = l => ({ blue: "grey", grey: "grey", green: "green", amber: "amber", orange: "orange", red: "red", purple: "purple" }[l] || "grey");
  const card = (title, inner, extra = "") => `<section class="card"><h2 class="ctitle">${esc(title)}${extra}</h2>${inner}</section>`;

  function inputsHtml(d, plans) {
    const need = [...new Set(plans.filter(p => p.calc).flatMap(p => p.vars))];
    if (!need.length) return "";
    const fu = {}; plans.filter(p => p.calc).forEach(p => { const f = d.formulas.find(x => x.id === p.id); p.vars.forEach(k => { fu[k] ||= String(f.vars?.[k] ?? ""); }); });
    const info = {}; (d.inputs || []).forEach(i => { info[i.id] = { label: i.label, unit: i.unit }; });
    // an input whose unit offers a choice ("y / mo") takes the unit the formula needs ("mo")
    Object.entries(info).forEach(([k, i]) => { if (fu[k] && /\s\/\s/.test(i.unit || "") && !/\//.test(fu[k])) i.unit = fu[k]; });
    // a var not in inputs[] is labelled by its key, or by its unit when that is a description ("large squares", "QRS count")
    d.formulas.forEach(f => Object.entries(f.vars || {}).forEach(([k, u]) => { info[k] ||= /^[a-z]+(\s+[a-z]+)+$/i.test(String(u)) ? { label: u[0].toUpperCase() + u.slice(1), unit: "" } : { label: k, unit: u }; }));
    const order = [...(d.inputs || []).map(i => i.id).filter(k => need.includes(k)), ...need.filter(k => !(d.inputs || []).some(i => i.id === k))];
    const isDate = k => S.sc.dates.has(k);
    if (isDate("today") && V().today == null) { const n = new Date(); V().today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`; } // date var "today" starts at today
    const one = k => isDate(k)
      ? `<label class="ni"><span class="nl">${esc(info[k].label)}</span><span class="inp"><input type="date" data-tv="${esc(k)}" value="${esc(V()[k] ?? "")}" autocomplete="off"></span><span class="sub2" data-tauto="${esc(k)}"></span></label>`
      : isCat(info[k].unit) || isCat(fu[k])
      ? `<fieldset class="rg compact ni"><legend class="rgl nl">${esc(info[k].label)}</legend>${[["M", "Male"], ["F", "Female"]].map(([v, t]) =>
        `<label class="ro"><input type="radio" name="tv-${esc(k)}" data-tv="${esc(k)}" value="${v}"${V()[k] === v ? " checked" : ""}>${t}</label>`).join("")}</fieldset>`
      : `<label class="ni"><span class="nl">${esc(info[k].label)}</span><span class="inp"><input type="number" inputmode="decimal" step="any" min="0" data-tv="${esc(k)}" value="${esc(V()[k] ?? "")}" autocomplete="off"><em>${esc(info[k].unit || "")}</em></span><span class="sub2" data-tauto="${esc(k)}"></span></label>`;
    return card("Calculate", `<div class="pin"><div class="ngrid">${order.map(one).join("")}</div>
      <div id="tc-out" aria-live="polite"></div><div class="toolrow" style="justify-content:flex-start"><button class="clr" data-treset>Clear</button></div></div>`);
  }
  // no units given: a sum (no × ÷) of vars that share one unit has that unit — Sokolow "SV1 + max(RV5, RV6)" is in mm
  const sumUnit = (f, p) => { const u = new Set(p.vars.map(v => String(f.vars?.[v] ?? "").trim())); return !/[*/]/.test(p.rhs || "") && u.size === 1 ? [...u][0] : ""; };
  function outHtml(d, plans) {
    const { results, values, cats, picked } = solve(plans, V());
    return plans.filter(p => p.calc).map(p => { const f = d.formulas.find(x => x.id === p.id), r = results[p.id], c = picked[p.id];
      const miss = p.vars.filter(v => !Number.isFinite(values[v]) && !cats[v]);
      const shown = p.kind === "cases" ? (c ? `<b>${esc(`${c.pre ? c.pre + " " : ""}${c.raw}`)}</b> ${esc(p.unit)}` : "—") : !Number.isFinite(r) ? "—" : p.rkind === "date" ? `<b>${esc(fmtDate(r))}</b>` : p.rkind === "days" ? `<b>${esc(fmtDays(r))}</b>` : `<b>${esc(fmt(r))}</b> ${esc(f.units || p.lhs || sumUnit(f, p))}`;
      const why = Number.isFinite(r) ? "" : miss.length ? ` · enter ${miss.map(esc).join(", ")}` : p.kind === "cases" ? " · no cut-point listed for these values" : "";
      return `<div class="sbn l-grey"><b>${esc(f.name)}</b> <span class="zv">${shown}</span>${mark(f)}
        <div class="sub2"><code>${esc(f.expr)}</code>${typeof f.range === "string" && f.range ? ` · ${esc(f.range)}` : ""}${why}</div></div>`; }).join("");
  }
  const tableHtml = t => card(t.title, `<div class="tscroll"><table class="dtab"><thead><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${t.rows.map(r =>
    `<tr>${r.map((c, k) => k ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`).join("")}</tr>`).join("")}</tbody></table></div>${t.note ? `<p class="hint" style="padding:6px 14px 12px">${esc(t.note)}</p>` : ""}`, mark(t));
  const compHtml = c => card(c.name, `<ul class="items bands">${c.items.map(it => `<li class="band lvl-${esc(it.level || "green")} on"><span class="rng">${esc(it.band ?? it.score ?? "")}</span><div class="body"><span class="txt">${esc(it.label || it.t)}${mark(it)}</span></div></li>`).join("")}</ul>`,
    `${c.range ? ` <span class="cs2">${esc(c.range)}</span>` : ""}${mark(c)}`);

  async function render(id, e, d) {
    if (!S.sc || S.sc.id !== id) { S.sc = { id, d, e, v: {}, kind: "tables", cor: new Set() }; const w = srcCheck(d); if (w.length) console.warn(`Card ${id}:\n - ` + w.join("\n - ")); }
    S.sc.d = d; S.sc.e = e; S.sc.kind = "tables";
    const plans = S.sc.plans = planFormulas(d.formulas);
    S.sc.dates = new Set([...(d.inputs || []).filter(i => i.unit === "date").map(i => i.id), ...d.formulas.flatMap(f => Object.entries(f.vars || {}).filter(([, u]) => u === "date").map(([k]) => k))]); // vars typed as dates
    const textOnly = d.formulas.filter((f, i) => !plans[i].calc);
    app.innerHTML = cardHeader(d, TYPE_LABEL[d.type] || "Card").replace("{{extra}}", "") + `<main class="fade scorepage sc22 vit" id="tables22"><p class="hint">${esc(d.setting)} · ${esc(d.hospital)} · updated ${esc(d.updated)}. ${esc(d.dagger_note || "")}</p>
      ${d.top_question ? `<div class="sbn l-amber"><b>${esc(d.top_question.t)}</b>${mark(d.top_question)}</div>` : ""}
      ${inputsHtml(d, plans)}
      ${(d.components || []).map(compHtml).join("")}
      ${(d.tables || []).map(tableHtml).join("")}
      ${textOnly.length ? card("Doses and rules", `<ul class="items">${textOnly.map(f => `<li><div class="body"><span class="txt"><b>${esc(f.name)}</b> — ${esc(f.expr)}${f.range ? ` · ${esc(f.range)}` : ""}${mark(f)}</span></div></li>`).join("")}</ul>`) : ""}
      ${(d.interpretation_stg || []).length ? card("Interpretation", `<ul class="items bands">${d.interpretation_stg.map(b => `<li class="band lvl-${esc(lvl(b.level))} on"><div class="body"><span class="txt">${esc(b.t)}${mark(b)}</span></div></li>`).join("")}</ul>`) : ""}
      ${(d.notes || []).length ? `<details class="vfoot"><summary>Notes (${d.notes.length})</summary><ul class="items">${d.notes.map(n => `<li><div class="body"><span class="txt">${esc(n.t)}${mark(n)}</span></div></li>`).join("")}</ul></details>` : ""}
      <details class="vfoot"><summary>Formulas (${d.formulas.length})</summary><ul class="items">${d.formulas.map(f => `<li><div class="body"><span class="txt"><b>${esc(f.name)}</b> — <code>${esc(f.expr)}</code>${f.units ? ` (${esc(f.units)})` : ""}${mark(f)}</span></div></li>`).join("")}</ul></details>
      <details class="vfoot"><summary>Sources</summary><ul class="items">${(d.sources || []).map(s => `<li><div class="body"><span class="txt"><b>${esc(s.id)}</b> — ${esc(s.title)}${s.url ? ` · <a class="ref" href="${esc(s.url)}" target="_blank" rel="noopener">open online</a>` : ""}</span></div></li>`).join("")}</ul>${await scPdfRows(d)}</details>
      ${e?.pdf ? `<div class="toolrow" style="justify-content:flex-start;padding:0 4px"><a class="btn" href="${esc(e.pdf)}" target="_blank" rel="noopener">View card (PDF)</a></div>` : ""}</main>`;
    update();
  }
  function update() {
    const d = S.sc?.d; if (!d || !$("#tc-out")) return;
    const { derived, values } = solve(S.sc.plans, V());
    $("#tc-out").innerHTML = outHtml(d, S.sc.plans);
    $$("[data-tauto]").forEach(el => { const k = el.dataset.tauto, from = derived[k]; el.textContent = from ? `= ${S.sc.dates.has(k) ? fmtDate(values[k]) : fmt(values[k])} from ${d.formulas.find(f => f.id === from).name}` : ""; });
  }
  const live = () => S.sc?.kind === "tables" && $("#tables22");
  document.addEventListener("input", ev => { const t = ev.target; if (!live() || !t.dataset?.tv) return; V()[t.dataset.tv] = t.value; update(); });
  document.addEventListener("click", ev => { if (!live() || !ev.target.closest?.("[data-treset]")) return; const today = S.sc.v.today; S.sc.v = {}; $$("[data-tv]").forEach(i => { if (i.type === "radio") i.checked = false; else i.value = ""; });
    if (S.sc.dates.has("today") && today) { S.sc.v.today = today; const i = $('[data-tv="today"]'); if (i) i.value = today; } update(); }); // Clear keeps today's date
  return { render };
}
