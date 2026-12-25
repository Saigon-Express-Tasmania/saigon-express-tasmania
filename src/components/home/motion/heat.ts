/** Draws one frame. `dt` is the time since the last one, in seconds. */
type Painter = (dt: number) => void;

/** After a pause (another tab, a slow frame) continue instead of jumping. */
const MAX_STEP_S = 0.05;
const MAX_PIXEL_RATIO = 1.5;

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  phase: number;
};

const between = (from: number, to: number) => from + Math.random() * (to - from);

/** A 2D canvas as sharp as the screen, and its size in CSS pixels. */
function setUp2d(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
  const size = { w: 0, h: 0 };
  const begin = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w !== size.w || h !== size.h) {
      Object.assign(size, { w, h });
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      ctx.scale(ratio, ratio);
    }
    ctx.clearRect(0, 0, w, h);
  };
  return { ctx, size, begin };
}

/** Ages the particles, drops the old ones and draws the rest. */
function eachAlive(
  particles: Particle[],
  dt: number,
  draw: (particle: Particle, t: number) => void,
) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const particle = particles[i];
    particle.age += dt;
    if (particle.age >= particle.life) particles.splice(i, 1);
    else draw(particle, particle.age / particle.life);
  }
}

const EMBERS_PER_S = 46;

/** Sparks carried up by the flames of the wok photo. */
function paintEmbers(canvas: HTMLCanvasElement): Painter | null {
  const setup = setUp2d(canvas);
  if (!setup) return null;
  const { ctx, size, begin } = setup;
  const embers: Particle[] = [];
  let due = 0;

  return (dt) => {
    begin();
    const { w, h } = size;
    for (due += dt * EMBERS_PER_S; due >= 1; due--) {
      embers.push({
        x: w * between(0.35, 0.56),
        y: h * between(0.2, 0.68),
        vx: w * between(-0.03, 0.06),
        vy: -h * between(0.14, 0.44),
        age: 0,
        life: between(0.9, 3.1),
        size: between(0.8, 2.3),
        phase: between(0, 6.28),
      });
    }

    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    eachAlive(embers, dt, (ember, t) => {
      // Hot air swirls: the older the spark, the wider it wanders.
      ember.vx += Math.sin(ember.age * 4.5 + ember.phase) * w * 0.14 * dt;
      const dx = ember.vx * dt;
      const dy = ember.vy * (1 - t * 0.4) * dt;
      ember.x += dx;
      ember.y += dy;
      const flicker = 0.7 + 0.3 * Math.sin(ember.age * 23 + ember.phase);
      const alpha = Math.min(1, t * 10) * (1 - t * t) * flicker;
      const green = Math.round(235 - 130 * t);
      const blue = Math.round(150 - 130 * t);
      // A short streak along its path, in a soft glow
      for (const [width, strength] of [
        [ember.size * 5, 0.16],
        [ember.size * (1.6 - t * 0.7), 1],
      ]) {
        ctx.strokeStyle = `rgba(255, ${green}, ${blue}, ${(alpha * strength).toFixed(3)})`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(ember.x, ember.y);
        ctx.lineTo(ember.x - dx * 2.2, ember.y - dy * 2.2);
        ctx.stroke();
      }
    });
  };
}

/** Hot fat jumping off the iron plate, a few drops at a time. */
function paintSizzle(canvas: HTMLCanvasElement): Painter | null {
  const setup = setUp2d(canvas);
  if (!setup) return null;
  const { ctx, size, begin } = setup;
  const drops: Particle[] = [];
  let nextBurst = 0.2;

  return (dt) => {
    begin();
    const { w, h } = size;
    nextBurst -= dt;
    if (nextBurst <= 0) {
      nextBurst = between(0.04, 0.24);
      // Somewhere on the food, along the tilt of the plate
      const x = between(0.2, 0.72);
      const y = 0.46 + (x - 0.2) * 0.2 + between(0, 0.16);
      for (let i = Math.round(between(2, 6)); i > 0; i--) {
        drops.push({
          x: w * x,
          y: h * y,
          vx: w * between(-0.22, 0.22),
          vy: -h * between(0.35, 0.95),
          age: 0,
          life: between(0.35, 0.8),
          size: between(1.2, 3),
          phase: 0,
        });
      }
    }

    ctx.globalCompositeOperation = "source-over";
    ctx.lineCap = "round";
    eachAlive(drops, dt, (drop, t) => {
      drop.vy += h * 2.1 * dt;
      drop.x += drop.vx * dt;
      drop.y += drop.vy * dt;
      ctx.strokeStyle = `rgba(255, 244, 214, ${(0.95 * (1 - t * t)).toFixed(3)})`;
      ctx.lineWidth = drop.size;
      ctx.beginPath();
      ctx.moveTo(drop.x, drop.y);
      ctx.lineTo(drop.x - drop.vx * 0.018, drop.y - drop.vy * 0.018);
      ctx.stroke();
    });
  };
}

