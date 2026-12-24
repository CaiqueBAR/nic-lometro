import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getDatabase, ref, onValue, onChildAdded, push, set, remove, get, onDisconnect
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";
import { playIntro, stopIntro } from "./cinema-intro.js?v=1";
import { startSocial, stopSocial, receiveReaction } from "./cinema-social.js?v=1";

/* O Firebase só apresenta um navegador ao outro (nó "cinema").
   Vídeo e voz vão direto entre os dois, criptografados, por WebRTC. */

/* O Firebase guarda um login por "app" e divide ele entre todas as abas. Com um
   app para cada pessoa, as duas contas convivem no mesmo navegador: cada aba
   usa a sua, sem uma derrubar a outra. */
const seats = {};
function seat(who) {
  if (!seats[who]) {
    const app = initializeApp(firebaseConfig, who);
    seats[who] = { auth: getAuth(app), db: getDatabase(app) };
  }
  return seats[who];
}
let auth = null;             // login e banco da pessoa escolhida nesta aba
let db = null;

const $ = (id) => document.getElementById(id);
const screenEl = $("screen");
const film = $("film");
const preview = $("preview");
const filmSound = $("filmSound");
const voice = $("voice");
const otherCam = $("otherCam").querySelector("video");
const myCam = $("myCam").querySelector("video");

const QUALITY = {
  max:   { height: 1080, fps: 60, bitrate: 25_000_000 },
  film:  { height: 1080, fps: 30, bitrate: 16_000_000 },
  light: { height: 720,  fps: 30, bitrate: 4_000_000 }
};
const STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
const GRACE = 12000;         // queda curta de internet não derruba a sala
const AWAY_GRACE = 90000;    // quem foi para outro app tem mais tempo para voltar
const onPhone = /Android|iPhone|iPad|iPod/.test(navigator.userAgent);
const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia);
const canFile = Boolean(preview.captureStream);

/* As duas contas da sala. O e-mail é só um nome de usuário (não existe caixa
   postal). A senha fica no Firebase: nunca escreva ela aqui, o código é público. */
const PEOPLE = {
  nicoly: { name: "Nicoly", email: "nicoly@nicolometro.example.com" },
  caique: { name: "Caique", email: "caique@nicolometro.example.com" },
  // terceiro lugar da sala, só para passar o filme. Não é uma conta: usa o login que
  // já está salvo no computador (ou pede a senha de vocês na primeira vez)
  tela: { name: "Transmissão", email: "caique@nicolometro.example.com" }
};
const TV = "tela";
let isTv = false;            // esta aba é a Transmissão

let me = null;               // usuário logado
let myName = "";
let myKey = "";              // "nicoly" ou "caique"
let session = null;          // tudo que vive enquanto se está na sala
let clockOffset = 0;         // relógio do servidor - relógio daqui
const serverNow = () => Date.now() + clockOffset;

function show(view) { document.body.dataset.view = view; }

let toastTimer;
function toast(text, ms = 5000) {
  clearTimeout(toastTimer);
  $("toast").textContent = text;
  if (ms) toastTimer = setTimeout(() => ($("toast").textContent = ""), ms);
}

/* ═════════ Login ═════════ */

const AUTH_ERRORS = {
  "auth/invalid-credential": "Senha errada. Tenta de novo.",
  "auth/wrong-password": "Senha errada. Tenta de novo.",
  "auth/user-not-found": "Essa conta ainda não foi criada no Firebase.",
  "auth/too-many-requests": "Muitas tentativas. Espera uns minutos e tenta de novo.",
  "auth/network-request-failed": "Sem internet?",
  "auth/operation-not-allowed": "O login por e-mail e senha ainda não foi ligado no Firebase.",
  "auth/configuration-not-found": "O login ainda não foi ligado no Firebase."
};
const authError = (e) => AUTH_ERRORS[e.code] || "Não deu certo: " + (e.code || e.message);

let stopAuth = null;
let turn = 0;                // descarta uma escolha que ficou para trás
async function choose(who, enter = false) {
  const mine = ++turn;
  stopAuth?.();
  stopAuth = null;
  me = null;
  myName = PEOPLE[who].name;
  myKey = who;
  isTv = who === TV;
  document.body.classList.toggle("tv", isTv);
  sessionStorage.setItem("who", who); // só desta aba
  show("loading");
  const owner = isTv ? await savedSeat() : who;
  if (turn !== mine) return;
  ({ auth, db } = seat(owner));
  // na Transmissão, só esquece a senha que foi digitada nela mesma
  $("logoutBtn").hidden = isTv && owner !== TV;
  stopAuth = onAuthStateChanged(auth, (user) => {
    if (!user && session) leave();
    const wasIn = me;
    me = user;
    if (user) {
      if (!isTv) localStorage.setItem("who", who); // sugestão para a próxima vez
      if (session) return;
      openLobby();
      if (enter) $("joinBtn").click(); // a Transmissão entra direto
      enter = false;
    } else if (wasIn) {
      forgetTab();
    } else {
      openLogin(who);
    }
  });
}
// alguém já entrou neste navegador? A Transmissão aproveita esse login
async function savedSeat() {
  const saved = (who) => new Promise((done) => {
    const off = onAuthStateChanged(seat(who).auth, (user) => { off(); done(user); });
  });
  for (const who of new Set([TV, localStorage.getItem("who") || "caique", "caique", "nicoly"])) {
    if (PEOPLE[who] && await saved(who)) return who;
  }
  return TV;
}
function forgetTab() {
  turn++;
  stopAuth?.();
  stopAuth = null;
  me = null;
  sessionStorage.removeItem("who");
  show("who");
}

function openLobby() {
  $("hello").textContent = isTv ? "Transmissão 📺" : `Oi, ${myName}! 💕`;
  $("lobbyText").textContent = isTv
    ? "Este computador só passa o filme. Vocês assistem e conversam pelos celulares."
    : "Coloque o fone de ouvido. Sem ele, o som do filme volta pelo microfone e vira eco.";
  show("lobby");
}

function peek(visible) {
  $("password").type = visible ? "text" : "password";
  $("peekBtn").textContent = visible ? "Ocultar" : "Mostrar";
  $("peekBtn").setAttribute("aria-label", visible ? "Ocultar senha" : "Mostrar senha");
}
$("peekBtn").addEventListener("click", () => {
  peek($("password").type === "password");
  $("password").focus();
});

function openLogin(who) {
  $("account").value = PEOPLE[who].email;
  $("loginTitle").textContent = isTv ? "Transmissão 📺" : `Oi, ${PEOPLE[who].name}! 💕`;
  $("loginNote").hidden = !isTv;
  $("loginMsg").textContent = "";
  $("password").value = "";
  peek(false);
  show("login");
  $("password").focus();
}
for (const btn of document.querySelectorAll("[data-who]")) {
  btn.addEventListener("click", () => choose(btn.dataset.who, btn.dataset.who === TV));
}
$("switchBtn").addEventListener("click", forgetTab);
$("changeBtn").addEventListener("click", forgetTab);

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("loginForm").querySelector(".primary");
  btn.disabled = true;
  $("loginMsg").textContent = "";
  peek(false); // volta a esconder, pra o navegador oferecer salvar a senha
  try {
    await signInWithEmailAndPassword(auth, $("account").value, $("password").value);
    $("password").value = "";
  } catch (err) {
    $("loginMsg").textContent = authError(err);
    $("password").select();
  } finally {
    btn.disabled = false;
  }
});

$("logoutBtn").addEventListener("click", () => {
  localStorage.removeItem("who");
  signOut(auth);
});

/* ═════════ Entrar e sair da sala ═════════ */

$("joinBtn").addEventListener("click", async () => {
  $("joinBtn").disabled = true;
  $("lobbyMsg").textContent = "";
  try {
    await join();
  } catch (err) {
    console.error(err);
    leave();
    $("lobbyMsg").textContent = /permission/i.test(err.code || err.message)
      ? "Essa conta ainda não tem acesso à sala. Falta liberar nas regras do Firebase."
      : "Não deu pra entrar: " + err.message;
  } finally {
    $("joinBtn").disabled = false;
  }
});

