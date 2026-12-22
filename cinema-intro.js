/* Abertura da sala: o coração bate duas vezes, a câmera atravessa ele, a luz se
   abre em feixes e o título aparece. Imagem e som são gerados aqui, sem arquivos. */

const LENGTH = 4600;
const ZOOM_AT = 900;
const COLORS = ["#ff2f86", "#ff7eb3", "#ffd0e2", "#c41c66", "#ffb35c", "#8e2bd1"];
const calm = matchMedia("(prefers-reduced-motion: reduce)");

let finish = null;

export function stopIntro() { finish?.(); }

export function playIntro(audio) {
  stopIntro();
  const box = document.getElementById("intro");
  const canvas = box.querySelector("canvas");
  const length = calm.matches ? 2200 : LENGTH;
  const out = sound(audio, calm.matches);
  let frame;

  box.hidden = false;
  box.classList.remove("bye");
  box.style.setProperty("--title-at", calm.matches ? "0s" : "1.7s");
  const timer = setTimeout(() => finish?.(), length); // vale mesmo com a aba escondida

  finish = () => {
    finish = null;
    clearTimeout(timer);
    box.removeEventListener("click", skip);
    removeEventListener("keydown", skip);
    box.classList.add("bye");
    if (audio.state !== "closed") out.gain.setTargetAtTime(0, audio.currentTime, 0.25);
    setTimeout(() => {
      if (finish) return; // já começou outra
      cancelAnimationFrame(frame);
      box.hidden = true;
    }, 700);
  };
  const skip = () => finish?.();
  box.addEventListener("click", skip);
  addEventListener("keydown", skip);

  canvas.hidden = calm.matches;
  if (calm.matches) return;

  const draw = scene(canvas);
  const start = performance.now();
  const loop = (now) => {
    draw(now - start);
    frame = requestAnimationFrame(loop);
  };
  frame = requestAnimationFrame(loop);
}

/* ── Imagem ── */

function heart(ctx, size) {
  ctx.beginPath();
  ctx.moveTo(0, 0.75 * size);
  ctx.bezierCurveTo(-1.65 * size, -0.25 * size, -0.85 * size, -1.3 * size, 0, -0.5 * size);
  ctx.bezierCurveTo(0.85 * size, -1.3 * size, 1.65 * size, -0.25 * size, 0, 0.75 * size);
}

// um feixe de luz pronto por cor: desenhar imagem é bem mais leve que degradê a cada quadro
function beam(color) {
  const c = document.createElement("canvas");
  c.width = 16;
  c.height = 128;
  const x = c.getContext("2d");
  const across = x.createLinearGradient(0, 0, 16, 0);
  across.addColorStop(0, "transparent");
  across.addColorStop(0.5, color);
  across.addColorStop(1, "transparent");
  x.fillStyle = across;
  x.fillRect(0, 0, 16, 128);
  x.globalCompositeOperation = "destination-in";
  const along = x.createLinearGradient(0, 0, 0, 128);
  along.addColorStop(0, "transparent");
  along.addColorStop(0.3, "#000");
  along.addColorStop(0.7, "#000");
  along.addColorStop(1, "transparent");
  x.fillStyle = along;
  x.fillRect(0, 0, 16, 128);
  return c;
}

