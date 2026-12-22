/* Conversa, reações e lista de filmes da sala.
   Conversa e filmes ficam no banco (nó "cinema", só as duas contas leem).
   As reações vão direto de um navegador para o outro e não ficam guardadas. */

import {
  ref, onValue, push, set, update, remove, query, limitToLast
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

const $ = (id) => document.getElementById(id);
const EMOJIS = ["💕", "😂", "😱", "😭", "😍", "👏"];
const HISTORY = 150;         // mensagens carregadas ao entrar

// { db, who, names, now, sendReaction, toast }: existe só enquanto se está na sala
let room = null;
let offs = [];
let messages = [];
let movies = [];
let joinedAt = 0;
let filmTab = "want";

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text; // sempre texto puro, nunca HTML
  if (tag === "button") el.type = "button";
  return el;
}
const node = (path) => ref(room.db, `cinema/${path}`);
const failed = () => room?.toast("Não salvou. Confere a internet e tenta de novo.");

export function startSocial(options) {
  stopSocial();
  room = options;
  joinedAt = room.now();
  let lastPick = null;
  offs = [
    onValue(query(node("chat"), limitToLast(HISTORY)), (snap) => onMessages(snap.val() || {})),
    onValue(node("movies"), (snap) => {
      movies = Object.entries(snap.val() || {}).map(([id, m]) => ({ id, ...m }));
      renderMovies();
    }),
    onValue(node("pick"), (snap) => {
      const pick = snap.val();
      if (!pick || pick.id === lastPick) return;
      lastPick = pick.id;
      if (room.now() - pick.at < 8000) showPick(pick);
    })
  ];
}

export function stopSocial() {
  offs.forEach((off) => off());
  offs = [];
  room = null;
  messages = [];
  movies = [];
  closeSide();
  closePick();
  $("tray").hidden = true;
  $("fx").replaceChildren();
  $("bubbles").replaceChildren();
  setUnread(0);
}

/* ═════════ Painel ao lado do vídeo ═════════ */

const phone = matchMedia("(max-width: 640px), (max-height: 520px) and (orientation: landscape)");
const side = $("side");

function openSide(tab) {
  if (!side.hidden && side.dataset.tab === tab) return closeSide();
  side.hidden = false;
  side.dataset.tab = tab;
  document.body.classList.add("side-open");
  for (const b of side.querySelectorAll("[data-tab-btn]")) b.setAttribute("aria-pressed", String(b.dataset.tabBtn === tab));
  $("tray").hidden = true;
  if (tab === "chat") {
    $("bubbles").replaceChildren();
    markRead();
    renderChat(true);
    if (!phone.matches) $("chatInput").focus(); // no celular o teclado só sobe se a pessoa tocar
  }
}
function closeSide() {
  side.hidden = true;
  document.body.classList.remove("side-open");
}
$("chatBtn").addEventListener("click", () => openSide("chat"));
$("filmsBtn").addEventListener("click", () => openSide("films"));
$("sideClose").addEventListener("click", closeSide);
for (const b of side.querySelectorAll("[data-tab-btn]")) {
  b.addEventListener("click", () => { if (side.dataset.tab !== b.dataset.tabBtn) openSide(b.dataset.tabBtn); });
}
side.addEventListener("keydown", (e) => {
  e.stopPropagation(); // digitar aqui não aciona atalhos da sala
  if (e.key === "Escape") closeSide();
});

// o teclado do iPhone cobre a página em vez de encolher: encolhe na mão
const vv = window.visualViewport;
vv?.addEventListener("resize", () => {
  const typing = innerHeight - vv.height > 120 && vv.scale === 1;
  document.body.style.setProperty("--room-height", typing ? `${vv.height}px` : "100dvh");
  if (typing) scrollTo(0, 0);
  if (!side.hidden && side.dataset.tab === "chat") $("chatList").scrollTop = $("chatList").scrollHeight;
});

/* ═════════ Conversa ═════════ */

const readKey = () => `chatRead:${room.who}`;
const chatOpen = () => !side.hidden && side.dataset.tab === "chat" && !document.hidden;