async function join() {
  const s = session = {
    sid: crypto.randomUUID(),
    uid: isTv ? TV : me.uid,
    offs: [],                // listeners a desligar na saída
    timers: [],
    audio: new AudioContext(),
    mic: null,               // MediaStream do microfone
    cam: null,               // MediaStream da câmera
    share: null,             // { kind, name, stream, video, audio, at }
    mates: new Map(),        // quem mais está na sala: uid -> { uid, info, peer, goneTimer }
    gens: {},                // quantas vezes recomecei a ligação com cada um
    byes: new Set(),         // quem já se despediu, mas a presença ainda não sumiu
    early: [],               // sinais que chegaram antes da presença
    // a outra pessoa e a Transmissão, vistas de quem assiste
    get mate() { return isTv ? null : [...this.mates.values()].find((m) => m.uid !== TV); },
    get other() { return this.mate?.info || null; },
    get peer() { return this.mate?.peer || null; },
    get tela() { return isTv ? null : this.mates.get(TV)?.info || null; },
    get peers() { return [...this.mates.values()].map((m) => m.peer).filter(Boolean); }
  };
  s.audio.resume();
  startKeepAlive(); // no toque de entrar, quando o navegador libera som

  if (!isTv) try {
    s.mic = await openMic();
  } catch (err) {
    toast(deviceError(err, "microfone") + " Você ouve, mas não é ouvido.", 12000);
  }
  if (session !== s) return stopTracks(s.mic);
  audioMode(s.mic ? "play-and-record" : "playback");
  setOutput();

  // servidores TURN ficam no banco, e não no código, porque têm senha
  const ice = (await get(ref(db, "cinema/config/iceServers"))).val();
  s.iceServers = ice ? [...STUN, ...Object.values(ice)] : STUN;

  const inbox = ref(db, `cinema/signals/${s.uid}`);
  await remove(inbox);
  if (session !== s) return;

  s.offs.push(
    onValue(ref(db, ".info/serverTimeOffset"), (snap) => (clockOffset = snap.val() || 0)),
    onValue(ref(db, ".info/connected"), (snap) => { if (snap.val()) announce(s); }),
    onValue(ref(db, "cinema/presence"), (snap) => onPresence(s, snap.val() || {})),
    onChildAdded(inbox, (snap) => {
      const msg = snap.val();
      remove(snap.ref);
      onSignal(s, msg);
    }),
    onValue(ref(db, "cinema/cue"), (snap) => onCue(s, snap.val()))
  );
  s.timers.push(setInterval(() => updateStats(s), 2000));

  show("room");
  if (!history.state?.room) history.pushState({ room: true }, "");
  if (!isTv) playIntro(s.audio);
  if (!isTv) startSocial({
    db, who: myKey, toast, now: serverNow,
    names: Object.fromEntries(Object.entries(PEOPLE).map(([key, p]) => [key, p.name])),
    sendReaction(emoji) {
      if (s.peer?.fun?.readyState === "open") s.peer.fun.send(emoji);
    }
  });
  keepAwake();
  render();
  layout();
}

const myPresence = (s) => ref(db, `cinema/presence/${s.uid}`);

// o que a outra pessoa precisa saber sobre mim
const status = (s) => ({
  mic: micOn(s),
  cam: Boolean(s.cam),
  away: onPhone && document.hidden,
  sharingAt: s.share?.at || null,
  shareKind: s.share?.kind || null,
  gens: s.gens,
  shareName: s.share?.name || null,
  shareAudioOnly: Boolean(s.share && !s.share.video),
  sharePaused: Boolean(s.share?.kind === "file" && preview.paused)
});
// sempre completa: se a internet caiu e apagou a presença, gravar só uma parte
// faria o outro lado achar que é outra pessoa e derrubar a ligação
const presence = (s) => ({ sid: s.sid, name: myName, ...status(s) });
const publish = (s) => set(myPresence(s), presence(s)).catch(() => {});

// refeito a cada reconexão: o Firebase apaga a presença quando a internet cai
async function announce(s) {
  if (session !== s) return;
  await onDisconnect(myPresence(s)).remove();
  if (session !== s) return;
  await set(myPresence(s), presence(s));
  s.announced = true;
}

function leave({ keepPresence = false } = {}) {
  const s = session;
  if (!s) return;
  session = null;
  s.offs.forEach((off) => off());
  s.timers.forEach(clearInterval);
  for (const mate of s.mates.values()) {
    clearTimeout(mate.goneTimer);
    if (mate.peer && !keepPresence) send(s, mate.peer, "bye"); // saída de propósito: avisa na hora
    closePeer(mate);
  }
  dropShare(s);
  stopTracks(s.mic);
  stopTracks(s.cam);
  keepAlive.pause();
  audioMode("auto");
  closeMenu();
  stopIntro();
  stopSocial();
  s.audio.close().catch(() => {});
  $("people").replaceChildren();
  wakeLock?.release().catch(() => {});
  setFull(false);
  closeAway();
  leavePip();
  if (navigator.mediaSession) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = "none";
  }
  onDisconnect(myPresence(s)).cancel().catch(() => {});
  if (!keepPresence) remove(myPresence(s)).catch(() => {});
  if (me) openLobby();
}
const stopTracks = (stream) => stream?.getTracks().forEach((t) => t.stop());

$("leaveBtn").addEventListener("click", () => leave());
// fechar a aba: avisa na hora em vez de esperar a conexão cair
addEventListener("pagehide", () => leave());

let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* sem suporte */ }
}
document.addEventListener("visibilitychange", () => {
  if (!session) return;
  if (onPhone) publish(session);
  if (!document.hidden) comeBack(session);
});
document.addEventListener("resume", () => session && comeBack(session)); // Android descongelou a página

/* Som quase mudo em repetição: para o celular, a sala vira um tocador de música, e
   ele deixa o navegador trabalhando em segundo plano. Só a ligação não conta como tal. */
const keepAlive = new Audio();
keepAlive.loop = true;
function startKeepAlive() {
  if (!keepAlive.src) {
    const rate = 8000;
    const samples = rate * 12; // curto demais não vale como mídia para o sistema
    const wav = new DataView(new ArrayBuffer(44 + samples * 2));
    const text = (at, t) => [...t].forEach((ch, i) => wav.setUint8(at + i, ch.charCodeAt(0)));
    text(0, "RIFF"); wav.setUint32(4, 36 + samples * 2, true); text(8, "WAVEfmt ");
    wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
    text(36, "data"); wav.setUint32(40, samples * 2, true);
    for (let i = 0; i < samples; i++) wav.setInt16(44 + i * 2, i % 2 ? 2 : -2, true); // inaudível
    keepAlive.src = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
  }
  keepAlive.play().catch(() => {});
}
// iPhone novo: diz que isto é uma chamada, e não um vídeo qualquer
function audioMode(mode) {
  try { if (navigator.audioSession) navigator.audioSession.type = mode; } catch { /* sem suporte */ }
}

// navegadores que cortam a chamada ao trocar de app
function browserTip() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) {
    if (navigator.standalone) return "Pelo ícone da tela inicial, o iPhone corta o som quando você troca de app. Abra este endereço direto no Safari.";
    if (/CriOS|FxiOS|EdgiOS|OPiOS|GSA|Instagram|FBAN|FBAV|WhatsApp/.test(ua) || !/Safari/.test(ua)) return "No iPhone, use o Safari: neste navegador o som é cortado quando você troca de app.";
  } else if (/Android/.test(ua) && /; wv\)|Instagram|FBAN|FBAV/.test(ua)) {
    return "Abra este endereço no Chrome: aqui dentro o som é cortado quando você troca de app.";
  }
  return "";
}
$("browserTip").textContent = browserTip();
$("browserTip").hidden = !browserTip();

/* ═════════ Trocar de tela sem derrubar a sala ═════════ */

