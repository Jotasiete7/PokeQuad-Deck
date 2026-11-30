"use strict";

const fs = require("node:fs");
const path = require("node:path");

// ============================================================================
// COLETOR PASSIVO DA HUD (roda dentro da página, em Isolated World, SOMENTE LEITURA)
// Não clica, não digita, não altera nada — apenas lê os números que o jogo já desenha.
// ============================================================================
function collectHud(withDiag) {
  const strip = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const ownText = (el) => {
    let t = "";
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue;
    return clean(t);
  };
  const parseNum = (s) => {
    const m = String(s || "").replace(/\u2212/g, "-").match(/[-+]?\d[\d.]*(?:,\d+)?/);
    if (!m) return null;
    const v = Number(m[0].replace(/\./g, "").replace(",", "."));
    return Number.isFinite(v) ? v : null;
  };
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const body = document.body;
  if (!body) return { ok: false };

  const login = Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
  const allEls = Array.from(body.querySelectorAll("*"));

  const findOwn = (pred, root) => {
    const list = root ? root.querySelectorAll("*") : allEls;
    for (const el of list) {
      const own = ownText(el);
      if (!own || own.length > 60) continue;
      if (pred(strip(own), own, el) && visible(el)) return el;
    }
    return null;
  };
  const climb = (el, test, max = 8) => {
    let p = el ? el.parentElement : null;
    for (let i = 0; p && i < max; i += 1, p = p.parentElement) {
      if (test(strip(p.innerText), p)) return p;
    }
    return null;
  };
  const numsOf = (text) => {
    const nums = [];
    let rate = null;
    const re = /([-+\u2212]?\d[\d.]*(?:,\d+)?)(\s*\/\s*h\b)?/g;
    let m;
    while ((m = re.exec(text))) {
      const v = parseNum(m[1]);
      if (v === null) continue;
      if (m[2]) rate = v;
      else nums.push(v);
    }
    return { nums, rate };
  };
  const rowOf = (root, label) => {
    const lab = findOwn((t) => t === label, root);
    if (!lab) return null;
    let p = lab.parentElement;
    for (let i = 0; p && i < 4 && p !== root; i += 1, p = p.parentElement) {
      const rest = strip(p.innerText).replace(label, " ");
      if (/\d/.test(rest)) return numsOf(rest);
    }
    return null;
  };
  const first = (x) => (x && x.nums.length ? x.nums[0] : null);
  const total = (x) => (x && x.nums.length ? x.nums.reduce((a, b) => a + b, 0) : null);

  // ---- Treinador (nick, nível, XP para o próximo nível, gold na carteira) ----
  const trainer = { nick: "", level: null, xpCur: null, xpMax: null, gold: null };
  const xpEl = findOwn((t) => /^[\d.]+\s*\/\s*[\d.]+\s*xp$/.test(t));
  if (xpEl) {
    const m = ownText(xpEl).match(/([\d.]+)\s*\/\s*([\d.]+)/);
    if (m) {
      trainer.xpCur = parseNum(m[1]);
      trainer.xpMax = parseNum(m[2]);
    }
  }
  const nvEl = findOwn((t) => /^nv\.?\s*\d+$/.test(t));
  let trainerCard = null;
  if (nvEl) {
    trainer.level = parseNum(ownText(nvEl));
    const sib = nvEl.previousElementSibling;
    let nick = sib ? clean(sib.innerText) : "";
    if (!nick && nvEl.parentElement) {
      nick = clean(nvEl.parentElement.innerText).replace(/nv\.?\s*\d+/i, "").trim();
    }
    trainer.nick = nick.split(" ")[0].slice(0, 24);
    trainerCard = climb(
      nvEl,
      (t) => /\d[\d.]{4,}/.test(t.replace(/[\d.]+\s*\/\s*[\d.]+\s*xp/g, "").replace(/nv\.?\s*\d+/g, "")),
      4
    );
    if (trainerCard) {
      const raw = clean(trainerCard.innerText);
      if (!/\d(?:\.\.\.|…)/.test(raw)) {
        const txt = strip(raw)
          .replace(/[\d.]+\s*\/\s*[\d.]+\s*xp/g, " ")
          .replace(/nv\.?\s*\d+/g, " ")
          .replace(/\d[\d.]*\s*online/g, " ")
          .replace(/[+-]?\d+(?:,\d+)?\s*%/g, " ");
        const { nums } = numsOf(txt);
        const positives = nums.filter((n) => n >= 0);
        if (positives.length) trainer.gold = Math.max(...positives);
      }
    }
  }

  // ---- Mapa / alvo atual ("Slugma · nível 230") ----
  let map = null;
  const mapEl = findOwn((t) => /·\s*nivel\s*\d+/.test(t));
  if (mapEl) {
    const parts = ownText(mapEl).split("·");
    map = { name: clean(parts[0]).slice(0, 30), level: parseNum(parts[1]) };
  }

  // ---- Pokémon em campo ----
  let field = null;
  const campoHead = findOwn((t) => t === "em campo");
  if (campoHead) {
    const blk = climb(campoHead, (t) => /\bnv\s*\d+/.test(t), 4);
    if (blk) {
      const m = clean(blk.innerText)
        .replace(/em campo/i, " ")
        .match(/([A-Za-zÀ-ÿ'. -]{2,30}?)\s+Nv\s*(\d+)/i);
      if (m) field = { name: clean(m[1]), level: Number(m[2]) };
    }
  }

  // ---- Janela SESSÃO (só existe quando aberta no jogo) ----
  let session = null;
  const sessHead = findOwn((t) => t === "sessao");
  const sess = sessHead ? climb(sessHead, (t) => t.includes("lucro") && t.includes("captur")) : null;
  if (sess) {
    const raw = clean(sess.innerText);
    const tm = raw.match(/(\d{1,4}):(\d{2}):(\d{2})/);
    const boost = raw.match(/xp\s*\+\s*([\d.,]+)\s*%/i);
    const xpT = rowOf(sess, "xp treinador");
    const xpP = rowOf(sess, "xp pokemon");
    const gold = rowOf(sess, "gold");
    const kills = rowOf(sess, "pokemon abatidos");
    const caps = rowOf(sess, "capturas");
    const balls = rowOf(sess, "pokebolas");
    const pots = rowOf(sess, "pocoes");
    const revs = rowOf(sess, "revives");
    const spent = rowOf(sess, "gold gasto");
    const profit = rowOf(sess, "lucro liquido");
    const seen = rowOf(sess, "vistos");
    const caught = rowOf(sess, "capturados");

    const drops = [];
    const dropHead = findOwn((t) => t === "drops raros", sess);
    if (dropHead) {
      const blk = climb(dropHead, (t) => /\d/.test(t.split("drops raros")[1] || ""), 3);
      if (blk) {
        const txt = clean(blk.innerText);
        const idx = strip(txt).indexOf("drops raros");
        const after = idx >= 0 ? txt.slice(idx + "drops raros".length) : txt;
        const re = /(\d[\d.]*)\s+([^\d]+?)(?=\s+\d|\s*$)/g;
        let m;
        while ((m = re.exec(after)) && drops.length < 12) {
          drops.push({ name: clean(m[2]).slice(0, 30), qty: parseNum(m[1]) });
        }
      }
    }

    session = {
      timeSec: tm ? Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]) : null,
      xpBoostPct: boost ? parseNum(boost[1].replace(".", ",")) : null,
      xpTrainer: first(xpT),
      xpTrainerRate: xpT ? xpT.rate : null,
      xpPokemon: first(xpP),
      xpPokemonRate: xpP ? xpP.rate : null,
      gold: first(gold),
      goldRate: gold ? gold.rate : null,
      kills: first(kills),
      killsRate: kills ? kills.rate : null,
      captures: first(caps),
      shinySeen: first(seen),
      shinyCaught: first(caught),
      ballsUsed: total(balls),
      potionsUsed: total(pots),
      revivesUsed: total(revs),
      goldSpent: first(spent) !== null ? Math.abs(first(spent)) : null,
      goldSpentRate: spent ? spent.rate : null,
      profit: first(profit),
      profitRate: profit ? profit.rate : null,
      drops
    };
  }

  // ---- Painel AUTOMAÇÕES (estoque atual das bolas, poções e revives) ----
  const stock = { balls: [], potions: [], revives: [] };
  const autoHead = findOwn((t) => t === "automacoes");
  const auto = autoHead ? climb(autoHead, (t) => t.includes("poc") && t.includes("revive")) : null;
  if (auto) {
    let section = null;
    for (const el of auto.querySelectorAll("*")) {
      const own = strip(ownText(el));
      if (!own) continue;
      if (/^lancar/.test(own)) section = "balls";
      else if (/revive/.test(own) && own.length > 6) section = "revives";
      else if (/^usar poc/.test(own)) section = "potions";
      else if (/^voltar/.test(own)) section = null;
      else if (section && /^\d[\d.]*$/.test(own) && visible(el)) {
        const holder = el.closest("button") || el.parentElement;
        const img = holder ? holder.querySelector("img") : null;
        stock[section].push({
          count: parseNum(own),
          icon: img && img.src ? img.src : "",
          active: holder ? /\b(active|selected|ativo|on|checked)\b/i.test(String(holder.className || "")) : false
        });
      }
    }
  }

  const out = { ok: true, login, trainer, map, field, session, stock, sessionOpen: Boolean(sess) };

  if (withDiag) {
    const snip = (el) => (el ? el.outerHTML.replace(/\s+/g, " ").slice(0, 30000) : null);
    out.diag = {
      url: location.href,
      session: snip(sess),
      automacoes: snip(auto),
      trainer: snip(trainerCard || (nvEl ? nvEl.parentElement : null)),
      campo: snip(campoHead ? campoHead.parentElement : null)
    };
  }
  return out;
}

const HUD_SCRIPT = `(${collectHud.toString()})(false)`;
const HUD_DIAG_SCRIPT = `(${collectHud.toString()})(true)`;

// ============================================================================
// FORMATAÇÃO
// ============================================================================
const pad = (n) => String(n).padStart(2, "0");

function fmtShort(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  const s = n < 0 ? "-" : "";
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2).replace(".", ",")}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(1).replace(".", ",")}M`;
  if (a >= 1e4) return `${s}${(a / 1e3).toFixed(1).replace(".", ",")}k`;
  return `${s}${Math.round(a).toLocaleString("pt-BR")}`;
}

function fmtHours(h) {
  if (h === null || h === undefined || !Number.isFinite(h)) return "";
  if (h > 99) return ">99h";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}min`;
  const hh = Math.floor(h);
  return `${hh}h${pad(Math.round((h - hh) * 60))}`;
}

