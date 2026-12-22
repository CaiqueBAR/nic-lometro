import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getDatabase, ref, onValue, update
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const moodRef = ref(db, "mood");

const LEVELS = [
  { emoji: "😡", label: "Péssimo, foge 🚨" },
  { emoji: "😠", label: "Bicuda" },
  { emoji: "😤", label: "EMBUURADA" },
  { emoji: "🙁", label: "._." },
  { emoji: "😐", label: "Neutra" },
  { emoji: "🙂", label: "De boa" },
  { emoji: "😊", label: "Bem 💕" },
  { emoji: "😄", label: "Felizzinha 💖" },
  { emoji: "🥰", label: "UMA TATALUUGUINHA🐢" },
  { emoji: "🤩", label: "MUITOOOOOOOOOOOOOOOOOOO FELIZ 💞" }
];

const emojiEl = document.getElementById("emoji");
const levelLabelEl = document.getElementById("levelLabel");
const levelNumberEl = document.getElementById("levelNumber");
const slider = document.getElementById("slider");
const sliderWrap = document.getElementById("sliderWrap");
const saveBtn = document.getElementById("saveBtn");
const saveLabel = document.getElementById("saveLabel");
const savedMsg = document.getElementById("savedMsg");
const updatedEl = document.getElementById("updated");

const normalDisplay = document.getElementById("normalDisplay");
const raivaDisplay = document.getElementById("raivaDisplay");
const soninhoDisplay = document.getElementById("soninhoDisplay");
const totoDisplay = document.getElementById("totoDisplay");
const fominhaDisplay = document.getElementById("fominhaDisplay");
const denguinhoDisplay = document.getElementById("denguinhoDisplay");
const preguicinhaDisplay = document.getElementById("preguicinhaDisplay");
const xodadiiiDisplay = document.getElementById("xodadiiiDisplay");
const raivaBtn = document.getElementById("raivaBtn");
const soninhoBtn = document.getElementById("soninhoBtn");
const totoBtn = document.getElementById("totoBtn");
const fominhaBtn = document.getElementById("fominhaBtn");
const denguinhoBtn = document.getElementById("denguinhoBtn");
const preguicinhaBtn = document.getElementById("preguicinhaBtn");
const xodadiiiBtn = document.getElementById("xodadiiiBtn");
const tickNow = document.getElementById("tickNow");

// o pegador mostra o número atual e desliza junto com o preenchimento
function moveTick(level) {
  const frac = (level - 1) / 9;
  sliderWrap.style.setProperty("--p", frac);
  tickNow.textContent = level;
}

// cor da barra acompanha o humor: bravo (vermelho) → apaixonada (rosa)
const BAR_COLORS = [
  { from: "#f05a45", to: "#d62828" },
  { from: "#f87040", to: "#e14b22" },
  { from: "#ff8c42", to: "#f26b21" },
  { from: "#ffab4a", to: "#ff8c42" },
  { from: "#ffc85c", to: "#ffab4a" },
  { from: "#ffb3c8", to: "#ff8fb3" },
  { from: "#ff9ec0", to: "#ff6fa5" },
  { from: "#ff85b3", to: "#ff4d8d" },
  { from: "#ff6fa5", to: "#f72585" },
  { from: "#ff4d8d", to: "#e0218a" }
];

function applyBarColor(level) {
  const c = BAR_COLORS[Math.max(1, Math.min(10, level)) - 1];
  sliderWrap.style.setProperty("--bar-from", c.from);
  sliderWrap.style.setProperty("--bar-to", c.to);
}

const lessMotion = matchMedia("(prefers-reduced-motion: reduce)");

function renderLevel(level) {
  const idx = Math.max(1, Math.min(10, level)) - 1;
  const l = LEVELS[idx];
  // só anima quando o emoji realmente mudou
  if (emojiEl.textContent !== l.emoji && !lessMotion.matches) {
    emojiEl.animate(
      [{ opacity: 0.2, transform: "scale(0.88)" }, { opacity: 1, transform: "scale(1)" }],
      { duration: 260, easing: "cubic-bezier(0.22, 0.8, 0.3, 1)" }
    );
  }
  emojiEl.textContent = l.emoji;
  levelLabelEl.textContent = l.label;
  levelNumberEl.textContent = level;
  applyBarColor(level);
  moveTick(level);
}