// voltou para a página: religa o que o sistema tiver pausado enquanto isso
async function comeBack(s) {
  keepAwake();
  leavePip();
  s.audio.resume().catch(() => {});
  playAll();
  if (s.share?.kind === "screen") preview.play().catch(() => {});
  for (const peer of s.peers) if (["failed", "disconnected"].includes(peer.pc.connectionState)) recover(s, peer);
  // ligação ou outro aplicativo pode ter tomado o microfone ou a câmera
  // (o iPhone deixa a faixa "viva", porém muda: espera um pouco e pede de novo)
  let track = s.mic?.getAudioTracks()[0];
  if (track?.muted) await new Promise((r) => setTimeout(r, 1200));
  if (session !== s) return;
  track = s.mic?.getAudioTracks()[0];
  if (track && (track.readyState === "ended" || track.muted)) await useMic(track.enabled);
  if (session === s && s.cam && s.cam.getVideoTracks()[0]?.readyState === "ended") await toggleCam(true);
}

// fechar a aba no meio derruba os dois: o navegador pergunta antes
addEventListener("beforeunload", (e) => { if (session) e.preventDefault(); });

function openAway() {
  const frame = $("awayFrame");
  if (!frame.hasAttribute("src")) {
    frame.addEventListener("load", () => {
      // lá dentro, o botão da sala volta para esta sala em vez de abrir outra
      frame.contentDocument?.addEventListener("click", (e) => {
        if (!e.target.closest('a[href*="cinema.html"]')) return;
        e.preventDefault();
        closeAway();
      }, true);
    });
    frame.src = "./";
  }
  if (full) setFull(false);
  closeMenu();
  $("away").hidden = false;
  enterPip();
}
function closeAway() {
  if ($("away").hidden) return;
  $("away").hidden = true;
  leavePip();
}
$("backBtn").addEventListener("click", (e) => {
  if (!session) return;
  e.preventDefault();
  openAway();
});
$("returnBtn").addEventListener("click", closeAway);
// o "voltar" do celular também não derruba a sala
addEventListener("popstate", () => {
  if (!session) return;
  history.pushState({ room: true }, "");
  if ($("away").hidden) openAway();
  else closeAway();
});

/* Janela flutuante: o filme continua à vista em outra aba ou aplicativo */
const pipReady = (v) => v.readyState > 0 && v.videoWidth > 0;
function pipVideo() {
  const { mode } = screenEl.dataset;
  if ((mode === "watch" || mode === "both") && pipReady(film)) return film;
  if (mode === "idle" && !$("otherCam").hidden && pipReady(otherCam)) return otherCam;
  return null;
}
const canPip = document.pictureInPictureEnabled || Boolean(film.webkitSetPresentationMode);
async function enterPip() {
  const v = canPip && session && pipVideo();
  if (!v || document.pictureInPictureElement) return;
  try {
    if (v.requestPictureInPicture) await v.requestPictureInPicture();
    else v.webkitSetPresentationMode("picture-in-picture");
  } catch { /* o navegador só deixa em alguns momentos */ }
}
function leavePip() {
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  else for (const v of [film, otherCam]) if (v.webkitPresentationMode === "picture-in-picture") v.webkitSetPresentationMode("inline");
}
$("pipBtn").addEventListener("click", () => (document.pictureInPictureElement ? leavePip() : enterPip()));
film.autoPictureInPicture = true; // iPhone

/* Conta ao sistema que a sala está tocando: mantém o som com a tela apagada e
   deixa o Chrome abrir a janela flutuante sozinho ao trocar de aba. */
function setMedia(action, handler) {
  try { navigator.mediaSession?.setActionHandler(action, handler); } catch { /* sem suporte */ }
}
setMedia("enterpictureinpicture", enterPip);
for (const [action, paused] of [["play", true], ["pause", false]]) {
  setMedia(action, () => {
    const s = session;
    const isPaused = s?.share?.kind === "file" ? preview.paused : s && source(s)?.info.sharePaused;
    if (!$("playBtn").hidden && Boolean(isPaused) === paused) $("playBtn").click();
    else playAll(); // sem arquivo tocando, a conversa não pausa
  });
}
function mediaInfo(title) {
  if (!navigator.mediaSession || !window.MediaMetadata) return;
  if (navigator.mediaSession.metadata?.title !== title) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title, artist: "Sala de cinema", artwork: [{ src: "cinema-icon.png", sizes: "512x512", type: "image/png" }]
    });
  }
  navigator.mediaSession.playbackState = "playing";
}

/* ═════════ Quem está na sala ═════════ */

function onPresence(s, all) {
  if (session !== s) return;
  const mine = all[s.uid];
  if (mine?.sid && mine.sid !== s.sid && s.announced) {
    leave({ keepPresence: true });
    $("lobbyMsg").textContent = isTv
      ? "A Transmissão foi aberta em outro aparelho ou aba."
      : "Sua conta entrou na sala em outro aparelho ou aba.";
    return;
  }

  // outro aparelho meu fechou e levou a presença junto: refaz
  if (!mine && s.announced) announce(s);

  for (const [uid, info] of Object.entries(all)) {
    if (uid === s.uid || !info.sid || s.byes.has(linkId(info, s.uid))) continue;
    let mate = s.mates.get(uid);
    if (!mate) s.mates.set(uid, mate = { uid, peer: null, goneTimer: null });
    clearTimeout(mate.goneTimer);
    mate.goneTimer = null;
    mate.info = info;
    if (mate.peer?.sid !== linkId(info, s.uid)) openPeer(s, mate);
  }
  for (const mate of s.mates.values()) {
    // pode ser só uma oscilação: espera um pouco antes de encerrar
    if (!all[mate.uid]?.sid && !mate.goneTimer) waitFor(s, mate);
  }

  if (s.cam || s.share) tune(s);

  render();
}

// celular em segundo plano perde o aviso de presença, mas a ligação continua:
// só encerra quando a conexão direta também cair
function waitFor(s, mate) {
  const since = Date.now();
  const check = () => {
    if (session !== s || s.mates.get(mate.uid) !== mate) return;
    const alive = mate.peer?.pc.connectionState === "connected";
    if (alive || (mate.info.away && Date.now() - since < AWAY_GRACE)) mate.goneTimer = setTimeout(check, 3000);
    else mateLeft(s, mate);
  };
  mate.goneTimer = setTimeout(check, GRACE);
}

function mateLeft(s, mate, saidBye = false) {
  clearTimeout(mate.goneTimer);
  closePeer(mate);
  s.mates.delete(mate.uid);
  toast(mate.uid === TV ? "A Transmissão saiu da sala." : `${mate.info.name} saiu da sala.`);
  if (!saidBye) {
    // sumiu sem avisar: se voltar, a ligação entre nós dois recomeça do zero nas
    // duas pontas, sem mexer na ligação com o resto da sala
    s.gens[mate.uid] = (s.gens[mate.uid] || 0) + 1;
    publish(s);
  }
  render();
}

// identidade de alguém numa ligação específica
const linkId = ({ sid, gens }, uid) => (gens?.[uid] ? `${sid}/${gens[uid]}` : sid);

/* ═════════ Conexão direta ═════════
   Quatro faixas fixas (voz, vídeo e som do filme, câmera) criadas uma vez só.
   Começar ou parar de transmitir apenas troca o conteúdo da faixa, sem
   renegociar nada. Quem tem o uid menor faz sempre a oferta, então as
   duas pontas nunca se atropelam.
   A Transmissão tem uma ligação com cada celular, só de ida e só com o filme. */

function send(s, peer, kind, data = null) {
  push(ref(db, `cinema/signals/${peer.uid}`), {
    from: linkId(s, peer.uid), to: peer.sid, kind, data: data && JSON.stringify(data)
  }).catch((err) => console.warn("sinal não enviado", err));
}

