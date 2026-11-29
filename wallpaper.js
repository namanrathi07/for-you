/**
 * Living ASCII Portrait Engine
 * Renders window.PORTRAIT_DATA as a responsive, interactive, animated ASCII canvas.
 */
(function () {
  const canvas = document.getElementById('wallpaper');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: false });

  // Calibrated light-on-dark ASCII ramp (darkest -> brightest)
  const RAMP = " .,:;-=+*#%B@MW";
  const SCRAMBLE_CHARS = "@MW#%B*+=~:;.";

  // Precomputed grayscale and ripple palettes (avoids per-frame string allocation)
  const SHADE_STEPS = 48;
  const GRAY_PALETTE = Array.from({ length: SHADE_STEPS }, (_, i) => {
    const t = i / (SHADE_STEPS - 1);
    const v = Math.round(32 + Math.pow(t, 0.82) * 223);
    return `rgb(${v},${v},${v})`;
  });
  const GLOW_PALETTE = Array.from({ length: SHADE_STEPS }, (_, i) => {
    const r = Math.round(180 + (i / (SHADE_STEPS - 1)) * 75);
    const gb = Math.round(135 + (i / (SHADE_STEPS - 1)) * 120);
    return `rgb(${r},${gb},${gb})`;
  });

  let width = 0;
  let height = 0;
  let dpr = 1;
  let fontSize = 8;
  let fontDecl = '600 8px "JetBrains Mono", monospace';
  let cells = [];
  let gridCols = 0;
  let gridRows = 0;
  let imgReady = false;
  let isActive = false;
  let animId = null;
  let revealStart = 0;

  // Ambient dust specks floating in the dark void
  const dust = Array.from({ length: 36 }, () => ({
    x: Math.random(),
    y: Math.random(),
    speed: 0.008 + Math.random() * 0.018,
    drift: (Math.random() - 0.5) * 0.006,
    size: 0.8 + Math.random() * 1.4,
    phase: Math.random() * Math.PI * 2,
  }));

  // Pointer & click shockwaves
  const pointer = { x: -9999, y: -9999, active: false, lastMove: 0 };
  const waves = [];

  const sourceCanvas = document.createElement('canvas');
  const sourceCtx = sourceCanvas.getContext('2d');
  const sampleCanvas = document.createElement('canvas');
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  function hash2D(x, y) {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  /**
   * Computes a separable box blur ignoring pure-black background cells (< 14)
   * so outer dark hair never picks up bright halo artifacts.
   */
  function computeMaskedBlur(src, cols, rows, radius) {
    const total = cols * rows;
    const horiz = new Float32Array(total);
    const out = new Float32Array(total);

    for (let r = 0; r < rows; r++) {
      const rowOffset = r * cols;
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        let count = 0;
        const cStart = Math.max(0, c - radius);
        const cEnd = Math.min(cols - 1, c + radius);
        for (let k = cStart; k <= cEnd; k++) {
          const v = src[rowOffset + k];
          if (v >= 14) {
            sum += v;
            count++;
          }
        }
        horiz[rowOffset + c] = count > 0 ? sum / count : src[rowOffset + c];
      }
    }

    for (let r = 0; r < rows; r++) {
      const rStart = Math.max(0, r - radius);
      const rEnd = Math.min(rows - 1, r + radius);
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        let count = 0;
        for (let k = rStart; k <= rEnd; k++) {
          const idx = k * cols + c;
          if (src[idx] >= 14) {
            sum += horiz[idx];
            count++;
          }
        }
        const pos = r * cols + c;
        out[pos] = count > 0 ? sum / count : src[pos];
      }
    }

    return out;
  }

  /**
   * Samples window.PORTRAIT_DATA onto an aspect-correct monospace grid
   * sized dynamically to fill the viewport cleanly.
   */
  function buildGrid() {
    if (!imgReady) return;

    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    width = window.innerWidth;
    height = window.innerHeight;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';

    // Reserve clean breathing room at bottom for caption & replay controls
    const isMobile = width < 640;
    const padX = isMobile ? width * 0.02 : width * 0.04;
    const padTop = isMobile ? 22 : 24;
    const padBottom = isMobile ? 105 : 112;

    const availW = Math.max(200, width - padX * 2);
    const availH = Math.max(200, height - padTop - padBottom);
    const imgAspect = sourceCanvas.width / sourceCanvas.height;

    let drawW = availW;
    let drawH = drawW / imgAspect;
    if (drawH > availH) {
      drawH = availH;
      drawW = drawH * imgAspect;
    }

    const offsetX = (width - drawW) * 0.5;
    const offsetY = padTop + (availH - drawH) * 0.48;

    // Target enough columns so eyes, brows, nose, and smile are ultra-crisp on any screen
    const targetCols = width < 440 ? 114 : width < 768 ? 132 : 164;
    const cellW = Math.max(2.9, Math.min(7.2, drawW / targetCols));
    // Monospace characters have ~0.6 width/height ratio; keep true visual aspect ratio
    const cellH = cellW * 1.62;

    gridCols = Math.max(40, Math.floor(drawW / cellW));
    gridRows = Math.max(30, Math.floor(drawH / cellH));

    // Slight overlap fills vertical gaps cleanly just like a living halftone matrix
    fontSize = +(cellH * 1.08).toFixed(2);
    fontDecl = `600 ${fontSize}px "JetBrains Mono", "SF Mono", "Fira Code", Menlo, Consolas, monospace`;

    sampleCanvas.width = gridCols;
    sampleCanvas.height = gridRows;
    sampleCtx.clearRect(0, 0, gridCols, gridRows);
    sampleCtx.imageSmoothingEnabled = true;
    sampleCtx.imageSmoothingQuality = 'high';
    sampleCtx.drawImage(sourceCanvas, 0, 0, gridCols, gridRows);

    const imgData = sampleCtx.getImageData(0, 0, gridCols, gridRows).data;
    const total = gridCols * gridRows;
    const rawLum = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      rawLum[i] = imgData[i * 4];
    }

    // Two-scale local contrast makes eyes, eyebrows, nostrils, and lips pop cleanly
    const fineBlur = computeMaskedBlur(rawLum, gridCols, gridRows, 1);
    const broadBlur = computeMaskedBlur(rawLum, gridCols, gridRows, 4);

    cells = [];

    const gridStartX = offsetX + (drawW - gridCols * cellW) * 0.5;
    const gridStartY = offsetY + (drawH - gridRows * cellH) * 0.5;

    for (let r = 0; r < gridRows; r++) {
      // Soft feather along bottom 7% so shawl melts cleanly into pure black
      const rowNorm = r / (gridRows - 1);
      const bottomFade = rowNorm > 0.93 ? Math.max(0, 1 - (rowNorm - 0.93) / 0.07) : 1;

      for (let c = 0; c < gridCols; c++) {
        const pos = r * gridCols + c;
        const center = rawLum[pos];
        if (center < 12) continue;

        let sharpened = center;
        if (center > 45) {
          const fineDiff = center - fineBlur[pos];
          const broadDiff = center - broadBlur[pos];
          sharpened = Math.max(14, Math.min(255, center + 0.95 * fineDiff + 0.65 * broadDiff));
        }
        const lum = sharpened * bottomFade;
        if (lum < 12) continue;

        // Stretch portrait dynamic range [16..178] -> [0..1] for crisp eyes/lips & glowing skin
        const norm = Math.min(1, Math.max(0, (lum - 16) / 162));
        const smooth = norm * norm * (3 - 2 * norm);
        const curved = smooth * 0.78 + norm * 0.22;
        const charIdx = Math.max(1, Math.min(RAMP.length - 1, Math.round(curved * (RAMP.length - 1))));
        const shadeIdx = Math.min(SHADE_STEPS - 1, Math.round(curved * (SHADE_STEPS - 1)));

        const seed = hash2D(c, r);
        cells.push({
          x: gridStartX + c * cellW + cellW * 0.5,
          y: gridStartY + r * cellH + cellH * 0.5,
          dx: 0,
          dy: 0,
          vx: 0,
          vy: 0,
          c,
          r,
          charIdx,
          char: RAMP[charIdx],
          shadeIdx,
          curved,
          seed,
          revealAt: rowNorm * 1.35 + seed * 0.55,
        });
      }
    }
  }

  function renderFrame(now) {
    if (!isActive) return;

    const t = now * 0.001;
    const elapsedReveal = t - revealStart;
    const pointerIdle = t - pointer.lastMove;
    const pointerStrength = pointer.active ? Math.max(0, 1 - pointerIdle * 0.5) : 0;
    const radius = width < 640 ? 58 : 82;
    const radiusSq = radius * radius;

    // Prune finished click shockwaves
    for (let w = waves.length - 1; w >= 0; w--) {
      if (t - waves[w].start > 1.3) waves.splice(w, 1);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);

    // Draw subtle ambient floating specks in background
    for (let i = 0; i < dust.length; i++) {
      const p = dust[i];
      p.y -= p.speed * 0.016;
      p.x += p.drift * 0.016;
      if (p.y < -0.02) { p.y = 1.02; p.x = Math.random(); }
      if (p.x < 0) p.x = 1;
      if (p.x > 1) p.x = 0;
      const alpha = 0.14 + 0.16 * Math.sin(t * 1.4 + p.phase);
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, p.size, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.font = fontDecl;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let lastFill = '';

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];

      // Materialization reveal sweep
      const cellAge = elapsedReveal - cell.revealAt;
      if (cellAge < 0) continue;

      let glyph = cell.char;
      let fill = '';
      let isGlowing = false;

      if (cellAge < 0.24) {
        // Leading-edge sparkle cascade while forming
        const sIdx = Math.floor((t * 28 + cell.seed * 17) % SCRAMBLE_CHARS.length);
        glyph = SCRAMBLE_CHARS[sIdx];
        const leadShade = Math.min(SHADE_STEPS - 1, Math.floor((cell.shadeIdx + 14) * (cellAge / 0.24)));
        fill = GLOW_PALETTE[leadShade];
        isGlowing = true;
      } else {
        // Gentle living shimmer wave across portrait
        const shimmer = Math.sin(t * 1.35 + cell.c * 0.075 + cell.r * 0.055)
                      * Math.cos(t * 0.75 - cell.r * 0.045);
        let shade = cell.shadeIdx + Math.round(shimmer * 2.5);

        // Micro-twinkle only on low-luminance hair/edges so facial features remain rock-steady
        if (cell.curved < 0.42 && Math.sin(t * 2.4 + cell.seed * 60) > 0.96) {
          const altIdx = Math.max(1, Math.min(RAMP.length - 1, cell.charIdx + (cell.seed > 0.5 ? 1 : -1)));
          glyph = RAMP[altIdx];
        }

        // Interactive pointer/touch ripple physics
        let targetDx = 0;
        let targetDy = 0;
        if (pointerStrength > 0.02) {
          const rx = cell.x - pointer.x;
          const ry = cell.y - pointer.y;
          const distSq = rx * rx + ry * ry;
          if (distSq < radiusSq && distSq > 0.1) {
            const dist = Math.sqrt(distSq);
            const force = (1 - dist / radius) * pointerStrength;
            targetDx += (rx / dist) * force * 16;
            targetDy += (ry / dist) * force * 16;
            shade += Math.round(force * 16);
            isGlowing = force > 0.25;
            if (force > 0.38) {
              const sIdx = Math.floor((t * 22 + cell.seed * 31) % SCRAMBLE_CHARS.length);
              glyph = SCRAMBLE_CHARS[sIdx];
            }
          }
        }

        // Expanding tap/click shockwave rings
        for (let w = 0; w < waves.length; w++) {
          const wave = waves[w];
          const age = t - wave.start;
          const ringR = age * 260;
          const rx = cell.x - wave.x;
          const ry = cell.y - wave.y;
          const dist = Math.sqrt(rx * rx + ry * ry);
          const band = Math.abs(dist - ringR);
          if (band < 36 && dist > 1) {
            const strength = (1 - band / 36) * Math.max(0, 1 - age / 1.3);
            targetDx += (rx / dist) * strength * 12;
            targetDy += (ry / dist) * strength * 12;
            shade += Math.round(strength * 18);
            isGlowing = true;
            if (strength > 0.35) {
              const sIdx = Math.floor((t * 26 + cell.seed * 19) % SCRAMBLE_CHARS.length);
              glyph = SCRAMBLE_CHARS[sIdx];
            }
          }
        }

        // Spring back smoothly to true portrait position
        cell.vx = (cell.vx + (targetDx - cell.dx) * 0.22) * 0.72;
        cell.vy = (cell.vy + (targetDy - cell.dy) * 0.22) * 0.72;
        cell.dx += cell.vx;
        cell.dy += cell.vy;

        const clampedShade = Math.max(0, Math.min(SHADE_STEPS - 1, shade));
        fill = isGlowing ? GLOW_PALETTE[clampedShade] : GRAY_PALETTE[clampedShade];
      }

      if (fill !== lastFill) {
        ctx.fillStyle = fill;
        lastFill = fill;
      }

      ctx.fillText(glyph, cell.x + cell.dx, cell.y + cell.dy);
    }

    animId = requestAnimationFrame(renderFrame);
  }

  function startPortrait() {
    isActive = true;
    buildGrid();
    revealStart = performance.now() * 0.001;
    if (animId) cancelAnimationFrame(animId);
    animId = requestAnimationFrame(renderFrame);
  }

  function stopPortrait() {
    isActive = false;
    if (animId) {
      cancelAnimationFrame(animId);
      animId = null;
    }
  }

  // Pointer & touch listeners on the canvas
  function setPointer(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = clientX - rect.left;
    pointer.y = clientY - rect.top;
    pointer.active = true;
    pointer.lastMove = performance.now() * 0.001;
  }

  function spawnWave(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    waves.push({
      x: clientX - rect.left,
      y: clientY - rect.top,
      start: performance.now() * 0.001,
    });
  }

  canvas.addEventListener('mousemove', (e) => setPointer(e.clientX, e.clientY));
  canvas.addEventListener('mouseleave', () => { pointer.active = false; });
  canvas.addEventListener('click', (e) => spawnWave(e.clientX, e.clientY));

  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length > 0) {
      setPointer(e.touches[0].clientX, e.touches[0].clientY);
      spawnWave(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length > 0) {
      setPointer(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  // Resize handler (debounced so grid stays razor sharp across orientations)
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (imgReady) buildGrid();
    }, 120);
  });

  // Decode luminance matrix synchronously from portrait-data.js
  if (window.PORTRAIT_DATA && window.PORTRAIT_DATA.lumB64) {
    const { width: pw, height: ph, lumB64 } = window.PORTRAIT_DATA;
    const bin = atob(lumB64);
    sourceCanvas.width = pw;
    sourceCanvas.height = ph;
    const imgData = sourceCtx.createImageData(pw, ph);
    const out = imgData.data;
    for (let i = 0; i < bin.length; i++) {
      const v = bin.charCodeAt(i);
      const p = i * 4;
      out[p] = v;
      out[p + 1] = v;
      out[p + 2] = v;
      out[p + 3] = 255;
    }
    sourceCtx.putImageData(imgData, 0, 0);
    imgReady = true;
  }

  // Rebuild grid once custom monospace font finishes loading
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      if (isActive && imgReady) buildGrid();
    });
  }

  window.LivingPortrait = {
    start: startPortrait,
    stop: stopPortrait,
  };
})();
