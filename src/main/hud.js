"use strict";

const fs = require("node:fs");
const path = require("node:path");

// ============================================================================
// COLETOR PASSIVO DA HUD v1.3 (Compatível com PokeIdle v1.575+ · PT/EN/ES)
// Lê por IDs/data-attributes oficiais (Modal Sessão OU Modo Economia #eco-placar,
// Automações mesmo recolhidas, Ouro sem corte CSS, Diamantes, Gemas, Eventos e Teto Depot)
// ============================================================================
function collectHud(withDiag) {
  const DROP_LABELS = {
    bossTokens: "Boss Token",
    fragChave: "Frag. Chave",
    fragShiny: "Frag. Shiny",
    fragBicicleta: "Frag. Bike",
    ossoSacrificio: "Osso",
    fragMega: "Frag. Mega",
    fragMegaShiny: "Frag. Mega Shiny",
    tmPeca: "Peça TM",
    tmPecaAoe: "Peça TM AoE",
    ticketMistico: "Mystic Ticket",
    ticketSafari: "Safari Ticket",
    fragOvoShiny: "Frag. Ovo Shiny"
  };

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
  const parseClock = (s) => {
    const txt = clean(s);
    let m = txt.match(/(\d{1,4}):(\d{2}):(\d{2})/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    m = txt.match(/^(\d{1,3}):(\d{2})$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    return null;
  };
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const body = document.body;
  if (!body) return { ok: false };

  const loginBox = document.getElementById("login");
  const login = loginBox
    ? !loginBox.classList.contains("hidden") && visible(loginBox)
    : Array.from(document.querySelectorAll('input[type="password"]')).some(visible);

  // ---- 1. Treinador & Moedas (#tr-nick, #tr-level, #tr-xp-txt, #tr-gold, #tr-diamantes, #tr-gemas) ----
  const trainer = {
    nick: "",
    level: null,
    xpCur: null,
    xpMax: null,
    gold: null,
    diamonds: null,
    gems: null
  };

  const elNick = document.getElementById("tr-nick");
  const elLv = document.getElementById("tr-level");
  const elXp = document.getElementById("tr-xp-txt");
  const elGold = document.getElementById("tr-gold");
  const elDia = document.getElementById("tr-diamantes");
  const elGem = document.getElementById("tr-gemas");

  if (elNick) {
    const n = clean(elNick.textContent);
    if (n && n !== "—") trainer.nick = n.slice(0, 24);
  }
  if (elLv) trainer.level = parseNum(elLv.textContent);
  if (elXp) {
    const xm = clean(elXp.textContent).match(/([\d.]+)\s*\/\s*([\d.]+)/);
    if (xm) {
      trainer.xpCur = parseNum(xm[1]);
      trainer.xpMax = parseNum(xm[2]);
    }
  }
  // Lê textContent direto (pega o número inteiro real mesmo quando o CSS corta visualmente com "...")
  if (elGold) trainer.gold = parseNum(elGold.textContent);
  if (elDia) trainer.diamonds = parseNum(elDia.textContent);
  if (elGem) trainer.gems = parseNum(elGem.textContent);

  // Fallback textual caso os IDs não estejam presentes (ex.: testes simulados)
  const allEls = !elNick || !document.getElementById("p-auto") ? Array.from(body.querySelectorAll("*")) : [];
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

  if (!trainer.nick && allEls.length) {
    const xpEl = findOwn((t) => /^[\d.]+\s*\/\s*[\d.]+\s*xp$/.test(t));
    if (xpEl) {
      const m = ownText(xpEl).match(/([\d.]+)\s*\/\s*([\d.]+)/);
      if (m) {
        trainer.xpCur = parseNum(xmOr(m[1]));
        trainer.xpMax = parseNum(xmOr(m[2]));
      }
    }
    const nvEl = findOwn((t) => /^nv\.?\s*\d+$/.test(t));
    if (nvEl) {
      trainer.level = parseNum(ownText(nvEl));
      const sib = nvEl.previousElementSibling;
      let nick = sib ? clean(sib.innerText) : "";
      if (!nick && nvEl.parentElement) {
        nick = clean(nvEl.parentElement.innerText).replace(/nv\.?\s*\d+/i, "").trim();
      }
      trainer.nick = nick.split(" ")[0].slice(0, 24);
      const card = climb(
        nvEl,
        (t) => /\d[\d.]{4,}/.test(t.replace(/[\d.]+\s*\/\s*[\d.]+\s*xp/g, "").replace(/nv\.?\s*\d+/g, "")),
        4
      );
      if (card) {
        const raw = clean(card.innerText);
        if (!/\d(?:\.\.\.|…)/.test(raw)) {
          const txt = strip(raw)
            .replace(/[\d.]+\s*\/\s*[\d.]+\s*xp/g, " ")
            .replace(/nv\.?\s*\d+/g, " ")
            .replace(/\d[\d.]*\s*online/g, " ")
            .replace(/[+-]?\d+(?:,\d+)?\s*%/g, " ");
          const positives = numsOf(txt).nums.filter((n) => n >= 0);
          if (positives.length) trainer.gold = Math.max(...positives);
        }
      }
    }
  }
  function xmOr(v) { return v; }

  // ---- 2. Mapa / Alvo atual (#eco-onde ou #hud-hunt) & Faixa de Evento Global (#evento-faixa) ----
  let map = null;
  const ecoOnde = document.getElementById("eco-onde");
  const hudHunt = document.getElementById("hud-hunt");
  const rawPlace =
    (ecoOnde && visible(ecoOnde) && clean(ecoOnde.textContent)) ||
    (hudHunt && clean(hudHunt.textContent)) ||
    "";

  if (rawPlace && !/escolha|choose|elige|→/i.test(rawPlace)) {
    const parts = rawPlace.split("·");
    map = {
      name: clean(parts[0]).slice(0, 32),
      level: parts[1] ? parseNum(parts[1]) : null
    };
  } else if (allEls.length) {
    const mapEl = findOwn((t) => /·\s*nivel\s*\d+/.test(t));
    if (mapEl) {
      const parts = ownText(mapEl).split("·");
      map = { name: clean(parts[0]).slice(0, 32), level: parseNum(parts[1]) };
    }
  }

  let worldEvent = null;
  const evBox = document.getElementById("evento-faixa");
  if (evBox && !evBox.classList.contains("hidden")) {
    const evTxt = clean(document.getElementById("evento-texto")?.textContent || "");
    const evTime = clean(document.getElementById("evento-tempo")?.textContent || "");
    if (evTxt) worldEvent = evTime ? `${evTxt} (${evTime})` : evTxt;
  }

  // ---- 3. Pokémon em campo ----
  let field = null;
  const campoCandidates = allEls.length ? allEls : Array.from(body.querySelectorAll(".col.esq *"));
  for (const el of campoCandidates) {
    if (strip(ownText(el)) === "em campo" || strip(ownText(el)) === "in field" || el.dataset?.i18n === "painel.emCampo") {
      const blk = climb(el, (t) => /\b(?:nv|lv)\.?\s*\d+/i.test(t), 4);
      if (blk) {
        const m = clean(blk.innerText)
          .replace(/em campo|in field|en campo/i, " ")
          .match(/([A-Za-zÀ-ÿ0-9'. -]{2,30}?)\s+(?:Nv|Lv)\.?\s*(\d+)/i);
        if (m) field = { name: clean(m[1]), level: Number(m[2]) };
      }
      break;
    }
  }

  // ---- 4. Limite de Pokémon / Depot & Coleção (Aviso #63: #depot-guardados-teto / #depot-colecao-teto) ----
  let cap = null;
  const readCapSide = (tetoId, cntId, lado) => {
    const tetoEl = document.getElementById(tetoId);
    const medEl = document.querySelector(`.teto-med[data-lado="${lado}"]`);
    if (!tetoEl && !medEl) return null;
    const status =
      (tetoEl?.classList.contains("cheio") || medEl?.classList.contains("cheio")) ? "full"
      : (tetoEl?.classList.contains("perto") || medEl?.classList.contains("perto")) ? "near"
      : "ok";
    const cur = medEl?.getAttribute("aria-valuenow")
      ? Number(medEl.getAttribute("aria-valuenow"))
      : parseNum(document.getElementById(cntId)?.textContent || "");
    const max = medEl?.getAttribute("aria-valuemax")
      ? Number(medEl.getAttribute("aria-valuemax"))
      : parseNum(tetoEl?.querySelector(".teto-de")?.textContent || "");
    if (!max) return null;
    return { cur: cur ?? 0, max, status };
  };
  const depotCap = readCapSide("depot-guardados-teto", "depot-guardados-cnt", "depot");
  const colCap = readCapSide("depot-colecao-teto", "depot-colecao-cnt", "colecao");
  if (depotCap || colCap) {
    cap = { depot: depotCap, collection: colCap };
  }

  // ---- 5. Estoque em Uso (#auto-ball-opts, #auto-potion-opts, #auto-revive-opts — funciona mesmo RECOLHIDO!) ----
  const stock = { balls: [], potions: [], revives: [] };
  const readAutoOpts = (containerId) => {
    const box = document.getElementById(containerId);
    if (!box) return null;
    const items = [];
    const buttons = box.querySelectorAll("button");
    const list = buttons.length ? buttons : box.children;
    for (const btn of list) {
      const cnt = parseNum(btn.textContent);
      if (cnt === null) continue;
      const img = btn.querySelector("img");
      const cls = String(btn.className || "");
      items.push({
        count: cnt,
        icon: img && img.src ? img.src : "",
        active: /\b(active|selected|ativo|on|checked|sel)\b/i.test(cls) || btn.getAttribute("aria-pressed") === "true"
      });
    }
    return items;
  };

  const bDirect = readAutoOpts("auto-ball-opts");
  const pDirect = readAutoOpts("auto-potion-opts");
  const rDirect = readAutoOpts("auto-revive-opts");

  if (bDirect !== null || pDirect !== null || rDirect !== null) {
    stock.balls = bDirect || [];
    stock.potions = pDirect || [];
    stock.revives = rDirect || [];
  } else if (allEls.length) {
    // Fallback textual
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
        else if (section && /^\d[\d.]*$/.test(own)) {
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
  }

  // ---- 6. Estatísticas da Sessão (FONTE A: Modal SESSÃO [data-k] | FONTE B: Modo Economia #eco-placar | FONTE C: Fallback) ----
  let session = null;
  let sessionSource = "";

  // FONTE A: Modal SESSÃO oficial por IDs [data-k] (independente de idioma)
  const sessTempoEl = document.getElementById("sessao-tempo");
  const sessRoot = sessTempoEl ? sessTempoEl.closest(".modal-corpo, .sessao-painel, section, div.ss-grade")?.parentElement || sessTempoEl.parentElement?.parentElement?.parentElement : null;
  if (sessTempoEl && sessRoot && visible(sessTempoEl)) {
    const valK = (k) => {
      const el = sessRoot.querySelector(`[data-k="${k}"]`);
      return el ? parseNum(el.textContent) : null;
    };
    const rateId = (id) => {
      const el = document.getElementById(id);
      return el ? parseNum(el.textContent) : null;
    };
    const sumPrefix = (prefix) => {
      const els = sessRoot.querySelectorAll(`[data-k^="${prefix}:"]`);
      if (!els.length) return null;
      let acc = 0;
      for (const e of els) acc += parseNum(e.textContent) || 0;
      return acc;
    };

    const drops = [];
    for (const [campo, label] of Object.entries(DROP_LABELS)) {
      const q = valK(campo);
      if (q !== null && q > 0) drops.push({ name: label, qty: q });
    }

    const boostMatch = clean(sessRoot.innerText).match(/xp\s*\+\s*([\d.,]+)\s*%/i);
    const gastoVal = valK("gasto");
    const lucroLi = sessRoot.querySelector('[data-k="lucro"]')?.closest("li");
    let lucroVal = valK("lucro");
    if (lucroVal !== null && lucroLi?.classList.contains("negativo") && lucroVal > 0) {
      lucroVal = -lucroVal;
    }

    session = {
      source: "modal",
      timeSec: parseClock(sessTempoEl.textContent),
      xpBoostPct: boostMatch ? parseNum(boostMatch[1].replace(".", ",")) : null,
      xpTrainer: valK("xpTreinador"),
      xpTrainerRate: rateId("sessao-xp-treinador-h"),
      xpPokemon: valK("xpPokemon"),
      xpPokemonRate: rateId("sessao-xp-pokemon-h"),
      gold: valK("gold"),
      goldRate: rateId("sessao-gold-h"),
      kills: valK("abates"),
      killsRate: rateId("sessao-abates-h"),
      captures: valK("capturas"),
      shinySeen: valK("shiniesVistos") ?? 0,
      shinyCaught: valK("shinies") ?? 0,
      ballsUsed: sumPrefix("bola"),
      potionsUsed: sumPrefix("pocao"),
      revivesUsed: sumPrefix("revive"),
      goldSpent: gastoVal !== null ? Math.abs(gastoVal) : null,
      goldSpentRate: rateId("sessao-gasto-h"),
      profit: lucroVal,
      profitRate: rateId("sessao-lucro-h"),
      drops
    };
    sessionSource = "modal";
  }

  // FONTE B: Modo Economia Nativo ("Desligar a cena" -> #eco-placar + #eco-achados) — não precisa abrir modal!
  const ecoPlacarEl = document.getElementById("eco-placar");
  const ecoAchadosEl = document.getElementById("eco-achados");
  if (!session && ecoPlacarEl && visible(ecoPlacarEl) && ecoPlacarEl.querySelector(".eco-kpi")) {
    const readKpi = (id) => {
      const box = ecoPlacarEl.querySelector(`[data-kpi="${id}"]`);
      if (!box) return { v: null, h: null, neg: false, title: "", sub: "" };
      let v = parseNum(box.querySelector(".eco-kpi-v")?.textContent || "");
      const neg = box.classList.contains("negativo");
      if (v !== null && neg && v > 0) v = -v;
      const h = parseNum(box.querySelector(".eco-kpi-h")?.textContent || "");
      return {
        v,
        h,
        neg,
        title: box.getAttribute("title") || "",
        sub: clean(box.querySelector(".eco-kpi-sub")?.textContent || "")
      };
    };

    const readCampo = (campo) => {
      const slot = ecoAchadosEl?.querySelector(`[data-campo="${campo}"] b`);
      if (!slot) return 0;
      return parseNum(slot.textContent) ?? 0;
    };

    const drops = [];
    for (const [campo, label] of Object.entries(DROP_LABELS)) {
      const q = readCampo(campo);
      if (q > 0) drops.push({ name: label, qty: q });
    }

    let ballsUsed = null;
    const ballChips = ecoAchadosEl?.querySelectorAll('.eco-gastos-chips [data-chave^="b"] b') || [];
    if (ballChips.length) {
      ballsUsed = 0;
      for (const b of ballChips) ballsUsed += parseNum(b.textContent) || 0;
    }

    const kXpT = readKpi("xpTreinador");
    const kXpP = readKpi("xpPokemon");
    const kLucro = readKpi("lucro");
    const kAbates = readKpi("abates");
    const kCaps = readKpi("capturas");

    const gastoFromSub = parseNum(kLucro.sub);
    const boostMatch = clean(ecoPlacarEl.innerText).match(/xp\s*\+\s*([\d.,]+)\s*%/i);
    const timeSec = parseClock(ecoPlacarEl.querySelector(".eco-tempo")?.textContent || "");

    session = {
      source: "eco",
      timeSec,
      xpBoostPct: boostMatch ? parseNum(boostMatch[1].replace(".", ",")) : null,
      xpTrainer: kXpT.v,
      xpTrainerRate: kXpT.h,
      xpPokemon: kXpP.v,
      xpPokemonRate: kXpP.h,
      gold: kLucro.v !== null && gastoFromSub !== null ? kLucro.v + Math.abs(gastoFromSub) : null,
      goldRate: null,
      kills: kAbates.v,
      killsRate: kAbates.h,
      captures: kCaps.v,
      shinySeen: readCampo("shiniesVistos"),
      shinyCaught: readCampo("shinies"),
      ballsUsed,
      potionsUsed: null,
      revivesUsed: null,
      goldSpent: gastoFromSub !== null ? Math.abs(gastoFromSub) : null,
      goldSpentRate: null,
      profit: kLucro.v,
      profitRate: kLucro.h,
      drops
    };
    sessionSource = "eco";
  }

  // FONTE C: Fallback textual (mantém compatibilidade com layouts legados e testes)
  if (!session && allEls.length) {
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

    const sessHead = findOwn((t) => t === "sessao");
    const sess = sessHead ? climb(sessHead, (t) => t.includes("lucro") && t.includes("captur")) : null;
    if (sess) {
      const raw = clean(sess.innerText);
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
        source: "legacy",
        timeSec: parseClock(raw),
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
      sessionSource = "legacy";
    }
  }

  const out = {
    ok: true,
    login,
    trainer,
    map,
    worldEvent,
    field,
    cap,
    session,
    stock,
    sessionOpen: Boolean(session),
    ecoSceneOff: sessionSource === "eco"
  };

  if (withDiag) {
    const snip = (el) => (el ? el.outerHTML.replace(/\s+/g, " ").slice(0, 25000) : null);
    out.diag = {
      url: location.href,
      sessionSource,
      ecoPlacar: snip(ecoPlacarEl),
      ecoAchados: snip(ecoAchadosEl),
      automacoes: snip(document.getElementById("p-auto")),
      trainer: snip(document.getElementById("tr-nick")?.closest(".painel") || null),
      depotTetos: snip(document.getElementById("depot-tetos")?.parentElement || null)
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
    ecoSceneOff: Boolean(d.ecoSceneOff),
    worldEvent: typeof d.worldEvent === "string" ? d.worldEvent.slice(0, 100) : null,
    trainer: d.trainer || null,
    map: d.map || null,
    field: d.field || null,
    cap: d.cap || null,
    session: d.session || null,
    stock: {
      balls: fixList(d.stock && d.stock.balls),
      potions: fixList(d.stock && d.stock.potions),
      revives: fixList(d.stock && d.stock.revives)
    }
  };
}

// ============================================================================
// RASTREADOR: autonomia de estoque, hunt parada, teto depot/coleção e shinies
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
    } catch {}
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
        killsCur: null,
        xpChangedAt: Date.now(),
        stalled: false,
        capFullAlerted: false,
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

    if (balls !== null || potions !== null) {
      const last = st.samples[st.samples.length - 1];
      if (last && ((balls ?? 0) > (last.balls ?? 0) || (potions ?? 0) > (last.potions ?? 0))) st.samples = [];
      st.samples.push({ t: now, balls, potions });
      st.samples = st.samples.filter((x) => x.t >= now - SAMPLE_WINDOW_MS);
    }

    const rates = this.burnRates(st);
    st.hours.balls = balls !== null && rates.balls ? balls / rates.balls : null;
    st.hours.potions = potions !== null && rates.potions ? potions / rates.potions : null;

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

    // Alerta de Limite de Pokémon Cheio (Coleção ou Depot — Aviso #63)
    const depotFull = data.cap?.depot?.status === "full";
    const colFull = data.cap?.collection?.status === "full";
    if ((depotFull || colFull) && !st.capFullAlerted) {
      st.capFullAlerted = true;
      const which = colFull ? "Coleção cheia" : "Depot cheio";
      const info = colFull ? data.cap.collection : data.cap.depot;
      events.push({
        type: "cap-full",
        text: `${which} (${info.cur}/${info.max}) — libere vagas para não travar capturas`
      });
    } else if (!depotFull && !colFull && st.capFullAlerted) {
      st.capFullAlerted = false;
    }

    // Hunt parada (XP do treinador OU contador de abates da sessão sem subir)
    const xp = data.trainer ? data.trainer.xpCur : null;
    const kills = data.session ? data.session.kills : null;
    const progressed =
      (xp !== null && xp !== undefined && st.xpCur !== null && xp !== st.xpCur) ||
      (kills !== null && kills !== undefined && st.killsCur !== null && kills !== st.killsCur);

    if (st.xpCur === null && xp !== null) st.xpCur = xp;
    if (st.killsCur === null && kills !== null) st.killsCur = kills;

    if (progressed) {
      if (xp !== null) st.xpCur = xp;
      if (kills !== null) st.killsCur = kills;
      st.xpChangedAt = now;
      if (st.stalled) {
        st.stalled = false;
        events.push({ type: "resumed" });
      }
    } else if (
      (xp !== null || kills !== null) &&
      cfg.stallMinutes > 0 &&
      !st.stalled &&
      now - st.xpChangedAt >= cfg.stallMinutes * 60000
    ) {
      st.stalled = true;
      events.push({ type: "stall", text: `Hunt parada há ${cfg.stallMinutes} min (sem progresso)` });
    }

    // Shinies (vistos / capturados)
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
    const capStatus =
      d.cap?.collection?.status === "full" || d.cap?.depot?.status === "full"
        ? "full"
        : d.cap?.collection?.status === "near" || d.cap?.depot?.status === "near"
          ? "near"
          : "ok";
    return {
      login: d.login,
      sessionOpen: d.sessionOpen,
      ecoSceneOff: d.ecoSceneOff,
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
      capStatus,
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
      worldEvent: null,
      walletGold: null,
      walletDiamonds: null,
      walletGems: null,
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
      if (!t.worldEvent && d.worldEvent) t.worldEvent = d.worldEvent;
      add("walletGold", d.trainer ? d.trainer.gold : null);
      add("walletDiamonds", d.trainer ? d.trainer.diamonds : null);
      add("walletGems", d.trainer ? d.trainer.gems : null);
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
  const wallets = [];
  if (t.walletGold !== null) wallets.push(`Ouro ${fmtShort(t.walletGold)}`);
  if (t.walletDiamonds !== null) wallets.push(`Diamantes ${fmtShort(t.walletDiamonds)}`);
  if (t.walletGems !== null) wallets.push(`Gemas ${fmtShort(t.walletGems)}`);
  if (wallets.length) lines.push(`Carteiras: ${wallets.join(" · ")}`);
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
    if (sm.capStatus === "full") parts.push("DEPOT/COLEÇÃO CHEIO");
    if (sm.stalled) parts.push("HUNT PARADA");
    const who = dd.trainer && dd.trainer.nick ? ` (${dd.trainer.nick}${dd.trainer.level ? ` Nv ${dd.trainer.level}` : ""})` : "";
    lines.push(`• ${s.name}${who}: ${parts.join(" · ")}`);
  }
  return lines.join("\n");
}

module.exports = { HudTracker, HUD_SCRIPT, HUD_DIAG_SCRIPT, formatReport, fmtShort, fmtHours };