function openPeer(s, mate) {
  closePeer(mate);
  const pc = new RTCPeerConnection({ iceServers: s.iceServers, bundlePolicy: "max-bundle" });
  const oneWay = isTv || mate.uid === TV;
  const peer = mate.peer = {
    pc, mate, sid: linkId(mate.info, s.uid), uid: mate.uid,
    oneWay, sends: !oneWay || isTv,
    offerer: oneWay ? isTv : s.uid < mate.uid,
    candidates: [], queue: Promise.resolve(), tries: 0
  };

  // reações: canal direto, sem ordem nem reenvio, para chegar na hora
  if (!oneWay) {
    peer.fun = pc.createDataChannel("fun", { negotiated: true, id: 0, ordered: false, maxRetransmits: 2 });
    peer.fun.onmessage = (e) => receiveReaction(e.data);
  }

  pc.onicecandidate = (e) => e.candidate && send(s, peer, "ice", e.candidate.toJSON());
  pc.onconnectionstatechange = () => {
    clearTimeout(peer.timer);
    if (pc.connectionState === "connected") { peer.tries = 0; peer.wasUp = true; tune(s); }
    if (pc.connectionState === "failed") recover(s, peer);
    if (pc.connectionState === "disconnected") peer.timer = setTimeout(() => recover(s, peer), 4000);
    render();
  };

  if (oneWay && isTv) {
    const filmStream = new MediaStream();
    peer.video = pc.addTransceiver("video", { direction: "sendonly", streams: [filmStream] });
    peer.sound = pc.addTransceiver("audio", { direction: "sendonly", streams: [filmStream] });
    preferCodecs(peer.video);
    enqueue(peer, () => makeOffer(s, peer));
  } else if (peer.offerer) {
    const filmStream = new MediaStream();
    peer.voice = pc.addTransceiver("audio", { direction: "sendrecv" });
    peer.video = pc.addTransceiver("video", { direction: "sendrecv", streams: [filmStream] });
    peer.sound = pc.addTransceiver("audio", { direction: "sendrecv", streams: [filmStream] });
    peer.cam = pc.addTransceiver("video", { direction: "sendrecv" });
    doubleVoice(peer.voice);
    preferCodecs(peer.video);
    preferCodecs(peer.cam);
    enqueue(peer, () => makeOffer(s, peer));
  }

  const early = s.early.filter((m) => m.from === peer.sid);
  s.early = s.early.filter((m) => m.from !== peer.sid).slice(-200);
  early.forEach((m) => onSignal(s, m));
}

function closePeer(mate) {
  const { peer } = mate;
  if (!peer) return;
  clearTimeout(peer.timer);
  peer.pc.onconnectionstatechange = null;
  peer.pc.close();
  mate.peer = null;
  if (peer.film && film.srcObject === peer.film) film.srcObject = filmSound.srcObject = null;
  if (peer.oneWay) return;
  voice.srcObject = null;
  otherCam.srcObject = null;
  $("unblockBtn").hidden = true;
}

// de onde vem o filme agora: se houver mais de uma transmissão, vale a mais recente
function source(s) {
  return [...s.mates.values()]
    .filter((m) => !isTv && m.info.sharingAt && m.peer?.pc.connectionState === "connected")
    .sort((a, b) => b.info.sharingAt - a.info.sharingAt)[0] || null;
}
function showFilm(s) {
  // sem ninguém passando, deixa como está; só prepara a primeira ligação
  const peer = source(s)?.peer || (!film.srcObject && s.peers.find((p) => p.film));
  if (!peer?.film || film.srcObject === peer.film) return;
  film.srcObject = peer.film;
  filmSound.srcObject = peer.filmSound;
  playAll();
}

function enqueue(peer, job) {
  peer.queue = peer.queue.then(job).catch((err) => {
    if (peer.pc.signalingState !== "closed") console.error("conexão:", err);
  });
}

function onSignal(s, msg) {
  if (session !== s || !msg?.to?.startsWith(s.sid)) return;
  const peer = s.peers.find((p) => p.sid === msg.from);
  if (!peer) return void s.early.push(msg);
  if (msg.to !== linkId(s, peer.uid)) return; // de uma ligação que já recomeçou
  if (msg.kind === "bye") {
    s.byes.add(msg.from);
    return mateLeft(s, peer.mate, true);
  }
  const data = msg.data && JSON.parse(msg.data);

  enqueue(peer, async () => {
    const { pc } = peer;
    if (pc.signalingState === "closed") return;
    if (msg.kind === "offer") {
      await pc.setRemoteDescription(data);
      if (peer.oneWay) {
        [peer.video, peer.sound] = pc.getTransceivers();
      } else if (!peer.voice) {
        [peer.voice, peer.video, peer.sound, peer.cam] = pc.getTransceivers();
        for (const t of pc.getTransceivers()) t.direction = "sendrecv";
        const filmStream = new MediaStream();
        // mesmo stream = o navegador do outro lado mantém som e imagem casados
        peer.video.sender.setStreams?.(filmStream);
        peer.sound.sender.setStreams?.(filmStream);
        doubleVoice(peer.voice);
        preferCodecs(peer.video);
        if (peer.cam) preferCodecs(peer.cam);
      }
      await applyLocal(pc, await pc.createAnswer());
      send(s, peer, "answer", pc.localDescription.toJSON());
      await ready(s, peer);
    } else if (msg.kind === "answer") {
      if (pc.signalingState !== "have-local-offer") return;
      await pc.setRemoteDescription(data);
      await ready(s, peer);
    } else if (msg.kind === "ice") {
      if (pc.remoteDescription) await pc.addIceCandidate(data).catch(() => {});
      else peer.candidates.push(data);
    } else if (msg.kind === "restart") {
      await makeOffer(s, peer, true);
    }
  });
}

async function makeOffer(s, peer, iceRestart = false) {
  const { pc } = peer;
  if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" });
  if (pc.signalingState !== "stable") return;
  await applyLocal(pc, await pc.createOffer({ iceRestart }));
  send(s, peer, "offer", pc.localDescription.toJSON());
}

// roda nas duas pontas assim que a negociação fecha
async function ready(s, peer) {
  for (const c of peer.candidates.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
  if (!peer.film && !isTv) {
    peer.film = new MediaStream([peer.video.receiver.track]);
    peer.filmSound = new MediaStream([peer.sound.receiver.track]);
    if (peer.voice) voice.srcObject = new MediaStream([peer.voice.receiver.track]);
    if (peer.cam) otherCam.srcObject = new MediaStream([peer.cam.receiver.track]);
    // uma folguinha no filme evita engasgo; a voz fica sem folga nenhuma
    for (const t of [peer.video, peer.sound]) {
      if ("jitterBufferTarget" in t.receiver) t.receiver.jitterBufferTarget = 150;
    }
    showFilm(s);
    playAll();
  }
  await peer.voice?.sender.replaceTrack(s.mic?.getAudioTracks()[0] || null);
  await peer.cam?.sender.replaceTrack(s.cam?.getVideoTracks()[0] || null);
  await loadShare(s, [peer]);
}

function recover(s, peer) {
  if (session !== s || peer.mate.peer !== peer) return;
  peer.tries++;
  if (peer.tries === 3) {
    toast(peer.wasUp
      ? "A conexão caiu. Continuo tentando voltar…"
      : "A internet de um de vocês bloqueia a conexão direta. Vai precisar de um servidor TURN (tá explicado no README).", 0);
  }
  if (peer.offerer) enqueue(peer, () => makeOffer(s, peer, true));
  else send(s, peer, "restart");
  clearTimeout(peer.timer);
  peer.timer = setTimeout(() => {
    if (peer.pc.connectionState !== "connected") recover(s, peer);
  }, 12000);
}

/* Som em estéreo e alta taxa (o padrão é voz mono) e vídeo que já começa bom,
   em vez de subir a qualidade aos poucos. */
function boost(sdp) {
  const opus = [...sdp.matchAll(/a=rtpmap:(\d+) opus\/48000/gi)].map((m) => m[1]);
  const vids = [...sdp.matchAll(/a=rtpmap:(\d+) (?:H264|VP9|AV1)\/90000/gi)].map((m) => m[1]);
  return sdp.replace(/^a=fmtp:(\d+) (.+?)(\r?)$/gm, (line, pt, params, cr) => {
    if (opus.includes(pt) && !/stereo=1/.test(params)) {
      return `a=fmtp:${pt} ${params};stereo=1;sprop-stereo=1;maxaveragebitrate=320000${cr}`;
    }
    if (vids.includes(pt) && !/x-google-start/.test(params)) {
      return `a=fmtp:${pt} ${params};x-google-start-bitrate=8000${cr}`;
    }
    return line;
  });
}
async function applyLocal(pc, desc) {
  try {
    await pc.setLocalDescription({ type: desc.type, sdp: boost(desc.sdp) });
  } catch {
    await pc.setLocalDescription(desc);
  }
}

// H.264 primeiro: quase todo aparelho codifica e toca por hardware
function preferCodecs(transceiver) {
  const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs;
  if (!codecs || !transceiver.setCodecPreferences) return;
  const rank = (c) => {
    const i = ["video/h264", "video/vp9", "video/vp8"].indexOf(c.mimeType.toLowerCase());
    return i < 0 ? 9 : i;
  };
  try { transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b))); } catch { /* padrão do navegador */ }
}

