import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getDatabase, ref, onValue, onChildAdded, push, set, update, remove, get, onDisconnect
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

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

const QUALITY = {
  max:   { height: 1080, fps: 60, bitrate: 14_000_000 },
  film:  { height: 1080, fps: 30, bitrate: 10_000_000 },
  light: { height: 720,  fps: 30, bitrate: 3_000_000 }
};
const STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
const CUE_LEAD = 6000;       // tempo pra contagem chegar nos dois
const GRACE = 12000;         // queda curta de internet não derruba a sala
const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia);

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

for (const btn of document.querySelectorAll("[data-who]")) {
  btn.addEventListener("click", () => {
    const person = PEOPLE[btn.dataset.who];
    $("account").value = person.email;
    $("loginTitle").textContent = `Oi, ${person.name}! 💕`;
    $("loginMsg").textContent = "";
    $("password").value = "";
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
    share: null,             // { stream, video, audio, at }
    other: null,             // presença da outra pessoa
    peer: null,
    early: []                // sinais que chegaram antes da presença
  };
  s.audio.resume();

  try {
    s.mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
  } catch {
    toast("Sem microfone: você ouve, mas não é ouvido. Libere no cadeado do navegador.", 9000);
  }
  if (session !== s) return stopTracks(s.mic);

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
  keepAwake();
  render();
}

const myPresence = (s) => ref(db, `cinema/presence/${s.uid}`);

// refeito a cada reconexão: o Firebase apaga a presença quando a internet cai
async function announce(s) {
  if (session !== s) return;
  await onDisconnect(myPresence(s)).remove();
  if (session !== s) return;
  await set(myPresence(s), {
    sid: s.sid,
    name: myName,
    mic: micOn(s),
    sharingAt: s.share?.at || null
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
  clearInterval(s.cueTimer);
  if (s.peer && !keepPresence) send(s, s.peer, "bye"); // saída de propósito: avisa na hora
  closePeer(s);
  stopTracks(s.share?.stream);
  stopTracks(s.mic);
  s.audio.close().catch(() => {});
  preview.srcObject = null;
  $("countdown").hidden = true;
  $("people").replaceChildren();
  wakeLock?.release().catch(() => {});
  if (document.fullscreenElement) document.exitFullscreen();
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
   Três faixas fixas (voz, vídeo e som do filme) criadas uma vez só.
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
    preferCodecs(peer.video);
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
        [peer.voice, peer.video, peer.sound] = pc.getTransceivers();
        for (const t of [peer.voice, peer.video, peer.sound]) t.direction = "sendrecv";
        const filmStream = new MediaStream();
        // mesmo stream = o navegador do outro lado mantém som e imagem casados
        peer.video.sender.setStreams?.(filmStream);
        peer.sound.sender.setStreams?.(filmStream);
        preferCodecs(peer.video);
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
    // uma folguinha no filme evita engasgo; a voz fica sem folga nenhuma
    for (const t of [peer.video, peer.sound]) {
      if ("jitterBufferTarget" in t.receiver) t.receiver.jitterBufferTarget = 150;
    }
    playAll();
  }
  await peer.voice.sender.replaceTrack(s.mic?.getAudioTracks()[0] || null);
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

async function tune(s) {
  const peer = s.peer;
  if (!peer?.voice) return;
  await setEncoding(peer.voice.sender, { maxBitrate: 64_000, priority: "high" });
  if (!s.share) return;
  const q = QUALITY[$("quality").value];
  const height = s.share.video.getSettings().height || q.height;
  await setEncoding(peer.video.sender, {
    maxBitrate: q.bitrate,
    maxFramerate: q.fps,
    scaleResolutionDownBy: Math.max(1, height / q.height)
  }, { degradationPreference: "maintain-framerate" });
  if (s.share.audio) await setEncoding(peer.sound.sender, { maxBitrate: 256_000 });
}

/* ═════════ Transmitir ═════════ */

$("shareBtn").addEventListener("click", () => (session?.share ? stopShare() : startShare()));

async function startShare() {
  const s = session;
  if (!s) return;
  const q = QUALITY[$("quality").value];
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: q.fps } },
      // sem os filtros de chamada, que estragam música e trilha
      audio: {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: 2, restrictOwnAudio: true
      },
      systemAudio: "include",
      surfaceSwitching: "include",
      selfBrowserSurface: "exclude"
    });
  } catch (err) {
    if (err.name !== "NotAllowedError") toast("Não deu pra transmitir: " + err.message);
    return;
  }
  if (session !== s) return stopTracks(stream);

  const video = stream.getVideoTracks()[0];
  const audio = stream.getAudioTracks()[0] || null;
  video.contentHint = "motion";
  if (audio) audio.contentHint = "music";
  video.addEventListener("ended", () => { if (s.share?.video === video) stopShare(); });

  s.share = { stream, video, audio, at: serverNow() };
  preview.srcObject = new MediaStream([video]);
  preview.play().catch(() => {});
  screenEl.classList.toggle("mirror", video.getSettings().displaySurface === "monitor");
  await loadShare(s);
  update(myPresence(s), { sharingAt: s.share?.at || null });
  if (!audio) toast("Veio sem som. Pare, transmita de novo e marque a opção de compartilhar o áudio.", 10000);
  watchForBlack(s, s.share);
  render();
}

function stopShare() {
  const s = session;
  if (!s?.share) return;
  stopTracks(s.share.stream);
  s.share = null;
  preview.srcObject = null;
  loadShare(s);
  update(myPresence(s), { sharingAt: null });
  render();
}

