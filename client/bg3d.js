/**
 * Interactive 3D Connected Particles Network background for ToDozy.
 * Projects drifting 3D nodes with dynamic distance-based glowing connections,
 * cursor-node constellation links, and smooth cursor-driven 3D camera parallax.
 */
(() => {
  const canvas = document.getElementById("bg3d");
  if (!canvas) return;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const compactBackground = window.matchMedia("(max-width: 640px)");
  const pointer = { x: 0, y: 0, tx: 0, ty: 0, active: false, sx: -9999, sy: -9999 };

  function updatePointer(clientX, clientY) {
    pointer.tx = (clientX / window.innerWidth - 0.5) * 2;
    pointer.ty = (clientY / window.innerHeight - 0.5) * 2;
    pointer.sx = clientX;
    pointer.sy = clientY;
    pointer.active = true;
  }

  window.addEventListener("pointermove", (e) => updatePointer(e.clientX, e.clientY), { passive: true });
  window.addEventListener("touchmove", (e) => {
    if (e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  window.addEventListener("pointerleave", () => {
    pointer.active = false;
  }, { passive: true });

  function seededRandom(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  const rand = seededRandom(202607);
  const BOUNDS = { x: 11.5, y: 7.2, zMin: 4.5, zMax: 18.5 };
  const NODE_COLORS = [
    [46, 242, 184],  // bioluminescent jade
    [72, 210, 245],  // electric aqua
    [255, 164, 94],  // warm coral-amber
    [138, 170, 255], // soft periwinkle
  ];

  const COUNT = 115;
  const particles = Array.from({ length: COUNT }, (_, i) => {
    const col = NODE_COLORS[i % NODE_COLORS.length];
    return {
      x: (rand() - 0.5) * BOUNDS.x * 2,
      y: (rand() - 0.5) * BOUNDS.y * 2,
      z: BOUNDS.zMin + rand() * (BOUNDS.zMax - BOUNDS.zMin),
      vx: (rand() - 0.5) * 0.018,
      vy: (rand() - 0.5) * 0.016,
      vz: (rand() - 0.5) * 0.018,
      radius: 2.0 + rand() * 2.4,
      phase: rand() * Math.PI * 2,
      col,
    };
  });

  let w = 1, h = 1;
  let animationFrameId = 0;
  function resize() {
    const bounds = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, compactBackground.matches ? 1.5 : 2);
    w = Math.max(1, bounds.width || window.innerWidth);
    h = Math.max(1, bounds.height || window.innerHeight);
    const pixelWidth = Math.floor(w * dpr);
    const pixelHeight = Math.floor(h * dpr);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const LINK_DIST_3D = 4.35;
  const CURSOR_LINK_PX = 210;
  const start = performance.now();

  function frame(now) {
    animationFrameId = 0;
    const compact = compactBackground.matches;
    const t = reducedMotion ? 1.5 : (now - start) * 0.001;

    pointer.x += (pointer.tx - pointer.x) * 0.085;
    pointer.y += (pointer.ty - pointer.y) * 0.085;

    // Deep obsidian-teal background with subtle cursor-reactive glow
    const gx = w * (0.5 + pointer.x * 0.12);
    const gy = h * (0.45 + pointer.y * 0.12);
    const bg = ctx.createRadialGradient(gx, gy, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
    bg.addColorStop(0, "#0b242c");
    bg.addColorStop(0.5, "#06141b");
    bg.addColorStop(1, "#03090d");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 3D camera rotation angles from gentle ambient drift + cursor tilt
    const yaw = pointer.x * 0.32 + Math.sin(t * 0.14) * 0.08;
    const pitch = pointer.y * 0.22 + Math.cos(t * 0.11) * 0.06;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const pivotZ = 11.5;
    const focal = Math.min(w, h) * (compact ? 0.72 : 0.88);
    const particleCount = compact ? 88 : COUNT;
    const projectionScale = compact ? 0.68 : 1;
    const linkDistance = compact ? 4.1 : LINK_DIST_3D;

    // Advance & project 3D particles
    const projected = [];
    for (let i = 0; i < particleCount; i++) {
      const p = particles[i];
      if (!reducedMotion) {
        p.x += p.vx;
        p.y += p.vy;
        p.z += p.vz;

        if (p.x < -BOUNDS.x || p.x > BOUNDS.x) p.vx *= -1;
        if (p.y < -BOUNDS.y || p.y > BOUNDS.y) p.vy *= -1;
        if (p.z < BOUNDS.zMin || p.z > BOUNDS.zMax) p.vz *= -1;
      }

      // Rotate around scene center (0, 0, pivotZ)
      const rx0 = p.x * projectionScale;
      const ry0 = p.y * projectionScale;
      const rz0 = p.z - pivotZ;

      const x1 = rx0 * cy - rz0 * sy;
      const z1 = rx0 * sy + rz0 * cy;
      const y2 = ry0 * cp - z1 * sp;
      const z2 = ry0 * sp + z1 * cp + pivotZ;

      if (z2 <= 1.2) continue;
      const scale = focal / z2;
      const sx = w * 0.5 + (x1 - pointer.x * (compact ? 0.3 : 0.65)) * scale;
      const sy2 = h * 0.5 - (y2 + pointer.y * (compact ? 0.2 : 0.45)) * scale;

      projected.push({
        idx: i,
        wx: p.x,
        wy: p.y,
        wz: p.z,
        sx,
        sy: sy2,
        scale,
        z: z2,
        r: p.radius * (scale / 78),
        col: p.col,
        twinkle: 0.72 + 0.28 * Math.sin(t * 2.0 + p.phase),
      });
    }

    // 1. Draw 3D proximity connection lines
    ctx.lineWidth = compact ? 0.7 : 1.05;
    for (let i = 0; i < projected.length; i++) {
      const a = projected[i];
      for (let j = i + 1; j < projected.length; j++) {
        const b = projected[j];
        const dx = a.wx - b.wx;
        const dy = a.wy - b.wy;
        const dz = a.wz - b.wz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > linkDistance * linkDistance) continue;

        const dist = Math.sqrt(d2);
        const strength = 1 - dist / linkDistance;
        const depthFade = Math.min(1, 14 / ((a.z + b.z) * 0.5));
        const alpha = strength * strength * depthFade * (compact ? 0.42 : 0.55);
        if (alpha < 0.02) continue;

        const r = Math.round((a.col[0] + b.col[0]) * 0.5);
        const g = Math.round((a.col[1] + b.col[1]) * 0.5);
        const bl = Math.round((a.col[2] + b.col[2]) * 0.5);
        ctx.strokeStyle = `rgba(${r},${g},${bl},${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
    }

    // 2. Connect cursor to nearby particles for crisp interactive feedback
    if (pointer.active && !compact) {
      ctx.lineWidth = 1.25;
      for (const a of projected) {
        const dx = a.sx - pointer.sx;
        const dy = a.sy - pointer.sy;
        const d = Math.hypot(dx, dy);
        if (d > CURSOR_LINK_PX) continue;
        const alpha = (1 - d / CURSOR_LINK_PX) * 0.65;
        ctx.strokeStyle = `rgba(${a.col[0]},${a.col[1]},${a.col[2]},${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(pointer.sx, pointer.sy);
        ctx.lineTo(a.sx, a.sy);
        ctx.stroke();
      }
    }

    // 3. Draw glowing 3D particle nodes (back-to-front)
    projected.sort((a, b) => b.z - a.z);
    for (const p of projected) {
      const depthAlpha = Math.max(0.22, Math.min(0.95, (1 - (p.z - 4) / 17)))
        * p.twinkle * (compact ? 0.8 : 1);
      const glowR = Math.max(compact ? 3 : 3.5, p.r * (compact ? 3 : 3.4));

      const glow = ctx.createRadialGradient(p.sx, p.sy, 0, p.sx, p.sy, glowR);
      glow.addColorStop(0, `rgba(${p.col[0]},${p.col[1]},${p.col[2]},${(depthAlpha * 0.95).toFixed(3)})`);
      glow.addColorStop(0.4, `rgba(${p.col[0]},${p.col[1]},${p.col[2]},${(depthAlpha * 0.35).toFixed(3)})`);
      glow.addColorStop(1, `rgba(${p.col[0]},${p.col[1]},${p.col[2]},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, glowR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(235, 255, 250, ${(depthAlpha * 0.92).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, Math.max(1.1, p.r * 0.62), 0, Math.PI * 2);
      ctx.fill();
    }

    if (!reducedMotion) animationFrameId = requestAnimationFrame(frame);
  }

  function updateBackgroundMode() {
    canvas.style.display = "block";
    if (!animationFrameId) animationFrameId = requestAnimationFrame(frame);
  }

  window.addEventListener("resize", () => {
    resize();
    updateBackgroundMode();
  });
  window.visualViewport?.addEventListener("resize", resize, { passive: true });
  if (compactBackground.addEventListener) {
    compactBackground.addEventListener("change", updateBackgroundMode);
  } else {
    compactBackground.addListener(updateBackgroundMode);
  }
  resize();
  updateBackgroundMode();
})();