// voz enviada em dobro (RED): se um pacote se perde, o seguinte traz a cópia
function doubleVoice(transceiver) {
  const codecs = RTCRtpReceiver.getCapabilities?.("audio")?.codecs;
  if (!transceiver.setCodecPreferences || !codecs?.some((k) => k.mimeType.toLowerCase() === "audio/red")) return;
  const red = (k) => (k.mimeType.toLowerCase() === "audio/red" ? 0 : 1);
  try { transceiver.setCodecPreferences([...codecs].sort((a, b) => red(a) - red(b))); } catch { /* fica no normal */ }
}

async function setEncoding(sender, values, extra = {}) {
  const p = sender.getParameters();
  if (!p.encodings?.length) return;
  Object.assign(p, extra);
  Object.assign(p.encodings[0], values);
  await sender.setParameters(p).catch((err) => console.warn("qualidade:", err.message));
}

// um ajuste por vez: dois ao mesmo tempo se anulam
function tune(s) {
  return Promise.all(s.peers.filter((p) => p.sends && p.video).map((peer) => (
    peer.tuning = (peer.tuning || Promise.resolve()).then(() => applyQuality(s, peer)).catch(() => {})
  )));
}
async function applyQuality(s, peer) {
  if (peer.mate.peer !== peer) return;
  if (peer.voice) await setEncoding(peer.voice.sender, { maxBitrate: 96_000, priority: "high", networkPriority: "high" });
  // com filme na tela a câmera vira miniatura: a internet fica pro filme
  const film = s.share || source(s);
  if (s.cam && peer.cam) await setEncoding(peer.cam.sender, {
    maxBitrate: film ? 800_000 : 4_000_000, priority: film ? "very-low" : "medium"
  });
  if (!s.share) return;
  if (s.share.video) {
    const q = QUALITY[$("quality").value];
    const height = s.share.video.getSettings().height || preview.videoHeight || q.height;
    await setEncoding(peer.video.sender, {
      maxBitrate: q.bitrate,
      priority: "high",
      networkPriority: "high",
      maxFramerate: q.fps,
      scaleResolutionDownBy: Math.max(1, height / q.height)
    }, { degradationPreference: "maintain-framerate" });
  }
  if (s.share.audio) await setEncoding(peer.sound.sender, { maxBitrate: 320_000, priority: "high", networkPriority: "high" });
}

/* ═════════ Transmitir ═════════ */

const ACTIONS = {
  screen: () => (session?.share?.kind === "screen" ? stopShare() : canShare ? openMenu($("shareBtn"), "share") : shareScreen()),
  file: () => (session?.share?.kind === "file" ? stopShare() : $("fileInput").click()),
  cam: () => toggleCam()
};
for (const btn of document.querySelectorAll("[data-do]")) {
  btn.addEventListener("click", () => session && ACTIONS[btn.dataset.do]());
}

const BLOCKED = "Este navegador bloqueou o compartilhamento de tela. Abra a sala no Chrome ou no Edge do computador.";

// o motivo fica escrito na tela até a próxima tentativa, e não só num aviso que some
function shareFailed(s, reason) {
  if (session !== s) return;
  s.problem = reason;
  if (s.share || source(s) || s.cam || s.other?.cam) toast(reason, 12000);
  render();
}

let choosing = false;        // a janela de escolha já está aberta
let skipSound = false;       // o som do computador falhou na última tentativa
for (const btn of document.querySelectorAll("[data-surface]")) {
  btn.addEventListener("click", () => {
    closeMenu();
    if (session) shareScreen(btn.dataset.surface);
  });
}

// o navegador consegue tirar da captura o som desta página (voz e filme da outra pessoa)?
const noEcho = Boolean(navigator.mediaDevices?.getSupportedConstraints?.().restrictOwnAudio);

async function shareScreen(surface = "browser") {
  if (choosing) return;
  choosing = true;
  try { await chooseScreen(session, surface); } finally { choosing = false; }
}

async function chooseScreen(s, surface) {
  if (!canShare) return shareFailed(s, "Transmitir a tela só funciona no computador, pelo Chrome ou Edge.");
  s.problem = null;
  const q = QUALITY[$("quality").value];
  const asked = performance.now();
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: surface, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: q.fps } },
      // sem os filtros de chamada, que estragam música e trilha
      audio: skipSound ? false : {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: 2, restrictOwnAudio: true,
        suppressLocalAudioPlayback: isTv // na Transmissão, o som da guia sai só nos celulares
      },
      systemAudio: "include",
      windowAudio: "window", // só o som da janela escolhida
      monitorTypeSurfaces: "include",
      surfaceSwitching: "include",
      selfBrowserSurface: "exclude"
    });
  } catch (err) {
    const denied = err.name === "NotAllowedError";
    if (denied && /system/i.test(err.message)) {
      shareFailed(s, "O computador bloqueou a captura de tela. Libere nas configurações de privacidade do sistema.");
    } else if (denied && performance.now() - asked > 700) {
      shareFailed(s, "Nada foi compartilhado. Clique de novo, escolha uma guia ou janela e confirme.");
    } else if (denied || err.name === "NotSupportedError") {
      shareFailed(s, BLOCKED); // recusa instantânea: a janela de escolha nem abriu
    } else if (err.name === "NotReadableError" && !skipSound) {
      skipSound = true;
      shareFailed(s, "O computador não liberou o som dessa tela. Clique de novo: vai sem som, ou escolha uma guia do navegador.");
    } else {
      shareFailed(s, "Não deu pra transmitir (" + err.message + "). Tente de novo.");
    }
    return;
  }
  if (session !== s) return stopTracks(stream);
  skipSound = false;

  await beginShare(s, "screen", null, stream, () => {
    preview.muted = true;
    preview.srcObject = new MediaStream(stream.getVideoTracks());
    preview.play().catch(() => {});
  });
  if (s.share?.stream === stream) {
    s.share.mirror = s.share.video.getSettings().displaySurface === "monitor";
    screenEl.classList.toggle("mirror", s.share.mirror);
    render();
  }
  const got = stream.getVideoTracks()[0].getSettings().displaySurface;
  if (!s.share?.audio) {
    toast(got === "window"
      ? "Essa janela veio sem som. Para ter som, transmita a guia ou a tela inteira."
      : "Veio sem som. Pare, compartilhe de novo e marque a opção de compartilhar o áudio.", 10000);
  } else if (got === "monitor" && !noEcho && !isTv) {
    toast("Este navegador devolve o som da chamada na tela inteira. Atualize o Chrome, ou transmita a guia.", 12000);
  }
  watchForBlack(s, s.share);
}

/* Vídeo ou música do computador: toca aqui e transmite o que está tocando */
$("fileInput").addEventListener("change", async () => {
  const s = session;
  const file = $("fileInput").files[0];
  $("fileInput").value = "";
  if (!s || !file) return;
  s.problem = null;

  dropShare(s);
  const url = URL.createObjectURL(file);
  preview.src = url;
  preview.muted = isTv; // na Transmissão, o som sai só nos celulares
  preview.volume = Number($("filmVol").value);
  try {
    await preview.play();
  } catch {
    if (session !== s) return;
    stopShare();
    URL.revokeObjectURL(url);
    return shareFailed(s, "Esse arquivo não abre no navegador. Tente em MP4 (H.264) ou WebM.");
  }
  if (session !== s) return;
  await beginShare(s, "file", file.name.replace(/\.[^.]+$/, "").slice(0, 80), preview.captureStream());
  if (s.share) s.share.url = url;
});

