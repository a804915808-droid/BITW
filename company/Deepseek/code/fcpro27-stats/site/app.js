const state = { data: null, md: "m1", q: "", pos: "ALL", rarity: "ALL", sort: "count" };

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function boot() {
  let data = window.__DATA__;
  if (!data) {
    const res = await fetch("data.json", { cache: "no-store" });
    if (!res.ok) throw new Error("data.json 加载失败");
    data = await res.json();
  }
  state.data = data;
  el("stamp").textContent = "数据更新于 " + state.data.generatedAt;
  const teams = state.data.matchdays.reduce((a, m) => a + m.teams, 0);
  el("footTeams").textContent = teams;

  const valid = state.data.matchdays.map((m) => m.id).concat("total");
  const hash = (location.hash || "").replace("#", "");
  if (valid.includes(hash)) {
    state.md = hash;
  } else {
    state.md = state.data.matchdays[0] ? state.data.matchdays[0].id : "total";
  }
  buildTabs();

  buildRarityOptions();
  bindEvents();
  render();
}

function mdTeams(md) {
  if (md === "total") return state.data.matchdays.reduce((a, m) => a + m.teams, 0);
  const m = state.data.matchdays.find((x) => x.id === md);
  return m ? m.teams : 0;
}

function buildTabs() {
  const totalLabel = state.data.totalLabel || "合计";
  el("tabs").innerHTML =
    state.data.matchdays.map((m) =>
      `<button class="tab ${state.md === m.id ? "is-active" : ""}" data-md="${esc(m.id)}" role="tab" title="${esc(m.dateLabel || m.label)}">${esc(m.label)}</button>`
    ).join("") +
    `<button class="tab ${state.md === "total" ? "is-active" : ""}" data-md="total" role="tab" title="全部比赛合计">${esc(totalLabel)} <span class="tab__tag">合计</span></button>`;
}

function mdLabelOf(md) {
  if (md === "total") {
    const totalLabel = state.data.totalLabel || "";
    return totalLabel ? `${totalLabel}（合计）` : "全部比赛合计";
  }
  const m = state.data.matchdays.find((x) => x.id === md);
  return m ? m.label : md;
}

function viewPlayers() {
  const md = state.md;
  return state.data.players
    .map((p) => ({ ...p, v: p[md] || { starters: 0, subs: 0, total: 0, pros: [] } }))
    .filter((p) => p.v.total > 0);
}

function buildRarityOptions() {
  const rarities = [...new Set(state.data.players.map((p) => p.rarity).filter(Boolean))].sort();
  el("rarity").innerHTML =
    '<option value="ALL">全部卡种</option>' +
    rarities.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("");
}

// 位置按球场站位从后往前：门将 → 中卫 → 边卫 → 后腰 → 中场 → 前腰 → 边路 → 前锋
const POS_RANK = {
  GK: 0,
  CB: 1,
  LB: 2, RB: 2, LWB: 2, RWB: 2,
  "CM/CDM": 3,
  CAM: 4,
  "LM/LW": 5, "RM/RW": 5,
  ST: 6, CF: 6,
};

function posRank(p) {
  const r = POS_RANK[p];
  return r === undefined ? 99 : r;
}

