"use strict";

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}

const has = (n) => n !== null && n !== undefined && Number.isFinite(n);

function fmt(n) {
  if (!has(n)) return "—";
  const a = Math.abs(n);
  const s = n < 0 ? "-" : "";
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2).replace(".", ",")}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(1).replace(".", ",")}M`;
  if (a >= 1e4) return `${s}${(a / 1e3).toFixed(1).replace(".", ",")}k`;
  return `${s}${Math.round(a).toLocaleString("pt-BR")}`;
}

const fmtInt = (n) => (has(n) ? Math.round(n).toLocaleString("pt-BR") : "—");
const pad = (n) => String(n).padStart(2, "0");

function fmtTime(sec) {
  if (!has(sec)) return "—";
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(Math.floor(sec % 60))}`;
}

function fmtHours(h) {
  if (!has(h)) return "";
  if (h > 99) return ">99h";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}min`;
  const hh = Math.floor(h);
  return `${hh}h${pad(Math.round((h - hh) * 60))}`;
}

function tile(label, value, sub, cls) {
  const t = el("div", "tile");
  t.append(el("div", "l", label));
  const v = el("div", "v", value);
  if (cls) v.classList.add(cls);
  t.append(v);
  if (sub) t.append(el("div", "s", sub));
  return t;
}

function row(k, v, rate, cls) {
  const r = el("div", "row");
  r.append(el("span", "k", k));
  const val = el("span", "v", v);
  if (cls) val.classList.add(cls);
  if (rate) val.append(el("span", "r", rate));
  r.append(val);
  return r;
}

function stockLine(title, items, total, hours, low) {
  const w = el("div", "stock-line");
  const top = el("div", "row");
  top.append(el("span", "k", title));
  const right = el("span", "v", has(total) ? fmtInt(total) : "—");
  if (low) right.classList.add("neg");
  const hv = fmtHours(hours);
  if (hv) right.append(el("span", "r", `~${hv}`));
  top.append(right);
  w.append(top);

  if (items && items.length > 1) {
    const st = el("div", "stock");
    for (const it of items) {
      const b = el("span", "it");
      if (it.icon) {
        const img = el("img");
        img.src = it.icon;
        img.alt = "";
        b.append(img);
      }
      b.append(document.createTextNode(fmtInt(it.count)));
      st.append(b);
    }
    w.append(st);
  }

  if (hv) {
    const bar = el("div", `bar${low ? " bad" : hours < 3 ? " warn" : ""}`);
    const fill = el("i");
    fill.style.width = `${Math.max(4, Math.min(100, (hours / 8) * 100))}%`;
    bar.append(fill);
    w.append(bar);
  }
  return w;
}

function renderTotals(t) {
  const box = $("totals");
  const noSession = t.sessionsOpen === 0;
  const hint = noSession ? "abra Sessão ou desligue a cena" : `${t.sessionsOpen} conta(s) com placar`;
  const extraCurrencies = [];
  if (has(t.walletDiamonds) && t.walletDiamonds > 0) extraCurrencies.push(`${fmtInt(t.walletDiamonds)} diam.`);
  if (has(t.walletGems) && t.walletGems > 0) extraCurrencies.push(`${fmtInt(t.walletGems)} gemas`);
  const walletSub = extraCurrencies.length ? extraCurrencies.join(" · ") : `${t.reporting} conta(s) lendo`;

  box.replaceChildren(
    tile("Lucro líquido", fmt(t.profit), has(t.profitRate) ? `${fmt(t.profitRate)}/h` : hint, has(t.profit) ? (t.profit >= 0 ? "pos" : "neg") : ""),
    tile("XP treinador /h", fmt(t.xpRate), hint),
    tile("Ouro nas carteiras", fmt(t.walletGold), walletSub),
    tile("Shiny", `${t.shinySeen} / ${t.shinyCaught}`, "vistos / capturados", t.shinySeen > 0 ? "gold" : ""),
    tile("Abates /h", fmt(t.killsRate), has(t.kills) ? `${fmtInt(t.kills)} na sessão` : hint),
    tile(
      "Drops raros",
      t.drops.length ? fmtInt(t.drops.reduce((a, b) => a + b.qty, 0)) : "—",
      t.drops.length ? t.drops.map((d) => `${fmtInt(d.qty)} ${d.name}`).join(", ") : "nenhum ainda"
    )
  );
}

function renderCard(s) {
  const c = el("div", "card");
  c.style.setProperty("--c", s.color || "#71717a");

  const d = s.data;
  const sm = s.summary;
  const head = el("div", "ch");
  head.append(el("span", "dot"), el("span", "cn", s.name));
  if (d && d.trainer && d.trainer.nick) {
    head.append(el("span", "cnick", `${d.trainer.nick}${d.trainer.level ? ` · Nv ${d.trainer.level}` : ""}`));
  }
  c.append(head);

  if (!s.enabled) {
    c.classList.add("off");
    c.append(el("div", "hint", "Conta fechada — abra pela barra superior."));
    return c;
  }

  c.title = "Clique para focar esta conta";
  c.addEventListener("click", () => window.pokeCentral.focus(s.id));

  if (!d) {
    c.append(el("div", "hint", "Aguardando a primeira leitura..."));
    return c;
  }
  if (d.login) {
    c.append(el("div", "hint", "Na tela de login."));
    return c;
  }

  const loc = [];
  if (d.map) loc.push(`${d.map.name}${d.map.level ? ` · Nv ${d.map.level}` : ""}`);
  if (d.field) loc.push(`${d.field.name} Nv ${d.field.level}`);
  if (loc.length) c.append(el("div", "loc", loc.join("   |   ")));

  const chips = el("div", "chips");
  if (sm && sm.stalled) chips.append(el("span", "chip bad", "Hunt parada"));
  if (sm && sm.capStatus === "full") chips.append(el("span", "chip bad", "Depot/Coleção cheio"));
  else if (sm && sm.capStatus === "near") chips.append(el("span", "chip warn", "Limite Pokémon perto"));
  if (sm && sm.lowBalls) chips.append(el("span", "chip warn", "Pokébolas baixas"));
  if (sm && sm.lowPotions) chips.append(el("span", "chip warn", "Poções baixas"));
  if (sm && !sm.stalled && sm.capStatus !== "full" && !sm.lowBalls && !sm.lowPotions) {
    chips.append(el("span", "chip ok", "Caçando"));
  }
  if (d.ecoSceneOff) chips.append(el("span", "chip", "Cena OFF"));
  if (d.session && has(d.session.xpBoostPct)) {
    chips.append(el("span", "chip", `XP +${String(d.session.xpBoostPct).replace(".", ",")}%`));
  }
  c.append(chips);

  const ss = d.session;
  const sec1 = el("div", "sec");
  sec1.append(el("div", "sec-t", "Sessão"));
  if (ss) {
    sec1.append(row("Tempo", fmtTime(ss.timeSec)));
    sec1.append(row("XP treinador", fmt(ss.xpTrainer), has(ss.xpTrainerRate) ? `${fmt(ss.xpTrainerRate)}/h` : null));
    sec1.append(row("Gold", fmt(ss.gold), has(ss.goldRate) ? `${fmt(ss.goldRate)}/h` : null));
    sec1.append(row("Abatidos", fmtInt(ss.kills), has(ss.killsRate) ? `${fmtInt(ss.killsRate)}/h` : null));
    sec1.append(row("Capturas", fmtInt(ss.captures)));
    sec1.append(
      row("Shiny", `${fmtInt(ss.shinySeen)} vistos · ${fmtInt(ss.shinyCaught)} capt.`, null, ss.shinySeen > 0 ? "gold" : "")
    );
    sec1.append(row("Gold gasto", fmt(ss.goldSpent), has(ss.goldSpentRate) ? `${fmt(ss.goldSpentRate)}/h` : null));
    sec1.append(
      row(
        "Lucro líquido",
        fmt(ss.profit),
        has(ss.profitRate) ? `${fmt(ss.profitRate)}/h` : null,
        has(ss.profit) ? (ss.profit >= 0 ? "pos" : "neg") : ""
      )
    );
    if (ss.drops && ss.drops.length) {
      sec1.append(row("Drops raros", ss.drops.map((x) => `${fmtInt(x.qty)} ${x.name}`).join(", ")));
    }
  } else {
    sec1.append(el("div", "hint", "Abra a janela Sessão ou desligue a cena (Modo Economia) nesta conta para ler XP/h, lucro, shinies e drops."));
  }
  c.append(sec1);

  const sec2 = el("div", "sec");
  sec2.append(el("div", "sec-t", "Estoque em uso"));
  const stock = d.stock || { balls: [], potions: [], revives: [] };
  if (!stock.balls.length && !stock.potions.length) {
    sec2.append(el("div", "hint", "Painel Automações não encontrado na tela."));
  } else {
    sec2.append(stockLine("Pokébolas", stock.balls, sm ? sm.balls : null, sm ? sm.hoursBalls : null, sm && sm.lowBalls));
    sec2.append(stockLine("Poções", stock.potions, sm ? sm.potions : null, sm ? sm.hoursPotions : null, sm && sm.lowPotions));
    if (stock.revives.length) sec2.append(stockLine("Revives", stock.revives, sm ? sm.revives : null, null, false));
  }
  c.append(sec2);
  return c;
}

function renderDiary(list) {
  const box = $("diary");
  if (!list || !list.length) {
    box.replaceChildren(el("li", "", "Nenhum shiny registrado ainda. Deixe a janela Sessão aberta nas contas."));
    return;
  }
  box.replaceChildren(
    ...list.map((e) => {
      const li = el("li");
      li.append(el("span", "tm", e.time));
      const caught = e.kind === "caught";
      const what = `${caught ? "capturou" : "viu"} ${e.diff > 1 ? `${e.diff} shinies` : "um shiny"}`;
      const txt = el("span", caught ? "caught" : "", `${e.slotName}${e.nick ? ` (${e.nick})` : ""} ${what}${e.map ? ` em ${e.map}` : ""} — total ${e.total}`);
      li.append(txt);
      return li;
    })
  );
}

const inputs = {
  lowBalls: $("in-balls"),
  lowPotions: $("in-pots"),
  lowHours: $("in-hours"),
  stallMinutes: $("in-stall")
};
const badges = $("in-badges");

function syncForm(cfg) {
  if (!cfg) return;
  for (const [key, input] of Object.entries(inputs)) {
    if (document.activeElement !== input) input.value = String(cfg[key]);
  }
  if (document.activeElement !== badges) badges.checked = Boolean(cfg.badges);
}

function render(snap) {
  if (!snap) return;
  renderTotals(snap.totals);
  $("grid").replaceChildren(...snap.slots.map(renderCard));
  renderDiary(snap.diary);
  syncForm(snap.hudCfg);
  const enabled = snap.slots.filter((s) => s.enabled).length;
  const evPart = snap.totals.worldEvent ? ` · Evento: ${snap.totals.worldEvent}` : "";
  $("sub").textContent = `Leitura passiva · ${snap.totals.reporting} de ${enabled} conta(s) lendo${evPart}`;
}

for (const [key, input] of Object.entries(inputs)) {
  input.addEventListener("change", async () => {
    render(await window.pokeCentral.setHud({ [key]: Number(input.value) }));
  });
}
badges.addEventListener("change", async () => {
  render(await window.pokeCentral.setHud({ badges: badges.checked }));
});

$("btn-close").addEventListener("click", () => window.pokeCentral.close());
$("btn-copy").addEventListener("click", () => window.pokeCentral.copy());
$("btn-clear-diary").addEventListener("click", async () => {
  render(await window.pokeCentral.clearDiary());
});

window.pokeCentral.onData(render);
window.pokeCentral.get().then(render);