async function beginShare(s, kind, name, stream, setup) {
  if (setup) {
    dropShare(s);
    setup();
  }
  const video = stream.getVideoTracks()[0] || null;
  const audio = stream.getAudioTracks()[0] || null;
  if (video) video.contentHint = "motion";
  if (audio) audio.contentHint = "music";
  s.share = { kind, name, stream, video, audio, at: serverNow() };
  if (kind === "screen") {
    video.addEventListener("ended", () => { if (s.share?.video === video) stopShare(); });
    // janela minimizada para de gerar imagem no Windows e no Mac
    video.addEventListener("mute", () => setTimeout(() => {
      if (s.share?.video === video && video.muted && video.getSettings().displaySurface === "window") {
        toast("A janela minimizada congela a imagem. Deixe ela aberta atrás das outras, ou transmita a guia.", 12000);
      }
    }, 1500));
  } else {
    // quando o vídeo acaba e recomeça, o navegador cria faixas novas
    stream.addEventListener("addtrack", () => {
      if (s.share?.stream !== stream) return;
      const live = (list) => list.findLast((t) => t.readyState === "live") || null;
      s.share.video = live(stream.getVideoTracks());
      s.share.audio = live(stream.getAudioTracks());
      loadShare(s);
    });
  }
  publish(s);
  render();
  await loadShare(s);
}

function dropShare(s) {
  const url = s.share?.url;
  stopTracks(s.share?.stream);
  s.share = null;
  preview.pause();
  preview.muted = true;
  preview.srcObject = null;
  if (preview.hasAttribute("src")) {
    preview.removeAttribute("src");
    preview.load();
  }
  if (url) URL.revokeObjectURL(url);
  screenEl.classList.remove("mirror");
}

function stopShare() {
  const s = session;
  if (!s) return;
  dropShare(s);
  loadShare(s);
  publish(s);
  render();
}

// coloca (ou tira) o filme das faixas já abertas
async function loadShare(s, peers = s.peers) {
  for (const peer of peers) if (peer.sends && peer.video) try {
    await peer.video.sender.replaceTrack(s.share?.video || null);
    await peer.sound.sender.replaceTrack(s.share?.audio || null);
  } catch (err) {
    // conexão caindo no meio da troca: ready() carrega tudo de novo quando voltar
    console.warn("faixa não trocada:", err.message);
  }
  await tune(s);
}

$("quality").addEventListener("change", async () => {
  const s = session;
  if (!s?.share?.video) return;
  if (s.share.kind === "screen") await s.share.video.applyConstraints({ frameRate: { ideal: QUALITY[$("quality").value].fps } }).catch(() => {});
  tune(s);
});

// streaming protegido entrega quadros pretos: avisa em vez de deixar a dúvida
function watchForBlack(s, share) {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let black = 0;
  const timer = setInterval(() => {
    if (session !== s || s.share !== share) return clearInterval(timer);
    if (!preview.videoWidth) return;
    ctx.drawImage(preview, 0, 0, 32, 18);
    const px = ctx.getImageData(0, 0, 32, 18).data;
    let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 40) lit++;
    black = lit < 12 ? black + 1 : 0;
    if (black === 5) {
      toast("Tela preta? Esse streaming bloqueia a captura. Abram cada um na própria conta e combinem o play pela voz.", 12000);
      clearInterval(timer);
    }
  }, 2000);
  s.timers.push(timer);
}

/* ═════════ Play e pausa do vídeo do computador ═════════
   Qualquer um dos dois aperta; quem está transmitindo obedece. */

const fmt = (t) => {
  const n = Math.floor(t || 0);
  const mmss = `${String(Math.floor(n / 60) % 60).padStart(n >= 3600 ? 2 : 1, "0")}:${String(n % 60).padStart(2, "0")}`;
  return n >= 3600 ? `${Math.floor(n / 3600)}:${mmss}` : mmss;
};

$("playBtn").addEventListener("click", () => {
  const s = session;
  if (s?.share?.kind === "file" && controlsMine()) return preview.paused ? preview.play().catch(() => {}) : preview.pause();
  const from = s && source(s);
  if (!from) return;
  set(ref(db, "cinema/cue"), {
    to: from.uid, kind: from.info.sharePaused ? "play" : "pause", at: serverNow(), id: crypto.randomUUID()
  }).catch(() => toast("Não deu pra avisar. Tenta de novo."));
});

function onCue(s, c) {
  if (session !== s || !c || c.id === s.cueId) return;
  s.cueId = c.id;
  if (c.to !== s.uid || s.share?.kind !== "file" || serverNow() - c.at > 5000) return; // pedido velho
  if (c.kind === "pause") preview.pause();
  else preview.play().catch(() => {});
}

for (const type of ["play", "pause"]) {
  preview.addEventListener(type, () => {
    if (session?.share?.kind !== "file") return;
    publish(session);
    render();
  });
}

// com os dois transmitindo, os controles são do vídeo que está em destaque
const bothOn = () => screenEl.dataset.mode === "both";
const controlsMine = () => session?.share?.kind === "file"
  && (screenEl.dataset.mode !== "both" || focus === "mine" || source(session)?.info.shareKind !== "file");

let focus = "theirs";        // "theirs", "mine" ou "split"
$("splitBtn").addEventListener("click", () => {
  focus = focus === "split" ? "theirs" : "split";
  render();
});
for (const v of [film, preview]) {
  v.addEventListener("click", () => {
    if (!bothOn() || !v.classList.contains("small")) return;
    focus = v === film ? "theirs" : "mine";
    render();
  });
}

const seek = $("seek");
let seeking = false;
preview.addEventListener("timeupdate", () => {
  if (session?.share?.kind !== "file") return;
  // gravações feitas no navegador não dizem a duração
  const total = Number.isFinite(preview.duration) ? preview.duration : 0;
  seek.max = total || 1;
  seek.disabled = !total;
  if (!seeking) seek.value = preview.currentTime;
  $("time").textContent = total ? `${fmt(preview.currentTime)} / ${fmt(total)}` : fmt(preview.currentTime);
});
seek.addEventListener("input", () => {
  seeking = true;
  $("time").textContent = `${fmt(Number(seek.value))} / ${fmt(preview.duration)}`;
});
seek.addEventListener("change", () => {
  seeking = false;
  preview.currentTime = Number(seek.value);
});

/* ═════════ Controles ═════════ */

function deviceError(err, what) {
  if (err.name === "NotFoundError" || err.name === "OverconstrainedError") return `Não achei nenhum aparelho de ${what}.`;
  if (err.name === "NotReadableError") return `Outro programa está usando o aparelho de ${what}.`;
  return `O navegador bloqueou o ${what === "câmera" ? "acesso à câmera" : what}: libere no cadeado ao lado do endereço, ou abra no Chrome ou Edge.`;
}
const saved = (key) => localStorage.getItem(key);
const pick = (key) => (saved(key) ? { deviceId: { ideal: saved(key) } } : {});

const openMic = () => navigator.mediaDevices.getUserMedia({
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...pick("audioinput") }
});
const micOn = (s) => Boolean(s.mic?.getAudioTracks()[0]?.enabled);

async function useMic(on) {
  const s = session;
  let mic;
  try {
    mic = await openMic();
  } catch (err) {
    return toast(deviceError(err, "microfone"), 9000);
  }
  if (session !== s) return stopTracks(mic);
  stopTracks(s.mic);
  s.mic = mic;
  mic.getAudioTracks()[0].enabled = on;
  audioMode("play-and-record");
  await s.peer?.voice?.sender.replaceTrack(mic.getAudioTracks()[0]);
  tune(s);
  publish(s);
  render();
}

$("micBtn").addEventListener("click", () => {
  const track = session?.mic?.getAudioTracks()[0];
  if (!track) return useMic(true); // liberou a permissão depois de entrar
  track.enabled = !track.enabled;
  publish(session);
  render();
});

