import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getDatabase, ref, onValue, onChildAdded, push, set, update, remove, get, onDisconnect
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";
import { playIntro, stopIntro } from "./cinema-intro.js?v=1";

/* O Firebase só apresenta um navegador ao outro (nó "cinema").
   Vídeo e voz vão direto entre os dois, criptografados, por WebRTC. */

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

const $ = (id) => document.getElementById(id);
const screenEl = $("screen");
const film = $("film");
const preview = $("preview");
const voice = $("voice");
const otherCam = $("otherCam").querySelector("video");
const myCam = $("myCam").querySelector("video");

const QUALITY = {
  max:   { height: 1080, fps: 60, bitrate: 14_000_000 },
  film:  { height: 1080, fps: 30, bitrate: 10_000_000 },
  light: { height: 720,  fps: 30, bitrate: 3_000_000 }
};
const STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
const GRACE = 12000;         // queda curta de internet não derruba a sala
const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia);
const canFile = Boolean(preview.captureStream);

/* As duas contas da sala. O e-mail é só um nome de usuário (não existe caixa
   postal). A senha fica no Firebase: nunca escreva ela aqui, o código é público. */
const PEOPLE = {
  nicoly: { name: "Nicoly", email: "nicoly@nicolometro.example.com" },
  caique: { name: "Caique", email: "caique@nicolometro.example.com" }
};

let me = null;               // usuário logado
let myName = "";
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

onAuthStateChanged(auth, (user) => {
  if (!user && session) leave();
  me = user;
  if (!user) return show("who");
  myName = Object.values(PEOPLE).find((p) => p.email === user.email)?.name || "Visita";
  openLobby();
});

function openLobby() {
  $("hello").textContent = `Oi, ${myName}! 💕`;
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

for (const btn of document.querySelectorAll("[data-who]")) {
  btn.addEventListener("click", () => {
    const person = PEOPLE[btn.dataset.who];
    $("account").value = person.email;
    $("loginTitle").textContent = `Oi, ${person.name}! 💕`;
    $("loginMsg").textContent = "";
    $("password").value = "";
    peek(false);
    show("login");
    $("password").focus();
  });
}
$("switchBtn").addEventListener("click", () => show("who"));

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

$("logoutBtn").addEventListener("click", () => signOut(auth));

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
    uid: me.uid,
    offs: [],                // listeners a desligar na saída
    timers: [],
    audio: new AudioContext(),
    mic: null,               // MediaStream do microfone
    cam: null,               // MediaStream da câmera
    share: null,             // { kind, name, stream, video, audio, at }
    other: null,             // presença da outra pessoa
    peer: null,
    early: []                // sinais que chegaram antes da presença
  };
  s.audio.resume();

  try {
    s.mic = await openMic();
  } catch (err) {
    toast(deviceError(err, "microfone") + " Você ouve, mas não é ouvido.", 12000);
  }
  if (session !== s) return stopTracks(s.mic);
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
  playIntro(s.audio);
  keepAwake();
  render();
  layout();
}

const myPresence = (s) => ref(db, `cinema/presence/${s.uid}`);

// o que a outra pessoa precisa saber sobre mim
const status = (s) => ({
  mic: micOn(s),
  cam: Boolean(s.cam),
  sharingAt: s.share?.at || null,
  shareKind: s.share?.kind || null,
  shareName: s.share?.name || null,
  shareAudioOnly: Boolean(s.share && !s.share.video),
  sharePaused: Boolean(s.share?.kind === "file" && preview.paused)
});
const publish = (s) => update(myPresence(s), status(s)).catch(() => {});

// refeito a cada reconexão: o Firebase apaga a presença quando a internet cai
async function announce(s) {
  if (session !== s) return;
  await onDisconnect(myPresence(s)).remove();
  if (session !== s) return;
  await set(myPresence(s), {
    sid: s.sid,
    name: myName,
    ...status(s)
  });
  s.announced = true;
}

function leave({ keepPresence = false } = {}) {
  const s = session;
  if (!s) return;
  session = null;
  s.offs.forEach((off) => off());
  s.timers.forEach(clearInterval);
  clearTimeout(s.goneTimer);
  if (s.peer && !keepPresence) send(s, s.peer, "bye"); // saída de propósito: avisa na hora
  closePeer(s);
  dropShare(s);
  stopTracks(s.mic);
  stopTracks(s.cam);
  closeMenu();
  stopIntro();
  s.audio.close().catch(() => {});
  $("people").replaceChildren();
  wakeLock?.release().catch(() => {});
  setFull(false);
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
  if (!document.hidden && session) keepAwake();
});