function buildChips(players) {
  const positions = [...new Set(players.map((p) => p.position).filter(Boolean))]
    .sort((a, b) => posRank(a) - posRank(b) || a.localeCompare(b));
  el("posChips").innerHTML =
    `<button class="chip ${state.pos === "ALL" ? "is-active" : ""}" data-pos="ALL">全部位置</button>` +
    positions.map((p) => `<button class="chip ${state.pos === p ? "is-active" : ""}" data-pos="${esc(p)}">${esc(p)}</button>`).join("");
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  let list = viewPlayers();
  if (q) list = list.filter((p) => p.name.toLowerCase().includes(q));
  if (state.pos !== "ALL") list = list.filter((p) => p.position === state.pos);
  if (state.rarity !== "ALL") list = list.filter((p) => p.rarity === state.rarity);
  const sorters = {
    count: (a, b) => b.v.total - a.v.total || b.v.starters - a.v.starters || a.name.localeCompare(b.name),
    starters: (a, b) => b.v.starters - a.v.starters || b.v.total - a.v.total,
    ovr: (a, b) => (b.overall || 0) - (a.overall || 0) || b.v.total - a.v.total,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  return list.sort(sorters[state.sort] || sorters.count);
}

function render() {
  const all = viewPlayers();
  buildChips(all);
  const list = filtered();
  const teams = mdTeams(state.md);

  el("kpis").innerHTML = [
    [teams, "统计阵容（套）"],
    [all.length, "被选用的球员"],
  ].map(([n, l]) => `<div class="kpi"><div class="kpi__num">${n}</div><div class="kpi__label">${l}</div></div>`).join("");

  const mdLabel = mdLabelOf(state.md);
  el("listTitle").textContent = `球员榜 · ${mdLabel}`;
  el("listMeta").textContent = `${list.length} 名球员 · 占比按 ${teams} 套阵容计算`;

  el("grid").innerHTML = list.map((p) => {
    const pct = teams ? Math.round((p.v.total / teams) * 100) : 0;
    // 当前视图下每个卡种被用了多少次（同一张卡的不同卡种分开显示）
    const picksInView = p.picks.filter((x) => state.md === "total" || x.matchday === state.md);
    const countByEa = {};
    picksInView.forEach((x) => { const k = String(x.eaId); countByEa[k] = (countByEa[k] || 0) + 1; });
    const variants = Object.entries(countByEa)
      .map(([eaId, count]) => {
        const ver = (p.versions || []).find((v) => String(v.eaId) === eaId) || {};
        return { ...ver, count };
      })
      .sort((a, b) => b.count - a.count);
    const top = variants[0] || {};
    const image = top.image || p.image;
    const overall = top.overall || p.overall;
    const rarityText = variants.length > 1
      ? variants.map((v) => `${v.rarity || "?"} ×${v.count}`).join(" · ")
      : (top.rarity || p.rarity || "");
    return `
      <article class="card" data-key="${esc(p.key)}">
        <div class="card__imgwrap">
          <img loading="lazy" src="${esc(image)}" alt="${esc(p.name)}" onerror="this.style.display='none'" />
          <span class="card__ovr">${esc(overall ?? "-")}</span>
          <span class="card__pos">${esc(p.position ?? "")}</span>
        </div>
        <div class="card__body">
          <div class="card__name" title="${esc(p.name)}">${esc(p.name)}</div>
          <div class="card__rarity" title="${esc(rarityText)}">${esc(rarityText)}</div>
          <div class="card__stat"><span class="card__count">${p.v.total}</span><span class="card__pct">人使用 · ${pct}%</span></div>
          <div class="bar"><i style="width:${pct}%"></i></div>
          <div class="split"><span>首发 <b>${p.v.starters}</b></span><span>替补 <b>${p.v.subs}</b></span></div>
        </div>
      </article>`;
  }).join("");

  el("empty").hidden = list.length > 0;
}

function openModal(key) {
  const p = state.data.players.find((x) => String(x.key) === String(key));
  if (!p) return;
  const teams = mdTeams(state.md);
  const v = p[state.md] || p.total;
  const picks = p.picks.filter((x) => state.md === "total" || x.matchday === state.md);
  const byPro = [...new Set(picks.map((x) => x.pro))].sort();

  const mdName = (id) => (state.data.matchdays.find((m) => m.id === id) || {}).label || id;

  el("modalBody").innerHTML = `
    <div class="mhead">
      <img src="${esc(p.image)}" alt="${esc(p.name)}" onerror="this.style.display='none'" />
      <div>
        <h3 id="modalName">${esc(p.name)}</h3>
        <p>${esc(p.overall ?? "")} OVR · ${esc(p.rarity ?? "")}${p.cardPosition && p.cardPosition !== p.position ? ` · 卡面 ${esc(p.cardPosition)}` : ""}</p>
        <p>常用位置：<b style="color:var(--accent)">${esc(p.position ?? "")}</b></p>
        <p><b style="color:var(--accent)">${v.total}</b> 人使用（${teams ? Math.round((v.total / teams) * 100) : 0}%）· 首发 ${v.starters} · 替补 ${v.subs}</p>
      </div>
    </div>
    <div class="mblock">
      <h4>选用该球员的职业选手（${byPro.length}）</h4>
      <div class="pickrow">
        ${picks.sort((a, b) => a.matchday.localeCompare(b.matchday) || a.pro.localeCompare(b.pro)).map((x) => `
          <span class="pill ${x.starter ? "" : "sub"}">${esc(x.pro)} <b>${x.starter ? "首发" : "替补"}</b> · ${esc(mdName(x.matchday))}</span>
        `).join("")}
      </div>
    </div>
    <div class="mblock">
      <h4>使用过的卡面版本（${p.versions.length}）</h4>
      <div class="versions">
        ${p.versions.map((ver) => `
          <div class="version">
            <img src="${esc(ver.image)}" alt="" loading="lazy" onerror="this.style.display='none'" />
            <div>${esc(ver.overall ?? "")} · ${esc(ver.rarity ?? "")}</div>
          </div>`).join("")}
      </div>
    </div>`;
  el("modal").hidden = false;
}

function bindEvents() {
  el("tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    state.md = btn.dataset.md;
    history.replaceState(null, "", "#" + state.md);
    [...el("tabs").children].forEach((b) => b.classList.toggle("is-active", b === btn));
    render();
  });

  el("posChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    state.pos = chip.dataset.pos;
    render();
  });

  el("search").addEventListener("input", (e) => { state.q = e.target.value; render(); });
  el("rarity").addEventListener("change", (e) => { state.rarity = e.target.value; render(); });
  el("sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });

  el("grid").addEventListener("click", (e) => {
    const card = e.target.closest(".card");
    if (card) openModal(card.dataset.key);
  });

  el("modal").addEventListener("click", (e) => {
    if (e.target.matches("[data-close]")) el("modal").hidden = true;
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") el("modal").hidden = true; });
}

boot().catch((err) => {
  el("stamp").textContent = "加载失败：" + err.message;
  console.error(err);
});
