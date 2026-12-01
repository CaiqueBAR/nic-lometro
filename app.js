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
const barEl = document.getElementById("bar");
const slider = document.getElementById("slider");
const saveBtn = document.getElementById("saveBtn");
const savedMsg = document.getElementById("savedMsg");
const updatedEl = document.getElementById("updated");

const normalDisplay = document.getElementById("normalDisplay");
const raivaDisplay = document.getElementById("raivaDisplay");
const soninhoDisplay = document.getElementById("soninhoDisplay");
const totoDisplay = document.getElementById("totoDisplay");
const fominhaDisplay = document.getElementById("fominhaDisplay");
const denguinhoDisplay = document.getElementById("denguinhoDisplay");
const preguicinhaDisplay = document.getElementById("preguicinhaDisplay");
const raivaBtn = document.getElementById("raivaBtn");
const soninhoBtn = document.getElementById("soninhoBtn");
const totoBtn = document.getElementById("totoBtn");
const fominhaBtn = document.getElementById("fominhaBtn");
const denguinhoBtn = document.getElementById("denguinhoBtn");
const preguicinhaBtn = document.getElementById("preguicinhaBtn");
const tickNow = document.getElementById("tickNow");

// bolha com o número atual acompanha o pegador do slider
function moveTick(level) {
  const frac = (level - 1) / 9;
  tickNow.style.setProperty("--p", frac);
  tickNow.textContent = level;
}

// cor da barra acompanha o humor: bravo (vermelho) → apaixonada (rosa)
const BAR_COLORS = [
  { from: "#f05a45", to: "#d62828", glow: "rgba(214, 40, 40, 0.55)" },
  { from: "#f87040", to: "#e14b22", glow: "rgba(225, 75, 34, 0.5)" },
  { from: "#ff8c42", to: "#f26b21", glow: "rgba(242, 107, 33, 0.5)" },
  { from: "#ffab4a", to: "#ff8c42", glow: "rgba(255, 140, 66, 0.45)" },
  { from: "#ffc85c", to: "#ffab4a", glow: "rgba(255, 171, 74, 0.45)" },
  { from: "#ffb3c8", to: "#ff8fb3", glow: "rgba(255, 143, 179, 0.45)" },
  { from: "#ff9ec0", to: "#ff6fa5", glow: "rgba(255, 111, 165, 0.5)" },
  { from: "#ff85b3", to: "#ff4d8d", glow: "rgba(255, 77, 141, 0.55)" },
  { from: "#ff6fa5", to: "#f72585", glow: "rgba(247, 37, 133, 0.6)" },
  { from: "#ff4d8d", to: "#e0218a", glow: "rgba(224, 33, 138, 0.7)" }
];

function applyBarColor(level) {
  const c = BAR_COLORS[Math.max(1, Math.min(10, level)) - 1];
  barEl.style.setProperty("--bar-from", c.from);
  barEl.style.setProperty("--bar-to", c.to);
  barEl.style.setProperty("--bar-glow", c.glow);
}

function renderLevel(level) {
  const idx = Math.max(1, Math.min(10, level)) - 1;
  const l = LEVELS[idx];
  emojiEl.textContent = l.emoji;
  emojiEl.style.transform = "scale(1.15)";
  setTimeout(() => (emojiEl.style.transform = "scale(1)"), 200);
  levelLabelEl.textContent = l.label;
  levelNumberEl.textContent = level;
  barEl.style.width = (level * 10) + "%";
  applyBarColor(level);
  moveTick(level);
}

let currentStatus = null;

function applyStatus(status) {
  const next = status || null;
  const isRaiva = next === "raiva";
  const isSoninho = next === "soninho";
  const isToto = next === "toto";
  const isFominha = next === "fominha";
  const isDenguinho = next === "denguinho";
  const isPreguicinha = next === "preguicinha";
  const isNormal = !isRaiva && !isSoninho && !isToto && !isFominha && !isDenguinho && !isPreguicinha;

  normalDisplay.hidden = !isNormal;
  raivaDisplay.hidden = !isRaiva;
  soninhoDisplay.hidden = !isSoninho;
  totoDisplay.hidden = !isToto;
  fominhaDisplay.hidden = !isFominha;
  denguinhoDisplay.hidden = !isDenguinho;
  preguicinhaDisplay.hidden = !isPreguicinha;
  // no modo raiva/soninho a barra some e o personagem ocupa o espaço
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
  const v = Number(e.target.value);
  const l = LEVELS[v - 1];
  emojiEl.textContent = l.emoji;
  levelLabelEl.textContent = l.label;
  levelNumberEl.textContent = v;
  barEl.style.width = (v * 10) + "%";
  applyBarColor(v);
  moveTick(v);
  // mexeu na barra = voltou pro humor normal, sem precisar do botão
  applyStatus(null);
});

const STATUS_MESSAGES = {
  raiva: "😡 Ela está com RAIVA! Foge ou leva um chocolate 🚨🍫",
  soninho: "😴 Ela está com Soninho... hora de ficar quietinho 🌙💤",
  toto: "💩 Totoooo!",
  fominha: "🤤 Ela está com Fominhaaa! Pede comida logo 🍕🍔",
  denguinho: "🥺 Ela está Denguinhoo... vai dar carinho 💕✨",
  preguicinha: "🦥 Ela está com Preguicinhaaa... modo sofá ativado ☁️"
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
  await update(moodRef, {
    level: finalLevel,
    status: finalStatus,
    updatedAt: Date.now()
  });
  notifyMoodChange({ level: finalLevel, status: finalStatus });
}

saveBtn.addEventListener("click", async () => {
  saveBtn.disabled = true;
  try {
    await saveMood({ level: Number(slider.value), status: null });
    savedMsg.style.color = "#d6336c";
    savedMsg.textContent = "Salvo 💗";
    setTimeout(() => (savedMsg.textContent = ""), 2000);
  } catch (err) {
    savedMsg.textContent = "Erro: " + err.message;
    savedMsg.style.color = "#ff8a8a";
  } finally {
    saveBtn.disabled = false;
  }
});

raivaBtn.addEventListener("click", async () => {
  await saveMood({ level: Number(slider.value), status: "raiva" });
});

soninhoBtn.addEventListener("click", async () => {
  await saveMood({ level: Number(slider.value), status: "soninho" });
});

totoBtn.addEventListener("click", async () => {
  await saveMood({ level: Number(slider.value), status: "toto" });
});

fominhaBtn.addEventListener("click", async () => {
  await saveMood({ level: Number(slider.value), status: "fominha" });
});

denguinhoBtn.addEventListener("click", async () => {
  await saveMood({ level: Number(slider.value), status: "denguinho" });
});

preguicinhaBtn.addEventListener("click", async () => {
  await saveMood({ level: Number(slider.value), status: "preguicinha" });
});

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