function fmtTime(sec) {
  if (!Number.isFinite(sec)) return "—";
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(Math.floor(sec % 60))}`;
}

const ICON_OK = /^https:\/\/([a-z0-9-]+\.)*pokeidle\.io\//i;
const sumCounts = (list) => (Array.isArray(list) && list.length ? list.reduce((a, b) => a + (b.count || 0), 0) : null);

function sanitizeData(d) {
  const fixList = (list) =>
    (Array.isArray(list) ? list : []).slice(0, 12).map((it) => ({
      count: Number(it.count) || 0,
      icon: typeof it.icon === "string" && ICON_OK.test(it.icon) ? it.icon : "",
      active: Boolean(it.active)
    }));
  return {
    login: Boolean(d.login),
    sessionOpen: Boolean(d.sessionOpen),
    trainer: d.trainer || null,
    map: d.map || null,
    field: d.field || null,
    session: d.session || null,
    stock: {
      balls: fixList(d.stock && d.stock.balls),
      potions: fixList(d.stock && d.stock.potions),
      revives: fixList(d.stock && d.stock.revives)
    }
  };
}

// ============================================================================
// RASTREADOR: autonomia de estoque, hunt parada, diário de shinies
// ============================================================================
const DIARY_MAX = 200;
const SAMPLE_WINDOW_MS = 45 * 60 * 1000;

class HudTracker {
  constructor({ dataDir, getConfig }) {
    this.file = path.join(dataDir, "shiny-diary.json");
    this.getConfig = getConfig;
    this.slots = new Map();
    this.diary = [];
    this.saveTimer = null;
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (Array.isArray(parsed)) this.diary = parsed.slice(-DIARY_MAX);
    } catch {
      this.diary = [];
    }
  }

  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 1000);
    this.saveTimer.unref();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.diary, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // Ignora falha transitória de disco
    }
  }

  clearDiary() {
    this.diary = [];
    this.flush();
  }

  forget(slotId) {
    this.slots.delete(slotId);
  }

  ensure(slotId) {
    if (!this.slots.has(slotId)) {
      this.slots.set(slotId, {
        data: null,
        updatedAt: 0,
        samples: [],
        baseline: { seen: null, caught: null },
        xpCur: null,
        xpChangedAt: Date.now(),
        stalled: false,
        low: { balls: false, potions: false },
        hours: { balls: null, potions: null }
      });
    }
    return this.slots.get(slotId);
  }

  burnRates(st) {
    const res = { balls: null, potions: null };
    const s = st.samples;
    if (s.length >= 2) {
      const a = s[0];
      const b = s[s.length - 1];
      const hours = (b.t - a.t) / 3600000;
      if (hours >= 10 / 60) {
        if (a.balls !== null && b.balls !== null && a.balls > b.balls) res.balls = (a.balls - b.balls) / hours;
        if (a.potions !== null && b.potions !== null && a.potions > b.potions) res.potions = (a.potions - b.potions) / hours;
      }
    }
    // Sem histórico suficiente: usa o gasto médio da janela Sessão do próprio jogo
    const ses = st.data && st.data.session;
    if (ses && ses.timeSec && ses.timeSec >= 600) {
      const h = ses.timeSec / 3600;
      if (res.balls === null && ses.ballsUsed) res.balls = ses.ballsUsed / h;
      if (res.potions === null && ses.potionsUsed) res.potions = ses.potionsUsed / h;
    }
    return res;
  }

  update(slotId, slotName, raw) {
    const events = [];
    if (!raw || !raw.ok) return events;
    const now = Date.now();
    const st = this.ensure(slotId);
    const data = sanitizeData(raw);
    st.data = data;
    st.updatedAt = now;

    if (data.login) {
      st.xpChangedAt = now;
      st.stalled = false;
      return events;
    }

    const cfg = this.getConfig().hud;
    const balls = sumCounts(data.stock.balls);
    const potions = sumCounts(data.stock.potions);

    // Amostras de estoque (zera ao detectar compra/reposição)
    if (balls !== null || potions !== null) {
      const last = st.samples[st.samples.length - 1];
      if (last && ((balls ?? 0) > (last.balls ?? 0) || (potions ?? 0) > (last.potions ?? 0))) st.samples = [];
      st.samples.push({ t: now, balls, potions });
      st.samples = st.samples.filter((x) => x.t >= now - SAMPLE_WINDOW_MS);
    }

    const rates = this.burnRates(st);
    st.hours.balls = balls !== null && rates.balls ? balls / rates.balls : null;
    st.hours.potions = potions !== null && rates.potions ? potions / rates.potions : null;

    // Estoque baixo (somente aviso)
    const checkLow = (key, value, threshold, label) => {
      if (value === null) return;
      const hrs = st.hours[key];
      const isLow = value < threshold || (cfg.lowHours > 0 && hrs !== null && hrs < cfg.lowHours);
      if (isLow && !st.low[key]) {
        st.low[key] = true;
        const hTxt = hrs !== null ? ` (~${fmtHours(hrs)} restantes)` : "";
        events.push({ type: "low", item: key, text: `${label} baixas: ${value.toLocaleString("pt-BR")}${hTxt}` });
      } else if (!isLow && st.low[key] && value >= threshold * 1.1) {
        st.low[key] = false;
        events.push({ type: "restocked", item: key });
      }
    };
    checkLow("balls", balls, cfg.lowBalls, "Pokébolas");
    checkLow("potions", potions, cfg.lowPotions, "Poções");

    // Hunt parada (XP do treinador sem subir)
    const xp = data.trainer ? data.trainer.xpCur : null;
    if (xp !== null && xp !== undefined) {
      if (st.xpCur === null || xp !== st.xpCur) {
        st.xpCur = xp;
        st.xpChangedAt = now;
        if (st.stalled) {
          st.stalled = false;
          events.push({ type: "resumed" });
        }
      } else if (cfg.stallMinutes > 0 && !st.stalled && now - st.xpChangedAt >= cfg.stallMinutes * 60000) {
        st.stalled = true;
        events.push({ type: "stall", text: `Hunt parada há ${cfg.stallMinutes} min (XP sem subir)` });
      }
    }

    // Shinies (vistos / capturados) — só alerta quando o contador SOBE
    const ses = data.session;
    if (ses) {
      for (const kind of ["seen", "caught"]) {
        const v = kind === "seen" ? ses.shinySeen : ses.shinyCaught;
        if (v === null || v === undefined) continue;
        const prev = st.baseline[kind];
        if (prev !== null && v > prev) {
          const d = new Date(now);
          const entry = {
            ts: now,
            time: `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
            slotId,
            slotName,
            nick: data.trainer ? data.trainer.nick : "",
            kind,
            diff: v - prev,
            total: v,
            map: data.map ? `${data.map.name}${data.map.level ? ` Nv ${data.map.level}` : ""}` : ""
          };
          this.diary.push(entry);
          if (this.diary.length > DIARY_MAX) this.diary = this.diary.slice(-DIARY_MAX);
          this.saveSoon();
          events.push({ type: "shiny", ...entry });
        }
        st.baseline[kind] = v;
      }
    }

    return events;
  }

  summary(slotId) {
    const st = this.slots.get(slotId);
    if (!st || !st.data) return null;
    const d = st.data;
    return {
      login: d.login,
      sessionOpen: d.sessionOpen,
      nick: d.trainer ? d.trainer.nick : "",
      level: d.trainer ? d.trainer.level : null,
      balls: sumCounts(d.stock.balls),
      potions: sumCounts(d.stock.potions),
      revives: sumCounts(d.stock.revives),
      hoursBalls: st.hours.balls,
      hoursPotions: st.hours.potions,
      shinySeen: d.session ? d.session.shinySeen : null,
      shinyCaught: d.session ? d.session.shinyCaught : null,
      profitRate: d.session ? d.session.profitRate : null,
      lowBalls: st.low.balls,
      lowPotions: st.low.potions,
      stalled: st.stalled,
      updatedAt: st.updatedAt
    };
  }

  snapshot(slotsMeta, hudCfg) {
    const slots = slotsMeta.map((m) => {
      const st = this.slots.get(m.id);
      return {
        ...m,
        data: m.enabled && st ? st.data : null,
        summary: m.enabled ? this.summary(m.id) : null
      };
    });

    const t = {
      reporting: 0,
      sessionsOpen: 0,
      walletGold: null,
      sessionGold: null,
      profit: null,
      profitRate: null,
      xpRate: null,
      kills: null,
      killsRate: null,
      captures: null,
      shinySeen: 0,
      shinyCaught: 0,
      balls: null,
      potions: null,
      drops: []
    };
    const add = (key, v) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      t[key] = (t[key] || 0) + v;
    };
    const dropMap = new Map();

    for (const s of slots) {
      const d = s.data;
      if (!d || d.login) continue;
      t.reporting += 1;
      add("walletGold", d.trainer ? d.trainer.gold : null);
      add("balls", sumCounts(d.stock.balls));
      add("potions", sumCounts(d.stock.potions));
      const ss = d.session;
      if (!ss) continue;
      t.sessionsOpen += 1;
      add("sessionGold", ss.gold);
      add("profit", ss.profit);
      add("profitRate", ss.profitRate);
      add("xpRate", ss.xpTrainerRate);
      add("kills", ss.kills);
      add("killsRate", ss.killsRate);
      add("captures", ss.captures);
      t.shinySeen += ss.shinySeen || 0;
      t.shinyCaught += ss.shinyCaught || 0;
      for (const dr of ss.drops || []) {
        dropMap.set(dr.name, (dropMap.get(dr.name) || 0) + (dr.qty || 0));
      }
    }
    t.drops = [...dropMap.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty);

    return {
      generatedAt: Date.now(),
      slots,
      totals: t,
      diary: this.diary.slice(-40).reverse(),
      hudCfg
    };
  }
}