let currentStatus = null;

const STATUS_BUTTONS = {
  raiva: raivaBtn,
  soninho: soninhoBtn,
  toto: totoBtn,
  fominha: fominhaBtn,
  denguinho: denguinhoBtn,
  preguicinha: preguicinhaBtn,
  xodadiii: xodadiiiBtn
};

function applyStatus(status) {
  const next = status || null;
  const isRaiva = next === "raiva";
  const isSoninho = next === "soninho";
  const isToto = next === "toto";
  const isFominha = next === "fominha";
  const isDenguinho = next === "denguinho";
  const isPreguicinha = next === "preguicinha";
  const isXodadiii = next === "xodadiii";
  const isNormal = !isRaiva && !isSoninho && !isToto && !isFominha && !isDenguinho
    && !isPreguicinha && !isXodadiii;

  normalDisplay.hidden = !isNormal;
  raivaDisplay.hidden = !isRaiva;
  soninhoDisplay.hidden = !isSoninho;
  totoDisplay.hidden = !isToto;
  fominhaDisplay.hidden = !isFominha;
  denguinhoDisplay.hidden = !isDenguinho;
  preguicinhaDisplay.hidden = !isPreguicinha;
  xodadiiiDisplay.hidden = !isXodadiii;
  // destaca o botão da emoção ativa
  for (const [key, btn] of Object.entries(STATUS_BUTTONS)) {
    btn.setAttribute("aria-pressed", String(key === next));
  }
  document.body.classList.toggle("status-mode", !isNormal);

  // só treme quando ACABOU de entrar na raiva
  if (isRaiva && currentStatus !== "raiva") {
    document.body.classList.add("shake");
    setTimeout(() => document.body.classList.remove("shake"), 600);
  }
  currentStatus = next;
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return "Atualizado em " + d.toLocaleString("pt-BR");
}

onValue(moodRef, (snap) => {
  const data = snap.val() || { level: 5, status: null, updatedAt: null };
  renderLevel(data.level ?? 5);
  slider.value = data.level ?? 5;
  applyStatus(data.status || null);
  updatedEl.textContent = formatTime(data.updatedAt);
  seenAt = data.seenAt ?? null;
  renderSeen();
});

slider.addEventListener("input", (e) => {
  renderLevel(Number(e.target.value));
  // mexeu na barra = voltou pro humor normal, sem precisar do botão
  applyStatus(null);
});

const STATUS_MESSAGES = {
  raiva: "😡 Ela está com RAIVA! Foge ou leva um chocolate 🚨🍫",
  soninho: "😴 Ela está com Soninho... hora de ficar quietinho 🌙💤",
  toto: "💩 Totoooo!",
  fominha: "🤤 Ela está com Fominhaaa! Pede comida logo 🍕🍔",
  denguinho: "🥺 Ela está Denguinhoo... vai dar carinho 💕✨",
  preguicinha: "🦥 Ela está com Preguicinhaaa... modo sofá ativado ☁️",
  xodadiii: "😢 Ela está Xodadiiii... com saudades de você 💭💕"
};

const NTFY_TOPIC = "nicolometro-caique-8f4k2m";
const SITE_URL = "https://caiquebar.github.io/nic-lometro/";
const ICON_URL = "https://caiquebar.github.io/nic-lometro/apple-touch-icon.png";

function notifyMoodChange({ level, status }) {
  const lvl = Math.max(1, Math.min(10, level ?? Number(slider.value)));
  const l = LEVELS[lvl - 1];
  const message = status && STATUS_MESSAGES[status]
    ? STATUS_MESSAGES[status]
    : `${l.emoji} Humor ${lvl}/10 — ${l.label}`;

  const payload = {
    topic: NTFY_TOPIC,
    title: "Nicolômetro 💕",
    message,
    priority: status === "raiva" ? 4 : 3,
    click: SITE_URL,
    icon: ICON_URL
  };

  fetch("https://ntfy.sh", {
    method: "POST",
    body: JSON.stringify(payload),
    keepalive: true
  }).catch(() => {});
}