function scene(canvas) {
  const dpr = Math.min(devicePixelRatio || 1, 1.5);
  const w = canvas.width = Math.round(innerWidth * dpr);
  const h = canvas.height = Math.round(innerHeight * dpr);
  const ctx = canvas.getContext("2d");
  const unit = Math.min(w, h) * 0.13;
  const sprites = COLORS.map(beam);
  const beams = Array.from({ length: 84 }, (_, i) => ({
    x: (Math.random() * 2 - 1) * 1.2,
    wide: 0.03 + Math.random() ** 3 * 0.22,
    speed: 0.5 + Math.random() * 1.6,
    tall: 0.7 + Math.random() * 0.9,
    glow: 0.35 + Math.random() * 0.65,
    sprite: sprites[i % sprites.length]
  }));
  const thump = (t, at) => (t < at ? 0 : Math.exp(-(t - at) / 130) * Math.min(1, (t - at) / 40));

  return (t) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);

    const p = Math.max(0, (t - ZOOM_AT) / (LENGTH - ZOOM_AT)); // 0 a 1 depois das batidas
    const born = Math.min(1, t / 260);
    const beat = 1 + 0.16 * thump(t, 180) + 0.24 * thump(t, 470);
    const zoom = 1 + 90 * Math.min(1, p * 2.6) ** 3;

    ctx.translate(w / 2, h / 2);
    ctx.save();
    heart(ctx, unit * beat * zoom);
    if (zoom < 6) {
      ctx.shadowColor = "#ff2f86";
      ctx.shadowBlur = unit * (0.5 + 2.4 * (beat - 1));
    }
    // o corpo do coração escurece conforme a gente entra nele
    ctx.globalAlpha = born * Math.max(0, 1 - p * 5);
    ctx.fillStyle = "#c41c66";
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.clip();

    ctx.globalCompositeOperation = "lighter";
    const fade = p < 0.35 ? 1 : Math.max(0, 1 - (p - 0.35) / 0.5);
    for (const b of beams) {
      const spread = 1 + 26 * b.speed * p ** 1.6;
      const x = b.x * unit * spread;
      const wide = b.wide * unit * (1 + 9 * b.speed * p);
      if (Math.abs(x) - wide > w / 2) continue;
      const tall = Math.max(unit * 3, h * 1.5 * b.tall * Math.min(1, 0.25 + p * 3));
      ctx.globalAlpha = born * b.glow * fade;
      ctx.drawImage(b.sprite, x - wide / 2, -tall / 2, wide, tall);
    }
    ctx.restore();
  };
}

/* ── Som ── */

function sound(audio, short) {
  const t = audio.currentTime + 0.05;
  const out = audio.createGain();
  out.gain.value = 0.5;
  out.connect(audio.destination);

  const note = (type, freq, at, attack, length, level) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t + at);
    gain.gain.linearRampToValueAtTime(level, t + at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + at + length);
    osc.connect(gain).connect(out);
    osc.start(t + at);
    osc.stop(t + at + length);
    return osc;
  };

  if (!short) {
    // tum-tum
    for (const [at, level] of [[0.13, 0.7], [0.42, 1]]) {
      const osc = note("sine", 110, at, 0.01, 0.38, level);
      osc.frequency.setValueAtTime(110, t + at);
      osc.frequency.exponentialRampToValueAtTime(38, t + at + 0.2);
    }
    // o ar passando na hora de atravessar o coração
    const noise = audio.createBufferSource();
    const buffer = audio.createBuffer(1, audio.sampleRate * 1.6, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noise.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(180, t + 0.8);
    filter.frequency.exponentialRampToValueAtTime(3200, t + 1.75);
    const air = audio.createGain();
    air.gain.setValueAtTime(0, t + 0.8);
    air.gain.linearRampToValueAtTime(0.22, t + 1.65);
    air.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
    noise.connect(filter).connect(air).connect(out);
    noise.start(t + 0.8);
  }

  // o acorde abre junto com o título
  const at = short ? 0 : 1.6;
  const tail = short ? 2 : 3.2;
  note("sine", 73.42, at, 0.05, tail, 0.5);
  for (const f of [146.83, 220, 293.66, 369.99, 440]) {
    note("triangle", f * 0.998, at, 0.12, tail, 0.1);
    note("triangle", f * 1.002, at, 0.12, tail, 0.1);
  }
  for (const [i, f] of [587.33, 739.99, 880, 1174.66].entries()) note("sine", f, at + 0.25 + i * 0.13, 0.01, 1.5, 0.08);
  return out;
}