function formatReport(snap) {
  const t = snap.totals;
  const d = new Date(snap.generatedAt);
  const lines = [
    `PokeQuad Deck — Resumo Quad (${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())})`,
    `TOTAL: Lucro ${fmtShort(t.profit)} (${fmtShort(t.profitRate)}/h) · XP ${fmtShort(t.xpRate)}/h · Abates ${fmtShort(t.killsRate)}/h · Shiny ${t.shinySeen} vistos / ${t.shinyCaught} capturados`
  ];
  if (t.walletGold !== null) lines.push(`Gold nas carteiras: ${fmtShort(t.walletGold)}`);
  if (t.drops.length) lines.push(`Drops raros: ${t.drops.map((x) => `${x.qty} ${x.name}`).join(", ")}`);

  for (const s of snap.slots) {
    if (!s.enabled) continue;
    const dd = s.data;
    if (!dd || dd.login) {
      lines.push(`• ${s.name}: ${dd && dd.login ? "na tela de login" : "sem leitura"}`);
      continue;
    }
    const sm = s.summary || {};
    const parts = [];
    if (dd.map) parts.push(`${dd.map.name}${dd.map.level ? ` Nv${dd.map.level}` : ""}`);
    if (dd.session) {
      parts.push(fmtTime(dd.session.timeSec));
      parts.push(`Lucro ${fmtShort(dd.session.profit)} (${fmtShort(dd.session.profitRate)}/h)`);
      parts.push(`Shiny ${dd.session.shinySeen ?? 0}/${dd.session.shinyCaught ?? 0}`);
    }
    if (sm.balls !== null && sm.balls !== undefined) {
      parts.push(`Bolas ${sm.balls.toLocaleString("pt-BR")}${sm.hoursBalls ? ` (~${fmtHours(sm.hoursBalls)})` : ""}`);
    }
    if (sm.potions !== null && sm.potions !== undefined) {
      parts.push(`Poções ${sm.potions.toLocaleString("pt-BR")}${sm.hoursPotions ? ` (~${fmtHours(sm.hoursPotions)})` : ""}`);
    }
    if (sm.stalled) parts.push("HUNT PARADA");
    const who = dd.trainer && dd.trainer.nick ? ` (${dd.trainer.nick}${dd.trainer.level ? ` Nv ${dd.trainer.level}` : ""})` : "";
    lines.push(`• ${s.name}${who}: ${parts.join(" · ")}`);
  }
  return lines.join("\n");
}

module.exports = { HudTracker, HUD_SCRIPT, HUD_DIAG_SCRIPT, formatReport, fmtShort, fmtHours };