// "fone": para de ouvir tudo, sem sair da sala
let deaf = false;
$("deafBtn").addEventListener("click", () => {
  deaf = !deaf;
  filmSound.muted = voice.muted = deaf;
  render();
});

async function toggleCam(reopen = false) {
  const s = session;
  if (s.cam) {
    stopTracks(s.cam);
    s.cam = null;
  }
  if (reopen || !$("camBtn").classList.contains("on")) {
    let cam;
    try {
      cam = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...pick("videoinput") }
      });
    } catch (err) {
      toast(deviceError(err, "câmera"), 9000);
    }
    if (session !== s) return stopTracks(cam);
    stopTracks(s.cam);
    s.cam = cam || null;
  }
  const track = s.cam?.getVideoTracks()[0] || null;
  track?.addEventListener("ended", () => { if (s.cam?.getVideoTracks()[0] === track) toggleCam(); });
  myCam.srcObject = s.cam;
  await s.peer?.cam?.sender.replaceTrack(track);
  tune(s);
  publish(s);
  render();
}

/* Menu único: no computador abre só a parte pedida, no celular abre inteiro */
const menu = $("menu");
const phone = matchMedia("(max-width: 640px), (max-height: 520px) and (orientation: landscape)");
const menuButtons = document.querySelectorAll("[data-menu]");

function closeMenu() {
  menu.hidden = true;
  for (const b of [...menuButtons, $("shareBtn")]) b.setAttribute("aria-expanded", "false");
}
function openMenu(btn, part) {
  const wasOpen = !menu.hidden && menu.dataset.part === part;
  closeMenu();
  if (wasOpen) return;
  btn.setAttribute("aria-expanded", "true");
  menu.dataset.part = part;
  menu.hidden = false;
  // centraliza no botão, sem sair da barra
  const dock = $("dock").getBoundingClientRect();
  const b = btn.getBoundingClientRect();
  const left = b.left + b.width / 2 - dock.left - menu.offsetWidth / 2;
  menu.style.left = `${Math.max(0, Math.min(left, dock.width - menu.offsetWidth))}px`;
  if (part !== "share") listDevices();
}
for (const btn of menuButtons) {
  btn.setAttribute("aria-expanded", "false");
  btn.addEventListener("click", () => openMenu(btn, phone.matches ? "all" : btn.dataset.menu));
}
document.addEventListener("pointerdown", (e) => { if (!e.target.closest('#menu, [data-menu], [data-do="screen"]')) closeMenu(); });
phone.addEventListener("change", closeMenu);

const DEVICE_NAMES = { audioinput: "Microfone", audiooutput: "Saída de som", videoinput: "Câmera" };
const canPickOutput = "setSinkId" in HTMLMediaElement.prototype;
$("outputs").hidden = !canPickOutput;

async function listDevices() {
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  for (const box of document.querySelectorAll(".devices")) {
    const { kind } = box.dataset;
    const list = all.filter((d) => d.kind === kind && d.deviceId);
    const chosen = list.some((d) => d.deviceId === saved(kind)) ? saved(kind) : list[0]?.deviceId;
    box.replaceChildren(...list.map((d, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = d.label || `${DEVICE_NAMES[kind]} ${i + 1}`;
      b.setAttribute("aria-pressed", String(d.deviceId === chosen));
      b.addEventListener("click", () => chooseDevice(kind, d.deviceId));
      return b;
    }));
    if (!list.length) {
      const p = document.createElement("p");
      p.textContent = "Nenhum aparelho liberado ainda.";
      box.append(p);
    }
  }
}
navigator.mediaDevices?.addEventListener?.("devicechange", () => session && listDevices());

async function chooseDevice(kind, id) {
  localStorage.setItem(kind, id);
  if (!session) return;
  if (kind === "audioinput") await useMic(session.mic ? micOn(session) : true);
  if (kind === "videoinput" && session.cam) await toggleCam(true);
  if (kind === "audiooutput") await setOutput();
  listDevices();
}

async function setOutput() {
  const id = saved("audiooutput");
  if (!canPickOutput || !id) return;
  const targets = [filmSound, voice, preview, session?.audio].filter((t) => t?.setSinkId);
  const results = await Promise.allSettled(targets.map((t) => t.setSinkId(id)));
  if (results.some((x) => x.status === "rejected")) toast("Não consegui usar essa saída de som. Confere se ela está conectada.");
}

/* Tela cheia: o layout é nosso (vale até no iPhone, que não deixa um site usar a
   tela cheia de verdade) e, onde dá, a do navegador entra junto. */
const lying = matchMedia("(max-height: 520px) and (orientation: landscape)");
let full = false;

function setFull(on) {
  full = on;
  layout();
  if (on) {
    const root = document.documentElement;
    const native = root.requestFullscreen ? root.requestFullscreen({ navigationUI: "hide" }) : null;
    // celular: já deita a tela junto
    native?.then(() => phone.matches && screen.orientation?.lock?.("landscape")).catch(() => {});
  } else if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}
function layout() {
  document.body.classList.toggle("immersive", Boolean(session) && (full || lying.matches));
  const label = full ? "Sair da tela cheia" : "Tela cheia";
  $("fullBtn").title = label;
  $("fullBtn").setAttribute("aria-label", label);
  wake();
}
$("fullBtn").addEventListener("click", () => setFull(!full));
screenEl.addEventListener("dblclick", (e) => { if (!e.target.closest("button, input")) setFull(!full); });
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && full) setFull(false); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!menu.hidden) closeMenu();
  else if (full) setFull(false);
});
lying.addEventListener("change", layout);

// os controles somem depois de um tempinho e voltam com um toque
let sleepTimer;
function wake() {
  document.body.classList.remove("ui-off");
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(sleep, 3500);
}
function sleep() {
  const { mode } = screenEl.dataset;
  const watching = mode === "watch" || mode === "both" || (mode === "play" && !preview.paused) || screenEl.classList.contains("has-cam");
  if (document.body.classList.contains("immersive") && menu.hidden && watching) document.body.classList.add("ui-off");
}
document.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") wake(); });
document.addEventListener("focusin", wake);
document.addEventListener("keydown", wake);
document.addEventListener("pointerdown", (e) => {
  const hidden = document.body.classList.contains("ui-off");
  if (e.pointerType !== "mouse" && !hidden && e.target.closest("#screen") && !e.target.closest("button, input, .small")) sleep();
  else wake();
});

for (const [id, el] of [["filmVol", filmSound], ["voiceVol", voice]]) {
  const input = $(id);
  const level = Number(localStorage.getItem(id) ?? 1);
  input.value = level;
  el.volume = level;
  input.addEventListener("input", () => {
    el.volume = Number(input.value);
    if (el === filmSound) preview.volume = el.volume; // arquivo tocando deste lado
    localStorage.setItem(id, input.value);
  });
}
// no iPhone o volume é só pelos botões do aparelho
filmSound.volume = 0.5;
if (filmSound.volume !== 0.5) $("volumes").hidden = true;
filmSound.volume = Number($("filmVol").value);

// alguns navegadores só soltam o som depois de um toque
function playAll() {
  $("unblockBtn").hidden = true;
  startKeepAlive();
  film.play().catch(() => {});
  otherCam.play().catch(() => {});
  for (const el of [filmSound, voice]) {
    el.play().catch((err) => {
      if (err.name === "NotAllowedError") $("unblockBtn").hidden = false;
    });
  }
}
$("unblockBtn").addEventListener("click", playAll);
// o sistema pausou por conta própria (outro áudio, fone desconectado): retoma
for (const el of [filmSound, voice, keepAlive]) {
  el.addEventListener("pause", () => setTimeout(() => {
    // com outro app aberto, insistir no som de fundo pausaria o vídeo de lá
    if (el === keepAlive && document.hidden) return;
    if (session && (el.srcObject || el === keepAlive) && el.paused) el.play().catch(() => {});
  }, 400));
}

/* ═════════ Tela ═════════ */