/* ═════════ Quem está na sala ═════════ */

function onPresence(s, all) {
  if (session !== s) return;
  const mine = all[s.uid];
  if (mine && mine.sid !== s.sid && s.announced) {
    leave({ keepPresence: true });
    $("lobbyMsg").textContent = "Sua conta entrou na sala em outro aparelho ou aba.";
    return;
  }

  // outro aparelho meu fechou e levou a presença junto: refaz
  if (!mine && s.announced) announce(s);

  const uid = Object.keys(all).find((id) => id !== s.uid);
  if (!uid) {
    // pode ser só uma oscilação: espera um pouco antes de encerrar
    if (s.other && !s.goneTimer) {
      s.goneTimer = setTimeout(() => otherLeft(s), GRACE);
    }
    return render();
  }

  clearTimeout(s.goneTimer);
  s.goneTimer = null;
  s.other = { uid, ...all[uid] };
  if (s.peer?.sid !== s.other.sid) openPeer(s);

  if (s.cam) tune(s);

  // a transmissão mais nova assume
  if (s.share && s.other.sharingAt > s.share.at) {
    stopShare();
    toast(`${s.other.name} assumiu a transmissão.`);
  }
  render();
}

function otherLeft(s) {
  if (session !== s || !s.other) return;
  clearTimeout(s.goneTimer);
  s.goneTimer = null;
  toast(`${s.other.name} saiu da sala.`);
  s.other = null;
  closePeer(s);
  // identidade nova: se a pessoa voltar, as duas pontas recomeçam do zero
  s.sid = crypto.randomUUID();
  s.announced = false;
  announce(s);
  render();
}

/* ═════════ Conexão direta ═════════
   Quatro faixas fixas (voz, vídeo e som do filme, câmera) criadas uma vez só.
   Começar ou parar de transmitir apenas troca o conteúdo da faixa, sem
   renegociar nada. Quem tem o uid menor faz sempre a oferta, então as
   duas pontas nunca se atropelam. */

function send(s, peer, kind, data = null) {
  push(ref(db, `cinema/signals/${peer.uid}`), {
    from: s.sid, to: peer.sid, kind, data: data && JSON.stringify(data)
  }).catch((err) => console.warn("sinal não enviado", err));
}

function openPeer(s) {
  closePeer(s);
  const pc = new RTCPeerConnection({ iceServers: s.iceServers, bundlePolicy: "max-bundle" });
  const peer = s.peer = {
    pc, sid: s.other.sid, uid: s.other.uid,
    offerer: s.uid < s.other.uid,
    candidates: [], queue: Promise.resolve(), tries: 0
  };

  pc.onicecandidate = (e) => e.candidate && send(s, peer, "ice", e.candidate.toJSON());
  pc.onconnectionstatechange = () => {
    clearTimeout(peer.timer);
    if (pc.connectionState === "connected") { peer.tries = 0; peer.wasUp = true; tune(s); }
    if (pc.connectionState === "failed") recover(s, peer);
    if (pc.connectionState === "disconnected") peer.timer = setTimeout(() => recover(s, peer), 4000);
    render();
  };

  if (peer.offerer) {
    const filmStream = new MediaStream();
    peer.voice = pc.addTransceiver("audio", { direction: "sendrecv" });
    peer.video = pc.addTransceiver("video", { direction: "sendrecv", streams: [filmStream] });
    peer.sound = pc.addTransceiver("audio", { direction: "sendrecv", streams: [filmStream] });
    peer.cam = pc.addTransceiver("video", { direction: "sendrecv" });
    preferCodecs(peer.video);
    preferCodecs(peer.cam);
    enqueue(peer, () => makeOffer(s, peer));
  }

  const early = s.early.filter((m) => m.from === peer.sid);
  s.early = [];
  early.forEach((m) => onSignal(s, m));
}

function closePeer(s) {
  if (!s.peer) return;
  clearTimeout(s.peer.timer);
  s.peer.pc.onconnectionstatechange = null;
  s.peer.pc.close();
  s.peer = null;
  film.srcObject = null;
  voice.srcObject = null;
  otherCam.srcObject = null;
  $("unblockBtn").hidden = true;
}