const STEAM_VERTEX = `
attribute vec2 corner;
varying vec2 uv;
void main() { uv = corner * .5 + .5; gl_Position = vec4(corner, 0., 1.); }`;

/** Layered noise that rises, curls and thins out; white, premultiplied. */
const STEAM_FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform float time;
uniform float strength;
varying vec2 uv;
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x),
             mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y);
}
float cloud(vec2 p) {
  float sum = 0., strength = .5;
  for (int i = 0; i < 4; i++) {
    sum += strength * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    strength *= .5;
  }
  return sum;
}
void main() {
  float height = clamp((uv.y - .34) / .66, 0., 1.);
  vec2 p = vec2(uv.x * 3.8, uv.y * 2.3 - time * .36);
  vec2 q = p * .75;
  vec2 curl = vec2(cloud(q + vec2(0., time * .1)), cloud(q + vec2(5.2, 1.3 - time * .08)));
  p += (curl - .47) * (1.5 + height * 1.9);
  float wisps = smoothstep(.36, .82, cloud(p));
  float spread = .27 + height * .15;
  float column = smoothstep(spread + .17, spread - .17, abs(uv.x - .47));
  float fade = smoothstep(.32, .56, uv.y) * smoothstep(1.06, .6, uv.y);
  // However hard it steams, the food stays visible through it.
  float alpha = .62 * (1. - exp(-1.7 * wisps * column * fade * strength));
  gl_FragColor = vec4(alpha);
}`;

/** Drawn small and stretched: steam has no sharp edges to lose. */
const STEAM_WIDTH = 176;
const STEAM_HEIGHT = 132;

function paintSteam(canvas: HTMLCanvasElement): Painter | null {
  const gl = canvas.getContext("webgl", { antialias: false, depth: false });
  if (!gl) return null;
  canvas.width = STEAM_WIDTH;
  canvas.height = STEAM_HEIGHT;

  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, STEAM_VERTEX],
    [gl.FRAGMENT_SHADER, STEAM_FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!program || !shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  // One triangle that covers the whole canvas
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "corner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.viewport(0, 0, STEAM_WIDTH, STEAM_HEIGHT);
  const timeUniform = gl.getUniformLocation(program, "time");
  // A hot plate steams harder and faster than a bowl of noodles.
  const strength = Number(canvas.dataset.strength) || 1;
  gl.uniform1f(gl.getUniformLocation(program, "strength"), strength);
  // Two pans side by side must not steam in step.
  let time = between(0, 40);

  return (dt) => {
    time += dt * Math.min(strength, 1.5);
    gl.uniform1f(timeUniform, time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

const PAINTERS: Record<string, (canvas: HTMLCanvasElement) => Painter | null> = {
  embers: paintEmbers,
  sizzle: paintSizzle,
  steam: paintSteam,
};

/** Paints the `[data-heat]` canvases, each only while it is on screen. */
export function startHeat(root: HTMLElement): () => void {
  const painters = new Map<Element, Painter | null>();
  const visible = new Set<Element>();
  let frame = 0;
  let lastTime = 0;

  const tick = (now: number) => {
    const dt = Math.min((now - lastTime) / 1000, MAX_STEP_S);
    lastTime = now;
    visible.forEach((canvas) => painters.get(canvas)?.(dt));
    frame = visible.size > 0 ? requestAnimationFrame(tick) : 0;
  };

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) {
        visible.delete(target);
        continue;
      }
      if (!painters.has(target)) {
        const canvas = target as HTMLCanvasElement;
        painters.set(target, PAINTERS[canvas.dataset.heat ?? ""]?.(canvas) ?? null);
      }
      if (painters.get(target)) visible.add(target);
    }
    if (visible.size > 0 && !frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
  });
  root.querySelectorAll("[data-heat]").forEach((canvas) => observer.observe(canvas));

  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