function person(name, on, mic, sharing) {
  const el = document.createElement("span");
  el.className = "person" + (on ? " on" : "");
  el.textContent = `${sharing ? "📡 " : ""}${name}${mic ? "" : " 🔇"}`;
  return el;
}

function render() {
  const s = session;
  if (!s) return;
  showFilm(s);
  const { other, tela } = s;
  const up = s.peer?.pc.connectionState === "connected";
  const from = source(s)?.info;         // quem está passando o filme
  const watching = Boolean(from);

  const { share } = s;
  const theirs = watching && !from.shareAudioOnly;
  const mine = Boolean(share?.video && !share.mirror);
  const both = theirs && mine;
  const music = watching && from.shareKind === "file" && from.shareAudioOnly;
  const file = share?.kind === "file";

  screenEl.dataset.mode = both ? "both" : theirs ? "watch" : file ? "play" : share ? "share" : music ? "share" : "idle";
  if (both) screenEl.dataset.focus = focus;
  else delete screenEl.dataset.focus;
  film.classList.toggle("small", both && focus === "mine");
  preview.classList.toggle("small", both && focus === "theirs");
  if (watching && film.paused) playAll();

  const otherCamOn = Boolean(up && other?.cam);
  $("otherCam").hidden = !otherCamOn;
  $("otherCam").querySelector("figcaption").textContent = other?.name || "";
  $("myCam").hidden = !s.cam;
  screenEl.classList.toggle("has-cam", otherCamOn || Boolean(s.cam));

  $("people").replaceChildren(
    person(myName, true, isTv || micOn(s), share),
    ...[...s.mates.values()].map(({ uid, info, peer }) => person(
      info.away ? `${info.name} (em outro app)` : info.name,
      peer?.pc.connectionState === "connected", uid === TV || info.mic, info.sharingAt
    ))
  );

  const [title, text] = isTv ? tvText(s) :
    share ? ["Você está transmitindo", !other ? "Quando a outra pessoa entrar, ela já vê." : up ? `${other.name} está vendo sua tela.` : "Conectando…"]
    : music ? [`🎵 ${from.shareName || "Música"}`, `${from.name} está tocando.`]
    : !other ? ["Esperando seu amor chegar 💕", "É só a outra pessoa entrar com a conta dela."]
    : !up ? [`Conectando com ${other.name}…`, ""]
    : ["Ninguém está transmitindo ainda", tela ? "Escolha no computador da Transmissão." : canShare ? "Escolha o que vocês vão ver." : "Quem estiver no computador transmite, e aparece aqui."];
  $("waitTitle").textContent = title;
  $("waitText").textContent = (!share && !music && s.problem) || text;
  $("waitText").classList.toggle("problem", Boolean(!share && !music && s.problem));
  $("start").hidden = Boolean(share || music);

  tool("micBtn", micOn(s) ? "" : "off", micOn(s) ? "Desligar microfone" : "Ligar microfone");
  tool("deafBtn", deaf ? "off" : "", deaf ? "Voltar a ouvir" : "Parar de ouvir");
  tool("shareBtn", share?.kind === "screen" ? "on" : "", share?.kind === "screen" ? "Parar de transmitir" : "Compartilhar tela");
  tool("camBtn", s.cam ? "on" : "", s.cam ? "Desligar câmera" : "Ligar câmera");
  tool("fileBtn", file ? "on" : "", file ? "Parar o vídeo" : "Vídeo do computador");
  const theirFile = watching && from.shareKind === "file";
  const ownControls = controlsMine();
  const paused = ownControls ? preview.paused : from?.sharePaused;
  $("playBtn").hidden = !file && !theirFile;
  $("playBtn").querySelector("use").setAttribute("href", paused ? "#i-play" : "#i-pause");
  $("playBtn").setAttribute("aria-label", paused ? "Continuar para os dois" : "Pausar para os dois");
  seek.hidden = $("time").hidden = !ownControls;
  $("splitBtn").hidden = !both;
  $("splitBtn").setAttribute("aria-label", focus === "split" ? "Destacar uma tela" : "Ver as duas lado a lado");
  $("pipBtn").hidden = !canPip || !theirs;
  mediaInfo(share ? share.name || "Transmitindo" : from ? from.shareName || (other ? `Filme com ${other.name}` : "Filme") : other ? `Com ${other.name}` : "Esperando na sala");
  if (!share && !from) $("stats").textContent = "";
}

function tvText(s) {
  const mates = [...s.mates.values()];
  const names = (list) => list.map((m) => m.info.name).join(" e ");
  const on = mates.filter((m) => m.peer?.pc.connectionState === "connected");
  if (s.share) return ["Transmitindo", on.length ? `Passando para ${names(on)}.` : "Quando vocês entrarem pelos celulares, já aparece lá."];
  if (!mates.length) return ["Tudo pronto 📺", "Entrem na sala pelos celulares. O que você passar aqui aparece lá."];
  return ["O que vamos ver?", on.length ? `${names(on)} já ${on.length > 1 ? "estão" : "está"} na sala.` : `Conectando com ${names(mates)}…`];
}

// aparelho que não transmite não mostra botão que não funciona
for (const [what, can] of [["screen", canShare], ["file", canFile]]) {
  for (const btn of document.querySelectorAll(`[data-do="${what}"]`)) btn.hidden = !can;
}
if (!canShare || !canFile) for (const btn of $("start").children) btn.classList.add("wide");
$("qualityBox").hidden = !canShare && !canFile;
document.querySelector(`[data-who="${TV}"]`).hidden = !canShare && !canFile;

function tool(id, state, label) {
  const el = $(id);
  el.classList.toggle("on", state === "on");
  el.classList.toggle("off", state === "off");
  el.title = label;
  el.setAttribute("aria-label", label);
}

const LIMITS = {
  bandwidth: "sua internet está limitando a qualidade",
  cpu: "seu computador está no limite: tente 720p"
};

async function updateStats(s) {
  if (session !== s) return;
  const from = source(s);
  const sending = Boolean(s.share?.video) && !(from && !from.info.shareAudioOnly);
  const peers = (sending ? s.peers.filter((p) => p.sends) : [from?.peer]).filter((p) => p?.pc.connectionState === "connected");
  const lines = await Promise.all(peers.map((p) => linkStats(p, sending)));
  if (session !== s) return;
  const text = lines.map((line, i) => line && (isTv ? `${peers[i].mate.info.name}: ${line}` : line)).filter(Boolean).join("\n");
  if (text) $("stats").textContent = text;
}
async function linkStats(peer, sending) {
  // só a faixa do filme: a câmera também é vídeo
  const stats = [...(await (sending ? peer.video.sender : peer.video.receiver).getStats()).values()];
  const v = stats.find((r) => r.kind === "video" && r.type === (sending ? "outbound-rtp" : "inbound-rtp"));
  if (!v?.frameHeight) return "";
  const bytes = sending ? v.bytesSent : v.bytesReceived;
  const last = peer.last;
  peer.last = { bytes, t: v.timestamp, sending };
  const pair = stats.find((r) => r.type === "candidate-pair" && r.nominated && r.state === "succeeded");
  const parts = [`${v.frameHeight}p`, `${Math.round(v.framesPerSecond || 0)} fps`];
  if (last?.sending === sending && v.timestamp > last.t) {
    const mbps = Math.max(0, (bytes - last.bytes) * 8 / (v.timestamp - last.t) / 1000);
    parts.push(`${mbps.toFixed(1).replace(".", ",")} Mb/s`);
  }
  if (pair?.currentRoundTripTime != null) parts.push(`${Math.round(pair.currentRoundTripTime * 1000)} ms`);
  // no comecinho a qualidade ainda está subindo: só avisa se continuar
  peer.limited = sending && LIMITS[v.qualityLimitationReason] ? (peer.limited || 0) + 1 : 0;
  if (peer.limited > 6) parts.push(LIMITS[v.qualityLimitationReason]);
  return parts.join(" · ");
}

// começa pela pessoa desta aba, ou pela última que usou o aparelho
const lastWho = sessionStorage.getItem("who") || localStorage.getItem("who");
if (PEOPLE[lastWho]) choose(lastWho);
else show("who");