function enqueue(peer, job) {
  peer.queue = peer.queue.then(job).catch((err) => {
    if (peer.pc.signalingState !== "closed") console.error("conexão:", err);
  });
}

function onSignal(s, msg) {
  if (session !== s || !msg || msg.to !== s.sid) return;
  const peer = s.peer;
  if (!peer || peer.sid !== msg.from) return void s.early.push(msg);
  if (msg.kind === "bye") return otherLeft(s);
  const data = msg.data && JSON.parse(msg.data);

  enqueue(peer, async () => {
    const { pc } = peer;
    if (pc.signalingState === "closed") return;
    if (msg.kind === "offer") {
      await pc.setRemoteDescription(data);
      if (!peer.voice) {
        [peer.voice, peer.video, peer.sound, peer.cam] = pc.getTransceivers();
        for (const t of pc.getTransceivers()) t.direction = "sendrecv";
        const filmStream = new MediaStream();
        // mesmo stream = o navegador do outro lado mantém som e imagem casados
        peer.video.sender.setStreams?.(filmStream);
        peer.sound.sender.setStreams?.(filmStream);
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
  if (!film.srcObject) {
    film.srcObject = new MediaStream([peer.video.receiver.track, peer.sound.receiver.track]);
    voice.srcObject = new MediaStream([peer.voice.receiver.track]);
    if (peer.cam) otherCam.srcObject = new MediaStream([peer.cam.receiver.track]);
    // uma folguinha no filme evita engasgo; a voz fica sem folga nenhuma
    for (const t of [peer.video, peer.sound]) {
      if ("jitterBufferTarget" in t.receiver) t.receiver.jitterBufferTarget = 150;
    }
    playAll();
  }
  await peer.voice.sender.replaceTrack(s.mic?.getAudioTracks()[0] || null);
  await peer.cam?.sender.replaceTrack(s.cam?.getVideoTracks()[0] || null);
  await loadShare(s);
}

function recover(s, peer) {
  if (session !== s || s.peer !== peer) return;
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
      return `a=fmtp:${pt} ${params};stereo=1;sprop-stereo=1;maxaveragebitrate=256000${cr}`;
    }
    if (vids.includes(pt) && !/x-google-start/.test(params)) {
      return `a=fmtp:${pt} ${params};x-google-start-bitrate=4000${cr}`;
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

async function setEncoding(sender, values, extra = {}) {
  const p = sender.getParameters();
  if (!p.encodings?.length) return;
  Object.assign(p, extra);
  Object.assign(p.encodings[0], values);
  await sender.setParameters(p).catch((err) => console.warn("qualidade:", err.message));
}

// um ajuste por vez: dois ao mesmo tempo se anulam
function tune(s) {
  const peer = s.peer;
  if (!peer?.voice) return;
  return (peer.tuning = (peer.tuning || Promise.resolve()).then(() => applyQuality(s, peer)).catch(() => {}));
}
async function applyQuality(s, peer) {
  if (s.peer !== peer) return;
  await setEncoding(peer.voice.sender, { maxBitrate: 64_000, priority: "high" });
  // com filme na tela a câmera vira miniatura: a internet fica pro filme
  const film = s.share || s.other?.sharingAt;
  if (s.cam && peer.cam) await setEncoding(peer.cam.sender, { maxBitrate: film ? 500_000 : 2_500_000 });
  if (!s.share) return;
  if (s.share.video) {
    const q = QUALITY[$("quality").value];
    const height = s.share.video.getSettings().height || preview.videoHeight || q.height;
    await setEncoding(peer.video.sender, {
      maxBitrate: q.bitrate,
      maxFramerate: q.fps,
      scaleResolutionDownBy: Math.max(1, height / q.height)
    }, { degradationPreference: "maintain-framerate" });
  }
  if (s.share.audio) await setEncoding(peer.sound.sender, { maxBitrate: 256_000 });
}

/* ═════════ Transmitir ═════════ */

const ACTIONS = {
  screen: () => (session?.share?.kind === "screen" ? stopShare() : shareScreen()),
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
  if (s.share || s.other?.sharingAt || s.cam || s.other?.cam) toast(reason, 12000);
  render();
}

let choosing = false;        // a janela de escolha já está aberta
let skipSound = false;       // o som do computador falhou na última tentativa
async function shareScreen() {
  if (choosing) return;
  choosing = true;
  try { await chooseScreen(session); } finally { choosing = false; }
}

async function chooseScreen(s) {
  if (!canShare) return shareFailed(s, "Transmitir a tela só funciona no computador, pelo Chrome ou Edge.");
  s.problem = null;
  const q = QUALITY[$("quality").value];
  const asked = performance.now();
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: q.fps } },
      // sem os filtros de chamada, que estragam música e trilha
      audio: skipSound ? false : {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: 2, restrictOwnAudio: true
      },
      systemAudio: "include",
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
  screenEl.classList.toggle("mirror", s.share?.video.getSettings().displaySurface === "monitor");
  if (!s.share?.audio) toast("Veio sem som. Pare, compartilhe de novo e marque a opção de compartilhar o áudio.", 10000);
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
  preview.muted = false;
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
async function loadShare(s) {
  const peer = s.peer;
  if (!peer?.video) return;
  try {
    await peer.video.sender.replaceTrack(s.share?.video || null);
    await peer.sound.sender.replaceTrack(s.share?.audio || null);
    await tune(s);
  } catch (err) {
    // conexão caindo no meio da troca: ready() carrega tudo de novo quando voltar
    console.warn("faixa não trocada:", err.message);
  }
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
  if (s?.share?.kind === "file") return preview.paused ? preview.play().catch(() => {}) : preview.pause();
  set(ref(db, "cinema/cue"), {
    kind: s?.other?.sharePaused ? "play" : "pause", at: serverNow(), id: crypto.randomUUID()
  }).catch(() => toast("Não deu pra avisar. Tenta de novo."));
});

function onCue(s, c) {
  if (session !== s || !c || c.id === s.cueId) return;
  s.cueId = c.id;
  if (s.share?.kind !== "file" || serverNow() - c.at > 5000) return; // pedido velho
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
  film.muted = voice.muted = deaf;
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
  for (const b of menuButtons) b.setAttribute("aria-expanded", "false");
}
for (const btn of menuButtons) {
  btn.setAttribute("aria-expanded", "false");
  btn.addEventListener("click", () => {
    const wasOpen = btn.getAttribute("aria-expanded") === "true";
    closeMenu();
    if (wasOpen) return;
    btn.setAttribute("aria-expanded", "true");
    menu.dataset.part = phone.matches ? "all" : btn.dataset.menu;
    menu.hidden = false;
    // centraliza no botão, sem sair da barra
    const dock = $("dock").getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const left = b.left + b.width / 2 - dock.left - menu.offsetWidth / 2;
    menu.style.left = `${Math.max(0, Math.min(left, dock.width - menu.offsetWidth))}px`;
    listDevices();
  });
}
document.addEventListener("pointerdown", (e) => { if (!e.target.closest("#menu, [data-menu]")) closeMenu(); });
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
  const targets = [film, voice, preview, session?.audio].filter((t) => t?.setSinkId);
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
  const watching = mode === "watch" || (mode === "play" && !preview.paused) || screenEl.classList.contains("has-cam");
  if (document.body.classList.contains("immersive") && menu.hidden && watching) document.body.classList.add("ui-off");
}
document.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") wake(); });
document.addEventListener("focusin", wake);
document.addEventListener("keydown", wake);
document.addEventListener("pointerdown", (e) => {
  const hidden = document.body.classList.contains("ui-off");
  if (e.pointerType !== "mouse" && !hidden && e.target.closest("#screen") && !e.target.closest("button, input")) sleep();
  else wake();
});

for (const [id, el] of [["filmVol", film], ["voiceVol", voice]]) {
  const input = $(id);
  const level = Number(localStorage.getItem(id) ?? 1);
  input.value = level;
  el.volume = level;
  input.addEventListener("input", () => {
    el.volume = Number(input.value);
    if (el === film) preview.volume = el.volume; // arquivo tocando deste lado
    localStorage.setItem(id, input.value);
  });
}
// no iPhone o volume é só pelos botões do aparelho
film.volume = 0.5;
if (film.volume !== 0.5) $("volumes").hidden = true;
film.volume = Number($("filmVol").value);

// alguns navegadores só soltam o som depois de um toque
function playAll() {
  $("unblockBtn").hidden = true;
  otherCam.play().catch(() => {});
  for (const el of [film, voice]) {
    el.play().catch((err) => {
      if (err.name === "NotAllowedError") $("unblockBtn").hidden = false;
    });
  }
}
$("unblockBtn").addEventListener("click", playAll);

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
  const { other } = s;
  const up = s.peer?.pc.connectionState === "connected";
  const watching = Boolean(other?.sharingAt && up && !s.share);

  const { share } = s;
  const music = watching && other.shareKind === "file" && other.shareAudioOnly;
  const file = share?.kind === "file";

  screenEl.dataset.mode = watching && !music ? "watch" : file ? "play" : share ? "share" : music ? "share" : "idle";
  if (watching && film.paused) playAll();

  const otherCamOn = Boolean(up && other?.cam);
  $("otherCam").hidden = !otherCamOn;
  $("otherCam").querySelector("figcaption").textContent = other?.name || "";
  $("myCam").hidden = !s.cam;
  screenEl.classList.toggle("has-cam", otherCamOn || Boolean(s.cam));

  $("people").replaceChildren(
    person(myName, true, micOn(s), share),
    ...(other ? [person(other.name, up, other.mic, other.sharingAt)] : [])
  );

  const [title, text] =
    share ? ["Você está transmitindo", !other ? "Quando a outra pessoa entrar, ela já vê." : up ? `${other.name} está vendo sua tela.` : "Conectando…"]
    : music ? [`🎵 ${other.shareName || "Música"}`, `${other.name} está tocando.`]
    : !other ? ["Esperando seu amor chegar 💕", "É só a outra pessoa entrar com a conta dela."]
    : !up ? [`Conectando com ${other.name}…`, ""]
    : ["Ninguém está transmitindo ainda", canShare ? "Escolha o que vocês vão ver." : "Quem estiver no computador transmite, e aparece aqui."];
  $("waitTitle").textContent = title;
  $("waitText").textContent = (!share && !music && s.problem) || text;
  $("waitText").classList.toggle("problem", Boolean(!share && !music && s.problem));
  $("start").hidden = Boolean(share || music);

  tool("micBtn", micOn(s) ? "" : "off", micOn(s) ? "Desligar microfone" : "Ligar microfone");
  tool("deafBtn", deaf ? "off" : "", deaf ? "Voltar a ouvir" : "Parar de ouvir");
  tool("shareBtn", share?.kind === "screen" ? "on" : "", share?.kind === "screen" ? "Parar de transmitir" : "Compartilhar tela");
  tool("camBtn", s.cam ? "on" : "", s.cam ? "Desligar câmera" : "Ligar câmera");
  tool("fileBtn", file ? "on" : "", file ? "Parar o vídeo" : "Vídeo do computador");
  const theirFile = watching && other.shareKind === "file";
  const paused = file ? preview.paused : other?.sharePaused;
  $("playBtn").hidden = !file && !theirFile;
  $("playBtn").querySelector("use").setAttribute("href", paused ? "#i-play" : "#i-pause");
  $("playBtn").setAttribute("aria-label", paused ? "Continuar para os dois" : "Pausar para os dois");
  seek.hidden = $("time").hidden = !file;
  if (!share && !other?.sharingAt) $("stats").textContent = "";
}

// aparelho que não transmite não mostra botão que não funciona
for (const [what, can] of [["screen", canShare], ["file", canFile]]) {
  for (const btn of document.querySelectorAll(`[data-do="${what}"]`)) btn.hidden = !can;
}
if (!canShare || !canFile) for (const btn of $("start").children) btn.classList.add("wide");
$("qualityBox").hidden = !canShare && !canFile;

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
  const peer = s.peer;
  if (session !== s || peer?.pc.connectionState !== "connected") return;
  const sending = Boolean(s.share);
  if (!sending && !s.other?.sharingAt) return;
  // só a faixa do filme: a câmera também é vídeo
  const stats = [...(await (sending ? peer.video.sender : peer.video.receiver).getStats()).values()];
  const v = stats.find((r) => r.kind === "video" && r.type === (sending ? "outbound-rtp" : "inbound-rtp"));
  if (!v?.frameHeight) return;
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
  if (session === s) $("stats").textContent = parts.join(" · ");
}