function onMessages(all) {
  const known = new Set(messages.map((m) => m.id));
  messages = Object.entries(all).map(([id, m]) => ({ id, ...m })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const fresh = messages.filter((m) => !known.has(m.id) && m.by !== room.who && m.at > joinedAt - 2000);
  if (chatOpen()) markRead();
  else {
    const read = Number(localStorage.getItem(readKey()) || 0);
    setUnread(messages.filter((m) => m.by !== room.who && m.at > read).length);
    if (side.hidden || side.dataset.tab !== "chat") fresh.slice(-3).forEach(bubble);
  }
  renderChat(messages.at(-1)?.by === room.who);
}

function markRead() {
  if (!room) return;
  localStorage.setItem(readKey(), String(messages.at(-1)?.at || room.now()));
  setUnread(0);
}
document.addEventListener("visibilitychange", () => { if (room && chatOpen()) markRead(); });

function setUnread(n) {
  if (n) $("chatBtn").dataset.count = n > 9 ? "9+" : n;
  else delete $("chatBtn").dataset.count;
  $("chatBtn").setAttribute("aria-label", n ? `Conversa, ${n} não lidas` : "Conversa");
  document.title = `${n ? `(${n}) ` : ""}Sala de cinema 🍿`;
}

const onlyEmoji = (text) => text.length <= 16 && /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\s]+$/u.test(text);
const day = (t) => new Date(t).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
const hour = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

function renderChat(toEnd = false) {
  const list = $("chatList");
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const today = day(Date.now());
  let last = "";
  const items = [];
  for (const m of messages) {
    const d = day(m.at);
    if (d !== last) items.push(make("p", "day", d === today ? "Hoje" : d));
    last = d;
    const el = make("p", "msg" + (m.by === room?.who ? " mine" : "") + (onlyEmoji(m.text) ? " big" : ""), m.text);
    el.append(make("time", "", hour(m.at)));
    items.push(el);
  }
  if (!items.length) items.push(make("p", "empty", "Mandem a primeira mensagem 💌"));
  list.replaceChildren(...items);
  if (toEnd || atEnd) list.scrollTop = list.scrollHeight;
}

$("chatForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("chatInput");
  const text = input.value.trim().slice(0, 500);
  if (!text || !room) return;
  input.value = "";
  input.focus();
  try {
    await push(node("chat"), { by: room.who, text, at: room.now() });
  } catch {
    if (!input.value) input.value = text; // não perde o que foi escrito
    failed();
  }
});

// mensagem por cima do filme quando a conversa está fechada
function bubble(m) {
  const el = make("button", "bubble");
  el.append(make("strong", "", room.names[m.by] || ""), ` ${m.text}`);
  el.addEventListener("click", () => openSide("chat"));
  $("bubbles").append(el);
  while ($("bubbles").children.length > 3) $("bubbles").firstChild.remove();
  setTimeout(() => el.remove(), 7000);
}

/* ═════════ Reações ═════════ */

const calm = matchMedia("(prefers-reduced-motion: reduce)");

function fly(emoji) {
  const fx = $("fx");
  for (let i = 0; i < (calm.matches ? 1 : 3); i++) {
    const el = make("span", "", emoji);
    el.style.cssText = `left:${6 + Math.random() * 84}%;font-size:${1.7 + Math.random() * 2}rem;`
      + `--drift:${Math.round(Math.random() * 90 - 45)}px;animation-delay:${i * 0.13}s;animation-duration:${2.4 + Math.random() * 1.2}s`;
    fx.append(el);
    setTimeout(() => el.remove(), 4200);
  }
  while (fx.children.length > 60) fx.firstChild.remove();
}
export function receiveReaction(emoji) {
  if (room && EMOJIS.includes(emoji)) fly(emoji);
}
function react(emoji) {
  if (!room) return;
  fly(emoji);
  room.sendReaction(emoji);
}

for (const [i, emoji] of EMOJIS.entries()) {
  const b = make("button", "", emoji);
  b.title = `Tecla ${i + 1}`;
  b.addEventListener("click", () => react(emoji));
  $("tray").append(b);
}
$("reactBtn").addEventListener("click", () => ($("tray").hidden = !$("tray").hidden));
document.addEventListener("pointerdown", (e) => { if (!e.target.closest("#tray, #reactBtn")) $("tray").hidden = true; });
document.addEventListener("keydown", (e) => {
  if (!room || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.target.closest("input, select, textarea")) return;
  const emoji = EMOJIS[Number(e.key) - 1];
  if (emoji) react(emoji);
});

/* ═════════ Lista de filmes ═════════ */

$("movieForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("movieInput");
  const title = input.value.trim().slice(0, 100);
  if (!title || !room) return;
  if (movies.some((m) => m.title.toLowerCase() === title.toLowerCase())) return room.toast("Esse já está na lista de vocês.");
  input.value = "";
  filmTab = "want";
  try {
    await push(node("movies"), { title, by: room.who, at: room.now(), seen: false });
  } catch {
    input.value = title;
    failed();
  }
});
for (const b of document.querySelectorAll("[data-films]")) {
  b.addEventListener("click", () => {
    filmTab = b.dataset.films;
    renderMovies();
  });
}