// update (e não set) pra não apagar o seenAt que vive no mesmo nó
async function saveMood({ level, status }) {
  const finalLevel = level ?? Number(slider.value);
  const finalStatus = status ?? null;
  notifyMoodChange({ level: finalLevel, status: finalStatus });
  await update(moodRef, {
    level: finalLevel,
    status: finalStatus,
    updatedAt: Date.now()
  });
}

// ── Salvar, com trava contra clique repetido ──
// Cada gravação dispara uma notificação, então enquanto uma está em
// andamento (e por um instante depois) os outros toques são ignorados.
const MIN_LOCK = 700;
const SAVE_TIMEOUT = 8000;
let saving = false;
let msgTimer = null;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function showMsg(text, ms = 2200) {
  clearTimeout(msgTimer);
  savedMsg.textContent = text;
  msgTimer = setTimeout(() => (savedMsg.textContent = ""), ms);
}

// devolve true só quando o Firebase confirmou
async function guardedSave(mood) {
  saving = true;
  try {
    const [result] = await Promise.all([
      // sem internet o Firebase espera pra sempre: não deixa a tela travada
      Promise.race([
        saveMood(mood).then(() => "ok"),
        wait(SAVE_TIMEOUT).then(() => "timeout")
      ]),
      wait(MIN_LOCK)
    ]);
    if (result === "timeout") {
      showMsg("Sem internet? Deixa aberto que salva quando voltar", 6000);
      return false;
    }
    return true;
  } catch (err) {
    showMsg("Não deu pra salvar: " + err.message, 6000);
    return false;
  } finally {
    saving = false;
  }
}

let saveLabelTimer = null;
function setSaveState(state, text) {
  clearTimeout(saveLabelTimer);
  saveBtn.dataset.state = state;
  saveLabel.textContent = text;
}

saveBtn.addEventListener("click", async () => {
  if (saving) return;
  setSaveState("saving", "Salvando…");
  const ok = await guardedSave({ level: Number(slider.value), status: null });
  if (!ok) return setSaveState("idle", "Salvar humor 💗");
  setSaveState("saved", "Salvo 💗");
  saveLabelTimer = setTimeout(() => setSaveState("idle", "Salvar humor 💗"), 2000);
});

for (const [status, btn] of Object.entries(STATUS_BUTTONS)) {
  btn.addEventListener("click", async () => {
    if (saving) return;
    if (await guardedSave({ level: Number(slider.value), status })) showMsg("Salvo 💗");
  });
}

// ── "Visto" manual ──
// O contador fica sempre à vista e sobe sozinho. Apertar o botão
// zera pra "visto agora". seenAt vive dentro do nó mood.
const seenBtn = document.getElementById("seenBtn");
const seenPill = document.getElementById("seenPill");

let seenAt = null;

function relativeTime(ts) {
  const minutes = Math.floor((Date.now() - ts) / 60000);
  if (minutes < 1) return "visto agora";
  if (minutes === 1) return "visto há 1 min";
  if (minutes < 60) return `visto há ${minutes} min`;

  const hours = Math.floor(minutes / 60);
  if (hours === 1) return "visto há 1 hora";
  if (hours < 24) return `visto há ${hours} horas`;

  const days = Math.floor(hours / 24);
  if (days === 1) return "visto há 1 dia";
  return `visto há ${days} dias`;
}

function renderSeen() {
  seenPill.textContent = seenAt ? relativeTime(seenAt) : "nunca visto";
}

seenBtn.addEventListener("click", async () => {
  seenBtn.disabled = true;
  try {
    const now = Date.now();
    await update(moodRef, { seenAt: now });
    seenAt = now;
    renderSeen();
    seenPill.classList.remove("just-seen");
    void seenPill.offsetWidth; // reinicia a animação
    seenPill.classList.add("just-seen");
  } catch {
    seenPill.textContent = "não deu pra salvar";
  } finally {
    seenBtn.disabled = false;
  }
});

renderSeen();
setInterval(renderSeen, 1000);