// coloca (ou tira) o filme das faixas já abertas
async function loadShare(s) {
  const peer = s.peer;
  if (!peer?.video) return;
  await peer.video.sender.replaceTrack(s.share?.video || null);
  await peer.sound.sender.replaceTrack(s.share?.audio || null);
  await tune(s);
}

$("quality").addEventListener("change", async () => {
  const s = session;
  if (!s?.share) return;
  await s.share.video.applyConstraints({ frameRate: { ideal: QUALITY[$("quality").value].fps } }).catch(() => {});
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
      toast("Tela preta? Esse streaming bloqueia a captura. Abram cada um na própria conta e usem o Play juntos.", 12000);
      clearInterval(timer);
    }
  }, 2000);
  s.timers.push(timer);
}

/* ═════════ Play juntos ═════════
   Os dois recebem a mesma hora marcada, no relógio do servidor. Os bipes
   são agendados no áudio, então tocam certos com a aba em segundo plano. */

const cue = (kind) => session && set(ref(db, "cinema/cue"), {
  kind, by: myName, at: serverNow() + (kind === "play" ? CUE_LEAD : 0), id: crypto.randomUUID()
}).catch(() => toast("Não deu pra avisar. Tenta de novo."));
$("playBtn").addEventListener("click", () => cue("play"));
$("pauseBtn").addEventListener("click", () => cue("pause"));

function beep(s, delay, freq, length) {
  const { audio } = s;
  const t = audio.currentTime + Math.max(0, delay);
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.35, t + 0.01);
  gain.gain.setValueAtTime(0.35, t + length - 0.03);
  gain.gain.linearRampToValueAtTime(0, t + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + length);
  (s.beeps ||= []).push(osc);
}

function onCue(s, c) {
  if (session !== s || !c || c.id === s.cueId) return;
  s.cueId = c.id;
  const left = c.at - serverNow();
  if (left < -4000) return; // contagem velha, de antes de entrar
  clearInterval(s.cueTimer);
  s.beeps?.splice(0).forEach((o) => { try { o.stop(); } catch { /* já parou */ } });
  const box = $("countdown");

  if (c.kind === "pause") {
    beep(s, 0, 440, 0.18);
    beep(s, 0.26, 330, 0.3);
    box.hidden = true;
    toast(`⏸ ${c.by} pediu pausa`, 6000);
    return;
  }

  for (const n of [3, 2, 1]) if (left > n * 1000) beep(s, (left - n * 1000) / 1000, 660, 0.12);
  beep(s, left / 1000, 990, 0.6);
  const tick = () => {
    const ms = c.at - serverNow();
    box.hidden = ms < -1200;
    box.textContent = ms > 0 ? Math.ceil(ms / 1000) : "PLAY!";
    if (box.hidden) clearInterval(s.cueTimer);
  };
  tick();
  s.cueTimer = setInterval(tick, 100);
}

/* ═════════ Controles ═════════ */

const micOn = (s) => Boolean(s.mic?.getAudioTracks()[0]?.enabled);
$("micBtn").addEventListener("click", () => {
  const track = session?.mic?.getAudioTracks()[0];
  if (!track) return toast("O microfone não foi liberado. Libere no cadeado do navegador e entre de novo.");
  track.enabled = !track.enabled;
  update(myPresence(session), { mic: track.enabled });
  render();
});

$("fullBtn").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (screenEl.requestFullscreen) screenEl.requestFullscreen().catch(() => {});
  else film.webkitEnterFullscreen?.(); // iPhone
});

for (const [id, el] of [["filmVol", film], ["voiceVol", voice]]) {
  const input = $(id);
  const saved = Number(localStorage.getItem(id) ?? 1);
  input.value = saved;
  el.volume = saved;
  input.addEventListener("input", () => {
    el.volume = Number(input.value);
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

  screenEl.dataset.mode = watching ? "watch" : s.share ? "share" : "idle";
  if (watching && film.paused) playAll();

  $("people").replaceChildren(
    person(myName, true, micOn(s), s.share),
    ...(other ? [person(other.name, up, other.mic, other.sharingAt)] : [])
  );

  const [title, text] =
    !other ? ["Esperando seu amor chegar 💕", "É só a outra pessoa entrar com a conta dela."]
    : s.share ? ["Você está transmitindo", `${up ? `${other.name} está vendo sua tela.` : "Conectando…"} O filme continua na outra aba.`]
    : !up ? [`Conectando com ${other.name}…`, ""]
    : ["Tudo pronto 🍿", canShare
      ? "Transmita sua tela, ou abram o streaming cada um na sua conta e usem o Play juntos."
      : "Você assiste por aqui. Pra transmitir, entre pelo computador."];
  $("waitTitle").textContent = title;
  $("waitText").textContent = text;

  $("shareBtn").textContent = s.share ? "Parar de transmitir" : other?.sharingAt ? "Assumir a transmissão" : "Transmitir minha tela";
  $("shareBtn").disabled = !canShare;
  $("shareBtn").title = canShare ? "" : "Só funciona no computador";
  $("quality").hidden = !canShare;
  $("micBtn").setAttribute("aria-pressed", String(micOn(s)));
  $("micBtn").textContent = micOn(s) ? "🎙 Microfone" : "🔇 Sem som";
  if (!s.share && !other?.sharingAt) $("stats").textContent = "";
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
  const stats = [...(await peer.pc.getStats()).values()];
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
  if (pair?.currentRoundTripTime != null) parts.push(`${Math.round(pair.currentRoundTripTime * 1000)} ms de ida e volta`);
  if (sending && LIMITS[v.qualityLimitationReason]) parts.push(LIMITS[v.qualityLimitationReason]);
  if (session === s) $("stats").textContent = parts.join(" · ");
}