function renderMovies() {
  const want = movies.filter((m) => !m.seen).sort((a, b) => b.at - a.at);
  const seen = movies.filter((m) => m.seen).sort((a, b) => (b.seenAt || 0) - (a.seenAt || 0));
  for (const b of document.querySelectorAll("[data-films]")) {
    const mine = b.dataset.films === "want" ? want : seen;
    b.setAttribute("aria-pressed", String(b.dataset.films === filmTab));
    b.textContent = `${b.dataset.films === "want" ? "Queremos ver" : "Já vimos"} (${mine.length})`;
  }
  $("drawBtn").hidden = filmTab !== "want" || want.length < 2;
  const list = filmTab === "want" ? want : seen;
  $("movieList").replaceChildren(...(list.length
    ? list.map(movieItem)
    : [make("li", "empty", filmTab === "want" ? "Coloquem aqui o que querem ver juntos 🎬" : "Quando terminarem um filme, marquem como visto e deem a nota.")]));
}

function movieItem(m) {
  const li = make("li", "movie");
  const text = make("div");
  text.append(make("strong", "", m.title), make("small", "", `ideia de ${room?.names[m.by] || "vocês"}`));
  const actions = make("div", "actions");

  const toggle = make("button", "", m.seen ? "Ver de novo" : "Já vimos");
  toggle.addEventListener("click", () => {
    update(node(`movies/${m.id}`), { seen: !m.seen, seenAt: m.seen ? null : room.now() }).catch(failed);
    if (!m.seen) room.toast("Marcado! Dá a sua nota em “Já vimos”.");
  });
  const del = make("button", "del", "Apagar");
  del.addEventListener("click", () => {
    // dois toques, para não apagar sem querer
    if (!del.dataset.sure) {
      del.dataset.sure = "1";
      del.textContent = "Apagar mesmo?";
      return void setTimeout(() => { delete del.dataset.sure; del.textContent = "Apagar"; }, 3000);
    }
    remove(node(`movies/${m.id}`)).catch(failed);
  });
  actions.append(toggle, del);
  li.append(text, actions);

  if (m.seen && room) {
    for (const who of [room.who, ...Object.keys(room.names).filter((k) => k !== room.who)]) li.append(stars(m, who));
  }
  return li;
}

function stars(m, who) {
  const mine = who === room.who;
  const score = m.ratings?.[who] || 0;
  const row = make("div", "stars");
  row.append(make("span", "", mine ? "Você" : room.names[who]));
  if (!mine) {
    row.append(make("span", "score", score ? "★".repeat(score) + "☆".repeat(5 - score) : "ainda sem nota"));
    return row;
  }
  for (let n = 1; n <= 5; n++) {
    const b = make("button", "", n <= score ? "★" : "☆");
    b.setAttribute("aria-label", `Nota ${n} de 5`);
    b.setAttribute("aria-pressed", String(n === score));
    b.addEventListener("click", () => set(node(`movies/${m.id}/ratings/${who}`), n === score ? null : n).catch(failed));
    row.append(b);
  }
  return row;
}

/* Sorteio: o resultado é decidido uma vez e a roleta gira igual nas duas telas */
$("drawBtn").addEventListener("click", () => {
  const titles = movies.filter((m) => !m.seen).map((m) => m.title);
  if (titles.length < 2) return;
  const winner = titles[crypto.getRandomValues(new Uint32Array(1))[0] % titles.length];
  set(node("pick"), { id: crypto.randomUUID(), at: room.now(), by: room.who, winner, titles: titles.slice(0, 30) }).catch(failed);
});

let pickTimer;
function showPick(pick) {
  closePick();
  if (phone.matches) closeSide(); // no celular o painel cobriria a roleta
  const title = $("pickTitle");
  $("pick").hidden = false;
  $("pickLabel").textContent = `${room.names[pick.by] || "Alguém"} pediu um sorteio…`;
  title.classList.remove("won");
  const names = pick.titles?.length ? pick.titles : [pick.winner];
  let i = Math.floor(Math.random() * names.length);
  let wait = 60;
  const end = performance.now() + 3000; // por relógio: aba escondida tem temporizador lento
  const spin = () => {
    if (performance.now() >= end) {
      title.textContent = pick.winner;
      title.classList.add("won");
      $("pickLabel").textContent = "Hoje vocês vão ver";
      ["💕", "😍", "💕"].forEach(fly);
      pickTimer = setTimeout(closePick, 9000);
      return;
    }
    title.textContent = names[i++ % names.length];
    wait *= 1.11;
    pickTimer = setTimeout(spin, wait);
  };
  spin();
}
function closePick() {
  clearTimeout(pickTimer);
  $("pick").hidden = true;
}
$("pick").addEventListener("click", closePick);
