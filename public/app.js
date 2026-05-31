// ============================================================
//  MBR 膜生物反应器污染模拟器 - 前端逻辑
// ============================================================

// ---------- Canvas 引用 ----------
const mbrCanvas = document.getElementById('mbrCanvas');
const mbrCtx = mbrCanvas.getContext('2d');
const chartCanvas = document.getElementById('chartCanvas');
const chartCtx = chartCanvas ? chartCanvas.getContext('2d') : null;
const heatmapCanvas = document.getElementById('heatmapCanvas');
const heatmapCtx = heatmapCanvas ? heatmapCanvas.getContext('2d') : null;

// ---------- 扩展 UI 元素 ----------
const predictDuration = document.getElementById('predictDuration');
const predictDurationVal = document.getElementById('predictDurationVal');
const tmpThreshold = document.getElementById('tmpThreshold');
const tmpThresholdVal = document.getElementById('tmpThresholdVal');
const predictBtn = document.getElementById('predictBtn');
const optimizeCleanBtn = document.getElementById('optimizeCleanBtn');
const recommendChemBtn = document.getElementById('recommendChemBtn');
const predictionResult = document.getElementById('predictionResult');
const recommendationPanel = document.getElementById('recommendationPanel');
const recommendationContent = document.getElementById('recommendationContent');

// ---------- UI 元素 ----------
const fluxSlider = document.getElementById('fluxSlider');
const aerationSlider = document.getElementById('aerationSlider');
const mlssSlider = document.getElementById('mlssSlider');
const tempSlider = document.getElementById('tempSlider');
const viscSlider = document.getElementById('viscSlider');

const fluxVal = document.getElementById('fluxVal');
const aerationVal = document.getElementById('aerationVal');
const mlssVal = document.getElementById('mlssVal');
const tempVal = document.getElementById('tempVal');
const viscVal = document.getElementById('viscVal');

const timeVal = document.getElementById('timeVal');
const tmpVal = document.getElementById('tmpVal');
const rcVal = document.getElementById('rcVal');
const rpVal = document.getElementById('rpVal');
const ripVal = document.getElementById('ripVal');
const rtVal = document.getElementById('rtVal');
const csVal = document.getElementById('csVal');
const cakeVal = document.getElementById('cakeVal');
const shearVal = document.getElementById('shearVal');
const colloidVal = document.getElementById('colloidVal');
const flocVal = document.getElementById('flocVal');
const epsVal = document.getElementById('epsVal');
const statusVal = document.getElementById('statusVal');

// ---------- 物理参数 ----------
const R_MEMBRANE = 0.3;
const VISCOSITY_20 = 1.002;
const TMP_SCALE = 0.5;
const R_PORE_IRREV_MAX = 2.5;

const PORE_RADIUS = 0.10;
const PARTICLE_SIZES = {
  colloid: { d: 0.02, name: '胶体', k_block: 0.003, dep_prob: 0.3, reatt_prob: 0.015 },
  floc:    { d: 0.08, name: '絮体', k_block: 0.02,  dep_prob: 0.7, reatt_prob: 0.005 },
  eps:     { d: 0.01, name: 'EPS',  k_block: 0.0015, dep_prob: 0.15, reatt_prob: 0.04 }
};
const PARTICLE_FRACTIONS = { colloid: 0.25, floc: 0.55, eps: 0.20 };

const CRIT_SHEAR_COEFF = 0.8;
const EROSION_COEFF = 0.00005;
const CAKE_FLUX_COEFF = 150;
const DEPOSITION_MULTIPLIER = 25;
const ALPHA_MULTIPLIER = 0.05;

const BLOCKING_MODEL_WEIGHTS = {
  complete: 0.15,
  standard: 0.55,
  intermediate: 0.30
};

const IRREV_RATE_COEFF = 0.00002;
const REV_BLOCKING_COEFF = 0.00005;
const REV_PORE_MAX = R_MEMBRANE * 1.5;

// ---------- 模拟状态 ----------
let simState = {
  running: false,
  time: 0,
  dt: 0.05,

  flux: 20,
  aeration: 0.5,
  mlss: 8000,
  temperature: 20,
  viscosityCorr: 1.0,

  resistances: {
    membrane: R_MEMBRANE,
    cake: 0,
    poreRev: 0,
    poreIrrev: 0,
    get total() { return this.membrane + this.cake + this.poreRev + this.poreIrrev; }
  },

  cakeThickness: 0,
  cSurface: 8000,
  tmp: 0,
  shearForce: 0,

  depositedMass: 0,
  poreBlockingRev: 0,

  particleState: {
    colloid: { deposited: 0, inCake: 0 },
    floc:    { deposited: 0, inCake: 0 },
    eps:     { deposited: 0, inCake: 0 }
  },

  blockingState: {
    complete: 0,
    standard: 0,
    intermediate: 0
  },

  cleaning: false,
  cleaningType: null,
  cleaningTimer: 0,
  cleaningDuration: 0,

  bubbles: [],
  particles: [],
  permeateFlow: 0,

  history: [],
  maxHistory: 200
};

// ---------- 参数计算 ----------
function viscosityAtTemp(T) {
  return VISCOSITY_20 * Math.exp(-0.023 * (T - 20));
}

function massTransferCoeff(aeration) {
  return 1.5 * Math.pow(aeration, 0.4) + 0.3;
}

function specificCakeResistance(mlss) {
  const x = mlss / 8000;
  return 6.0 * Math.pow(x, 0.8);
}

function shearForce(aeration, bubbleSpacing = 0.01) {
  return 8.0 * Math.pow(aeration, 0.7) + 0.5 * aeration / (bubbleSpacing * bubbleSpacing);
}

function cakePermeability(mlss) {
  return 5.0e-14 * Math.pow(8000 / mlss, 1.2);
}

// ---------- 污染动力学模型 ----------
function particleDepositionRate(J, Cs, Cb, sizeKey) {
  const size = PARTICLE_SIZES[sizeKey];
  const J_norm = Math.abs(J - 20) / 40;
  const concNorm = (Cs - Cb) / Cb;
  return size.dep_prob * (0.5 + 0.5 * J_norm) * (0.3 + 0.7 * concNorm);
}

function particleErosionRate(tau, critShear, sizeKey) {
  const size = PARTICLE_SIZES[sizeKey];
  const shearExcess = Math.max(0, tau - critShear);
  return size.reatt_prob * shearExcess * 0.5;
}

function completeBlocking(J, Cs, Cb, dt, Rc) {
  const ratio = Math.min(1, (Cs - Cb) / (Cb * 0.8));
  const areaLoss = BLOCKING_MODEL_WEIGHTS.complete * 0.000012 * J * ratio * dt;
  return areaLoss * Math.max(0.2, 1 - Rc / 5);
}

function standardBlocking(J, Cs, Cb, Rp_prev, dt) {
  const ratio = (Cs - Cb) / Cb;
  const fluxRatio = Math.pow(J / 20, 2);
  const dp = BLOCKING_MODEL_WEIGHTS.standard * 0.00005 * fluxRatio * ratio * dt;
  return dp * Math.max(0.1, 1 - Rp_prev / 1.5);
}

function intermediateBlocking(J, Cs, Cb, dt) {
  const ratio = (Cs - Cb) / Cb;
  return BLOCKING_MODEL_WEIGHTS.intermediate * 0.000008 * J * ratio * dt;
}

function poreBlockingModel(J, Cs, Cb, Rp_prev, dt, Rc) {
  const cb = completeBlocking(J, Cs, Cb, dt, Rc);
  const sb = standardBlocking(J, Cs, Cb, Rp_prev, dt);
  const ib = intermediateBlocking(J, Cs, Cb, dt);
  return { complete: cb, standard: sb, intermediate: ib, total: cb + sb + ib };
}

function irreversiblePoreBlockingRate(J, Cs, Cb, dt) {
  const J_norm = J / 20;
  const Cs_norm = Cs / Cb;
  return IRREV_RATE_COEFF * Math.pow(J_norm, 2.5) * Cs_norm * dt;
}

// ---------- 更新 UI ----------
function updateUI() {
  fluxVal.textContent = simState.flux.toFixed(1);
  aerationVal.textContent = simState.aeration.toFixed(2);
  mlssVal.textContent = Math.round(simState.mlss).toString();
  tempVal.textContent = simState.temperature.toFixed(1);
  viscVal.textContent = simState.viscosityCorr.toFixed(2);

  timeVal.textContent = simState.time.toFixed(0) + ' s';

  const tmpKPa = simState.tmp;
  tmpVal.textContent = tmpKPa.toFixed(1) + ' kPa';
  tmpVal.className = 'data-value' + (tmpKPa > 50 ? ' danger' : tmpKPa > 30 ? ' warn' : '');

  const R = simState.resistances;
  rcVal.textContent = R.cake.toFixed(2);
  rpVal.textContent = R.poreRev.toFixed(2);
  ripVal.textContent = R.poreIrrev.toFixed(2);
  rtVal.textContent = R.total.toFixed(2);

  csVal.textContent = Math.round(simState.cSurface).toString() + ' mg/L';
  cakeVal.textContent = simState.cakeThickness.toFixed(1) + ' μm';
  shearVal.textContent = simState.shearForce.toFixed(2);

  const ps = simState.particleState;
  const totalInCake = ps.colloid.inCake + ps.floc.inCake + ps.eps.inCake;
  if (totalInCake > 0.0001) {
    colloidVal.textContent = (ps.colloid.inCake / totalInCake * 100).toFixed(0) + '%';
    flocVal.textContent = (ps.floc.inCake / totalInCake * 100).toFixed(0) + '%';
    epsVal.textContent = (ps.eps.inCake / totalInCake * 100).toFixed(0) + '%';
  } else {
    colloidVal.textContent = '25%';
    flocVal.textContent = '55%';
    epsVal.textContent = '20%';
  }

  if (simState.cleaning) {
    statusVal.textContent = simState.cleaningType === 'chemical' ? '化学清洗中' : '反冲洗中';
    statusVal.className = 'data-value warn';
  } else if (tmpKPa > 50) {
    statusVal.textContent = '严重污染';
    statusVal.className = 'data-value danger';
  } else if (tmpKPa > 30) {
    statusVal.textContent = '污染加剧';
    statusVal.className = 'data-value warn';
  } else if (tmpKPa > 15) {
    statusVal.textContent = '轻度污染';
    statusVal.className = 'data-value';
  } else {
    statusVal.textContent = '正常';
    statusVal.className = 'data-value';
  }
}

// ---------- 模拟计算 ----------
function stepSimulation() {
  if (!simState.running) return;

  const { dt } = simState;
  const J = simState.flux;
  const mu = viscosityAtTemp(simState.temperature) * simState.viscosityCorr;
  const k = massTransferCoeff(simState.aeration);
  const cb = simState.mlss;
  const tau = shearForce(simState.aeration);
  simState.shearForce = tau;

  simState.cSurface = cb * Math.exp(Math.min(J / (k * 60), 3.0));

  if (simState.cleaning) {
    simState.cleaningTimer += dt;
    const R = simState.resistances;
    if (simState.cleaningType === 'chemical') {
      R.cake *= Math.max(0, 1 - 0.04 * dt * 6);
      R.poreRev *= Math.max(0, 1 - 0.02 * dt * 6);
      R.poreIrrev *= Math.max(0, 1 - 0.008 * dt * 6);
      simState.cakeThickness *= Math.max(0, 1 - 0.04 * dt * 6);
      simState.depositedMass *= Math.max(0, 1 - 0.04 * dt * 6);
      simState.poreBlockingRev *= Math.max(0, 1 - 0.02 * dt * 6);
      Object.keys(simState.particleState).forEach(key => {
        simState.particleState[key].deposited *= Math.max(0, 1 - 0.03 * dt * 6);
        simState.particleState[key].inCake *= Math.max(0, 1 - 0.04 * dt * 6);
      });
    } else {
      R.cake *= Math.max(0, 1 - 0.10 * dt * 6);
      R.poreRev *= Math.max(0, 1 - 0.005 * dt * 6);
      simState.cakeThickness *= Math.max(0, 1 - 0.10 * dt * 6);
      simState.depositedMass *= Math.max(0, 1 - 0.10 * dt * 6);
      simState.poreBlockingRev *= Math.max(0, 1 - 0.005 * dt * 6);
      Object.keys(simState.particleState).forEach(key => {
        simState.particleState[key].inCake *= Math.max(0, 1 - 0.08 * dt * 6);
      });
    }

    if (simState.cleaningTimer >= simState.cleaningDuration) {
      const R_total = R.total;
      const recovery = (R_total / R_MEMBRANE);
      const recoveryPct = Math.max(0, 100 - (recovery - 1) * 100);
      fetch('/api/cleaning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          time_sec: simState.time,
          type: simState.cleaningType,
          duration_sec: simState.cleaningDuration,
          recovery_pct: recoveryPct
        })
      }).catch(() => {});

      simState.cleaning = false;
      simState.cleaningType = null;
      simState.cleaningTimer = 0;
    }
  } else {
    const critShear = CRIT_SHEAR_COEFF + 0.001 * (simState.cSurface - cb);
    const shearExcess = Math.max(0, tau - critShear);
    const erosion = shearExcess * EROSION_COEFF;
    const cakeFlux = J * (simState.cSurface - cb) / (cb * CAKE_FLUX_COEFF);
    const netDep = Math.max(0, cakeFlux - erosion);
    simState.depositedMass += netDep * dt * DEPOSITION_MULTIPLIER;

    const alpha = specificCakeResistance(simState.mlss);
    const R = simState.resistances;
    R.cake = alpha * simState.depositedMass * ALPHA_MULTIPLIER;

    Object.keys(PARTICLE_SIZES).forEach(key => {
      const fraction = PARTICLE_FRACTIONS[key];
      const dep = particleDepositionRate(J, simState.cSurface, cb, key) * fraction * netDep * dt * 10;
      const ero = particleErosionRate(tau, critShear, key) * fraction * simState.particleState[key].inCake * dt * 2;
      simState.particleState[key].inCake += Math.max(-simState.particleState[key].inCake, dep - ero);
    });

    simState.cakeThickness = Math.min(200, 8 * R.cake);

    const blocking = poreBlockingModel(J, simState.cSurface, cb, R.poreRev, dt, R.cake);
    simState.blockingState.complete += blocking.complete;
    simState.blockingState.standard += blocking.standard;
    simState.blockingState.intermediate += blocking.intermediate;
    simState.poreBlockingRev += blocking.total * 0.6;
    R.poreRev = Math.min(REV_PORE_MAX, simState.poreBlockingRev);

    const irrevRate = irreversiblePoreBlockingRate(J, simState.cSurface, cb, dt);
    R.poreIrrev = Math.min(R_PORE_IRREV_MAX, R.poreIrrev + irrevRate);
  }

  const R = simState.resistances;
  simState.tmp = J * mu * R.total * TMP_SCALE;
  simState.permeateFlow = J;

  if (simState.time % 2 < dt) {
    simState.history.push({
      t: simState.time,
      tmp: simState.tmp,
      rCake: R.cake,
      rPore: R.poreRev + R.poreIrrev
    });
    if (simState.history.length > simState.maxHistory) {
      simState.history.shift();
    }
  }

  simState.time += dt;
}

// ---------- Canvas 绘制 ----------
const FIBERS = [
  { x: 120, y: 80, w: 8, h: 340 },
  { x: 180, y: 80, w: 8, h: 340 },
  { x: 240, y: 80, w: 8, h: 340 },
  { x: 300, y: 80, w: 8, h: 340 },
  { x: 360, y: 80, w: 8, h: 340 },
  { x: 480, y: 80, w: 8, h: 340 },
  { x: 540, y: 80, w: 8, h: 340 },
  { x: 600, y: 80, w: 8, h: 340 },
  { x: 660, y: 80, w: 8, h: 340 },
  { x: 720, y: 80, w: 8, h: 340 }
];

function initParticles() {
  simState.particles = [];
  for (let i = 0; i < 60; i++) {
    simState.particles.push({
      x: 50 + Math.random() * 800,
      y: 100 + Math.random() * 320,
      vx: (Math.random() - 0.5) * 0.5,
      vy: (Math.random() - 0.5) * 0.3,
      r: 1.5 + Math.random() * 2,
      brown: 40 + Math.random() * 30
    });
  }
}

function spawnBubble() {
  if (Math.random() < simState.aeration * 0.4) {
    simState.bubbles.push({
      x: 100 + Math.random() * 700,
      y: 440,
      r: 2 + Math.random() * 5,
      vy: 0.8 + Math.random() * 1.2,
      wobble: Math.random() * Math.PI * 2
    });
  }
}

function updateAndDraw() {
  const w = mbrCanvas.width;
  const h = mbrCanvas.height;

  mbrCtx.clearRect(0, 0, w, h);

  const grad = mbrCtx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(30, 60, 90, 0.3)');
  grad.addColorStop(1, 'rgba(20, 40, 60, 0.5)');
  mbrCtx.fillStyle = grad;
  mbrCtx.fillRect(0, 70, w, h - 100);

  mbrCtx.fillStyle = 'rgba(111, 179, 255, 0.05)';
  mbrCtx.fillRect(0, 0, w, 70);
  mbrCtx.fillRect(0, h - 30, w, 30);

  mbrCtx.fillStyle = '#3a5a7a';
  mbrCtx.fillRect(40, 60, w - 80, 8);
  mbrCtx.fillRect(40, h - 38, w - 80, 8);

  const cakeRatio = Math.min(1, simState.cakeThickness / 80);
  const cakeDarkness = Math.floor(40 + cakeRatio * 30);

  FIBERS.forEach(f => {
    mbrCtx.fillStyle = '#8b8b8b';
    mbrCtx.fillRect(f.x, f.y, f.w, f.h);

    mbrCtx.fillStyle = `rgba(${90 + cakeDarkness}, ${55 + cakeDarkness}, ${20 + cakeDarkness}, ${0.4 + cakeRatio * 0.5})`;
    mbrCtx.fillRect(f.x - 3 - cakeRatio * 6, f.y, f.w + 6 + cakeRatio * 12, f.h);

    mbrCtx.fillStyle = '#5a5a5a';
    mbrCtx.fillRect(f.x - 2, f.y - 6, f.w + 4, 6);
    mbrCtx.fillRect(f.x - 2, f.y + f.h, f.w + 4, 6);
  });

  mbrCtx.strokeStyle = 'rgba(100, 150, 200, 0.4)';
  mbrCtx.lineWidth = 2;
  mbrCtx.beginPath();
  mbrCtx.moveTo(50, 30);
  mbrCtx.lineTo(w - 50, 30);
  mbrCtx.stroke();
  mbrCtx.beginPath();
  mbrCtx.moveTo(50, 58);
  mbrCtx.lineTo(w - 50, 58);
  mbrCtx.stroke();

  simState.particles.forEach(p => {
    p.x += p.vx;
    p.y += p.vy;
    p.vx += (Math.random() - 0.5) * 0.05;
    p.vy += (Math.random() - 0.5) * 0.03;
    p.vx *= 0.99;
    p.vy *= 0.99;
    if (p.x < 50 || p.x > w - 50) p.vx *= -1;
    if (p.y < 80 || p.y > h - 40) p.vy *= -1;

    mbrCtx.fillStyle = `rgba(${60 + p.brown}, ${40 + p.brown}, ${20 + p.brown}, 0.7)`;
    mbrCtx.beginPath();
    mbrCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    mbrCtx.fill();
  });

  spawnBubble();
  simState.bubbles = simState.bubbles.filter(b => {
    b.wobble += 0.1;
    b.x += Math.sin(b.wobble) * 0.3;
    b.y -= b.vy;

    mbrCtx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    mbrCtx.strokeStyle = 'rgba(200, 230, 255, 0.5)';
    mbrCtx.lineWidth = 1;
    mbrCtx.beginPath();
    mbrCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    mbrCtx.fill();
    mbrCtx.stroke();

    return b.y > 60;
  });

  if (simState.running) {
    const flowH = Math.min(30, 5 + simState.permeateFlow * 0.1);
    mbrCtx.fillStyle = 'rgba(255, 107, 107, 0.4)';
    mbrCtx.fillRect(50, 0, w - 100, flowH);

    mbrCtx.strokeStyle = 'rgba(255, 107, 107, 0.6)';
    mbrCtx.lineWidth = 1;
    for (let i = 0; i < 8; i++) {
      const fx = 80 + i * (w - 160) / 7;
      const offset = (simState.time * 20 + i * 30) % 40;
      mbrCtx.beginPath();
      mbrCtx.moveTo(fx, 15 + offset);
      mbrCtx.lineTo(fx, 5 + offset);
      mbrCtx.lineTo(fx - 3, 8 + offset);
      mbrCtx.moveTo(fx, 5 + offset);
      mbrCtx.lineTo(fx + 3, 8 + offset);
      mbrCtx.stroke();
    }
  }

  if (simState.cleaning) {
    mbrCtx.fillStyle = simState.cleaningType === 'chemical'
      ? 'rgba(199, 125, 255, 0.15)'
      : 'rgba(102, 224, 255, 0.15)';
    mbrCtx.fillRect(0, 60, w, h - 90);

    mbrCtx.strokeStyle = simState.cleaningType === 'chemical'
      ? 'rgba(199, 125, 255, 0.5)'
      : 'rgba(102, 224, 255, 0.5)';
    mbrCtx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const sx = 60 + i * (w - 120) / 11;
      const offset = (simState.time * 40 + i * 25) % 60;
      mbrCtx.beginPath();
      mbrCtx.moveTo(sx, h - 30 - offset);
      mbrCtx.lineTo(sx, h - 20 - offset);
      mbrCtx.stroke();
    }
  }

  const tmpKPa = simState.tmp;
  const tmpRatio = Math.min(1, tmpKPa / 60);
  const gaugeX = 420;
  const gaugeY = 20;
  const gaugeW = 60;
  const gaugeH = 30;

  mbrCtx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  mbrCtx.fillRect(gaugeX, gaugeY, gaugeW, gaugeH);
  mbrCtx.strokeStyle = '#6fb3ff';
  mbrCtx.lineWidth = 1;
  mbrCtx.strokeRect(gaugeX, gaugeY, gaugeW, gaugeH);

  const hue = 120 - tmpRatio * 120;
  mbrCtx.fillStyle = `hsl(${hue}, 80%, 50%)`;
  mbrCtx.fillRect(gaugeX + 2, gaugeY + 2, (gaugeW - 4) * tmpRatio, gaugeH - 4);

  mbrCtx.fillStyle = '#fff';
  mbrCtx.font = '11px "Segoe UI"';
  mbrCtx.textAlign = 'center';
  mbrCtx.fillText(`TMP ${tmpKPa.toFixed(0)}kPa`, gaugeX + gaugeW / 2, gaugeY - 4);

  const diffuserY = h - 20;
  mbrCtx.fillStyle = '#5a7a9a';
  for (let i = 0; i < 10; i++) {
    const dx = 80 + i * (w - 160) / 9;
    mbrCtx.fillRect(dx - 8, diffuserY, 16, 4);
  }

  mbrCtx.fillStyle = '#6fb3ff';
  mbrCtx.font = 'bold 14px "Segoe UI"';
  mbrCtx.textAlign = 'left';
  mbrCtx.fillText('MBR 膜组件', 55, 50);
  mbrCtx.font = '10px "Segoe UI"';
  mbrCtx.fillStyle = '#a0c4e0';
  mbrCtx.fillText('曝气系统', 55, h - 10);

  if (simState.history.length > 1) {
    drawChart();
  }
}

function drawChart() {
  const w = chartCanvas.width;
  const h = chartCanvas.height;
  chartCtx.clearRect(0, 0, w, h);

  chartCtx.fillStyle = 'rgba(0, 0, 0, 0.2)';
  chartCtx.fillRect(0, 0, w, h);

  chartCtx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  chartCtx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    const y = (h / 5) * i;
    chartCtx.beginPath();
    chartCtx.moveTo(50, y);
    chartCtx.lineTo(w - 10, y);
    chartCtx.stroke();
  }

  const data = simState.history;
  const n = data.length;
  if (n < 2) return;

  const tMin = data[0].t;
  const tMax = data[n - 1].t;
  const tRange = Math.max(1, tMax - tMin);

  let tmpMax = 40;
  let rMax = 10;
  data.forEach(d => {
    tmpMax = Math.max(tmpMax, d.tmp);
    rMax = Math.max(rMax, d.rCake + d.rPore);
  });
  tmpMax = tmpMax * 1.2;
  rMax = rMax * 1.2;

  const plotX = 50;
  const plotW = w - 70;
  const plotY = 10;
  const plotH = h - 30;

  chartCtx.strokeStyle = '#ff6b6b';
  chartCtx.lineWidth = 2;
  chartCtx.beginPath();
  data.forEach((d, i) => {
    const x = plotX + (i / (n - 1)) * plotW;
    const y = plotY + plotH - (d.tmp / tmpMax) * plotH;
    if (i === 0) chartCtx.moveTo(x, y);
    else chartCtx.lineTo(x, y);
  });
  chartCtx.stroke();

  chartCtx.strokeStyle = '#ffd700';
  chartCtx.lineWidth = 1.5;
  chartCtx.beginPath();
  data.forEach((d, i) => {
    const x = plotX + (i / (n - 1)) * plotW;
    const y = plotY + plotH - (d.rCake / rMax) * plotH;
    if (i === 0) chartCtx.moveTo(x, y);
    else chartCtx.lineTo(x, y);
  });
  chartCtx.stroke();

  chartCtx.strokeStyle = '#6fb3ff';
  chartCtx.lineWidth = 1.5;
  chartCtx.beginPath();
  data.forEach((d, i) => {
    const x = plotX + (i / (n - 1)) * plotW;
    const y = plotY + plotH - (d.rPore / rMax) * plotH;
    if (i === 0) chartCtx.moveTo(x, y);
    else chartCtx.lineTo(x, y);
  });
  chartCtx.stroke();

  chartCtx.fillStyle = '#8ca8c0';
  chartCtx.font = '10px "Segoe UI"';
  chartCtx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const y = plotY + plotH - (i / 4) * plotH;
    const tmpVal = (i / 4) * tmpMax;
    chartCtx.fillText(tmpVal.toFixed(0) + 'kPa', 45, y + 4);
  }

  chartCtx.textAlign = 'left';
  chartCtx.fillStyle = '#ff6b6b';
  chartCtx.fillText('TMP', w - 60, 18);
  chartCtx.fillStyle = '#ffd700';
  chartCtx.fillText('Rc', w - 60, 32);
  chartCtx.fillStyle = '#6fb3ff';
  chartCtx.fillText('Rp', w - 60, 46);

  chartCtx.fillStyle = '#8ca8c0';
  chartCtx.textAlign = 'center';
  chartCtx.fillText('时间 (s)', plotX + plotW / 2, h - 8);
}

// ---------- 主循环 ----------
let animationId = null;
function mainLoop() {
  stepSimulation();
  updateAndDraw();
  updateUI();
  animationId = requestAnimationFrame(mainLoop);
}

// ---------- 事件绑定 ----------
fluxSlider.addEventListener('input', e => {
  simState.flux = parseFloat(e.target.value);
  updateUI();
});

aerationSlider.addEventListener('input', e => {
  simState.aeration = parseFloat(e.target.value);
  updateUI();
});

mlssSlider.addEventListener('input', e => {
  simState.mlss = parseFloat(e.target.value);
  updateUI();
});

tempSlider.addEventListener('input', e => {
  simState.temperature = parseFloat(e.target.value);
  updateUI();
});

viscSlider.addEventListener('input', e => {
  simState.viscosityCorr = parseFloat(e.target.value);
  updateUI();
});

document.getElementById('startBtn').addEventListener('click', () => {
  simState.running = true;
});

document.getElementById('pauseBtn').addEventListener('click', () => {
  simState.running = false;
});

document.getElementById('resetBtn').addEventListener('click', () => {
  simState.running = false;
  simState.time = 0;
  simState.resistances.cake = 0;
  simState.resistances.poreRev = 0;
  simState.resistances.poreIrrev = 0;
  simState.cakeThickness = 0;
  simState.cSurface = simState.mlss;
  simState.tmp = 0;
  simState.depositedMass = 0;
  simState.poreBlockingRev = 0;
  simState.particleState = {
    colloid: { deposited: 0, inCake: 0 },
    floc:    { deposited: 0, inCake: 0 },
    eps:     { deposited: 0, inCake: 0 }
  };
  simState.blockingState = { complete: 0, standard: 0, intermediate: 0 };
  simState.cleaning = false;
  simState.cleaningType = null;
  simState.history = [];
  simState.bubbles = [];
  initParticles();
  updateUI();
  updateAndDraw();
});

document.getElementById('cleanBtn').addEventListener('click', () => {
  if (simState.cleaning) return;
  simState.cleaning = true;
  simState.cleaningType = 'backwash';
  simState.cleaningTimer = 0;
  simState.cleaningDuration = 3;
});

document.getElementById('chemCleanBtn').addEventListener('click', () => {
  if (simState.cleaning) return;
  simState.cleaning = true;
  simState.cleaningType = 'chemical';
  simState.cleaningTimer = 0;
  simState.cleaningDuration = 8;
});

document.getElementById('saveParamsBtn').addEventListener('click', async () => {
  const btn = document.getElementById('saveParamsBtn');
  const orig = btn.textContent;
  try {
    const res = await fetch('/api/params', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flux: simState.flux,
        aeration: simState.aeration,
        mlss: simState.mlss,
        temperature: simState.temperature,
        viscosity: simState.viscosityCorr
      })
    });
    if (res.ok) {
      btn.textContent = '✓ 已保存';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    }
  } catch (e) {
    console.error(e);
  }
});

document.getElementById('loadParamsBtn').addEventListener('click', async () => {
  try {
    const res = await fetch('/api/params/latest');
    const data = await res.json();
    if (data.flux != null) {
      simState.flux = data.flux;
      simState.aeration = data.aeration;
      simState.mlss = data.mlss;
      simState.temperature = data.temperature;
      simState.viscosityCorr = data.viscosity;
      fluxSlider.value = data.flux;
      aerationSlider.value = data.aeration;
      mlssSlider.value = data.mlss;
      tempSlider.value = data.temperature;
      viscSlider.value = data.viscosity;
      updateUI();
    }
  } catch (e) {
    console.error(e);
  }
});

document.getElementById('snapshotBtn').addEventListener('click', async () => {
  try {
    const R = simState.resistances;
    const blocking = simState.blockingState;
    const particle = simState.particleState;
    await fetch('/api/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        time_sec: simState.time,
        flux: simState.flux,
        aeration: simState.aeration,
        mlss: simState.mlss,
        tmp: simState.tmp,
        r_membrane: R.membrane,
        r_cake: R.cake,
        r_pore_rev: R.poreRev,
        r_pore_irrev: R.poreIrrev,
        r_pore: R.poreRev + R.poreIrrev,
        r_total: R.total,
        c_bulk: simState.mlss,
        c_surface: simState.cSurface,
        cake_thickness: simState.cakeThickness,
        shear_force: simState.shearForce,
        blocking_complete: blocking.complete,
        blocking_standard: blocking.standard,
        blocking_intermediate: blocking.intermediate,
        particle_colloid_in_cake: particle.colloid.inCake,
        particle_floc_in_cake: particle.floc.inCake,
        particle_eps_in_cake: particle.eps.inCake,
        cleaning_active: simState.cleaning ? 1 : 0
      })
    });
  } catch (e) {
    console.error(e);
  }
});

document.getElementById('clearDataBtn').addEventListener('click', async () => {
  if (!confirm('确定清空所有历史数据？')) return;
  try {
    await fetch('/api/reset', { method: 'DELETE' });
  } catch (e) {
    console.error(e);
  }
});

// ---------- 初始化 ----------
initParticles();
updateUI();
updateAndDraw();

// ============================================================
//  新增功能：Chart.js 实时 TMP 曲线、污染热力图、
//  Web Worker 预测、清洗优化、化学品推荐
// ============================================================

// ---------- TMP 实时曲线图（Chart.js） ----------
let tmpChart = null;
function initTmpChart() {
  const ctx = document.getElementById('tmpChart');
  if (!ctx || typeof Chart === 'undefined') return;

  tmpChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'TMP (kPa)',
          data: [],
          borderColor: '#ff6b6b',
          backgroundColor: 'rgba(255, 107, 107, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.3,
          pointRadius: 0
        },
        {
          label: '总阻力 Rt',
          data: [],
          borderColor: '#6fb3ff',
          backgroundColor: 'transparent',
          borderWidth: 2,
          fill: false,
          tension: 0.3,
          pointRadius: 0,
          yAxisID: 'y1'
        },
        {
          label: '滤饼阻力 Rc',
          data: [],
          borderColor: '#ffd700',
          backgroundColor: 'transparent',
          borderWidth: 1.5,
          fill: false,
          tension: 0.3,
          pointRadius: 0,
          yAxisID: 'y1'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      interaction: { mode: 'nearest', intersect: false },
      plugins: {
        legend: {
          labels: {
            color: '#c0d8e8',
            font: { size: 11 },
            boxWidth: 12
          }
        },
        tooltip: {
          backgroundColor: 'rgba(0, 0, 0, 0.8)',
          titleColor: '#fff',
          bodyColor: '#e0e0e0',
          borderColor: '#6fb3ff',
          borderWidth: 1,
          padding: 10
        }
      },
      scales: {
        x: {
          ticks: { color: '#8ca8c0', maxTicksLimit: 8, font: { size: 10 } },
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          title: { display: true, text: '时间 (s)', color: '#8ca8c0', font: { size: 10 } }
        },
        y: {
          type: 'linear',
          position: 'left',
          min: 0,
          ticks: { color: '#ff6b6b', font: { size: 10 } },
          grid: { color: 'rgba(255, 255, 255, 0.08)' },
          title: { display: true, text: 'TMP (kPa)', color: '#ff6b6b', font: { size: 10 } }
        },
        y1: {
          type: 'linear',
          position: 'right',
          min: 0,
          ticks: { color: '#6fb3ff', font: { size: 10 } },
          grid: { display: false },
          title: { display: true, text: '阻力', color: '#6fb3ff', font: { size: 10 } }
        }
      }
    }
  });
}

let chartUpdateCounter = 0;
function updateTmpChart() {
  if (!tmpChart) return;
  chartUpdateCounter++;
  if (chartUpdateCounter % 3 !== 0) return;

  const R = simState.resistances;
  tmpChart.data.labels.push(simState.time.toFixed(0));
  tmpChart.data.datasets[0].data.push(simState.tmp);
  tmpChart.data.datasets[1].data.push(R.total);
  tmpChart.data.datasets[2].data.push(R.cake);

  const maxPoints = 120;
  if (tmpChart.data.labels.length > maxPoints) {
    tmpChart.data.labels.shift();
    tmpChart.data.datasets.forEach(d => d.data.shift());
  }
  tmpChart.update('none');
}

// ---------- 污染热力图（膜丝区域阻力分布） ----------
const HEATMAP_COLS = 12;
const HEATMAP_ROWS = 6;
const heatmapData = [];

function initHeatmapData() {
  for (let r = 0; r < HEATMAP_ROWS; r++) {
    heatmapData[r] = [];
    for (let c = 0; c < HEATMAP_COLS; c++) {
      heatmapData[r][c] = {
        resistance: 0.3,
        cakeDeposit: 0,
        poreBlock: 0
      };
    }
  }
}

function getHeatmapColor(resistance) {
  const normalized = Math.min(1, Math.max(0, (resistance - 0.3) / 3.5));
  if (normalized < 0.15) return '#006666';
  if (normalized < 0.3) return '#00cccc';
  if (normalized < 0.45) return '#99ff99';
  if (normalized < 0.6) return '#ffff99';
  if (normalized < 0.8) return '#ff9933';
  return '#ff3333';
}

function updateHeatmap() {
  if (!heatmapCtx || !simState.running) return;

  const R = simState.resistances;
  const centerCol = Math.floor(HEATMAP_COLS / 2);

  for (let r = 0; r < HEATMAP_ROWS; r++) {
    for (let c = 0; c < HEATMAP_COLS; c++) {
      const distFromCenter = Math.abs(c - centerCol) / centerCol;
      const randomFactor = 0.9 + Math.random() * 0.2;
      const decayFactor = 1 - distFromCenter * 0.3;
      const rowFactor = 1 - r / HEATMAP_ROWS * 0.4;

      const baseR = 0.3;
      const cakeContrib = R.cake * decayFactor * rowFactor * randomFactor;
      const poreContrib = (R.poreRev + R.poreIrrev) * decayFactor * (1 + distFromCenter * 0.3) * randomFactor;

      const cellR = baseR + cakeContrib * 0.7 + poreContrib * 0.5;
      heatmapData[r][c].resistance = cellR;
      heatmapData[r][c].cakeDeposit = cakeContrib;
      heatmapData[r][c].poreBlock = poreContrib;
    }
  }

  drawHeatmap();
}

function drawHeatmap() {
  if (!heatmapCtx) return;
  const w = heatmapCanvas.width;
  const h = heatmapCanvas.height;
  const cellW = w / HEATMAP_COLS;
  const cellH = h / HEATMAP_ROWS;

  heatmapCtx.clearRect(0, 0, w, h);

  for (let r = 0; r < HEATMAP_ROWS; r++) {
    for (let c = 0; c < HEATMAP_COLS; c++) {
      const cell = heatmapData[r][c];
      heatmapCtx.fillStyle = getHeatmapColor(cell.resistance);
      heatmapCtx.fillRect(c * cellW, r * cellH, cellW - 1, cellH - 1);

      if (simState.running && Math.random() < 0.02) {
        heatmapCtx.fillStyle = 'rgba(255, 255, 255, 0.4)';
        heatmapCtx.fillRect(c * cellW + cellW / 2 - 1, r * cellH + cellH / 2 - 1, 2, 2);
      }
    }
  }

  heatmapCtx.fillStyle = 'rgba(255, 255, 255, 0.7)';
  heatmapCtx.font = '10px "Segoe UI"';
  heatmapCtx.fillText('进水侧', 4, 14);
  heatmapCtx.fillText('产水侧', w - 50, 14);
  heatmapCtx.fillText('底部', w - 35, h - 4);
}

// ---------- Web Worker 预测 ----------
let predictionWorker = null;
let predictionReqId = 0;
const pendingPredictionRequests = new Map();

function getOrCreateWorker() {
  if (predictionWorker) return predictionWorker;

  try {
    predictionWorker = new Worker('prediction.worker.js');
    predictionWorker.onmessage = (e) => {
      const { type, id, result, error, progress } = e.data;
      if (type === 'progress') {
        const req = pendingPredictionRequests.get(id);
        if (req && req.onProgress) req.onProgress(progress);
        return;
      }

      const req = pendingPredictionRequests.get(id);
      if (!req) return;
      pendingPredictionRequests.delete(id);

      if (type === 'error') {
        req.reject(new Error(error || 'Prediction failed'));
      } else if (type === 'result') {
        req.resolve(result);
      }
    };
    predictionWorker.onerror = (e) => {
      console.error('Worker error:', e);
      pendingPredictionRequests.forEach(req => req.reject(new Error('Worker error')));
      pendingPredictionRequests.clear();
    };
    return predictionWorker;
  } catch (e) {
    console.error('Failed to create Worker:', e);
    return null;
  }
}

function runPrediction(params, predictSeconds, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = getOrCreateWorker();
    if (!worker) {
      reject(new Error('Web Worker 不可用'));
      return;
    }
    const id = ++predictionReqId;
    pendingPredictionRequests.set(id, { resolve, reject, onProgress });
    worker.postMessage({ type: 'predict', id, payload: { params, predictSeconds } });
  });
}

// ---------- 预测按钮处理 ----------
predictBtn.addEventListener('click', async () => {
  const duration = parseInt(predictDuration.value);
  const params = {
    flux: simState.flux,
    aeration: simState.aeration,
    mlss: simState.mlss,
    temperature: simState.temperature,
    viscosityCorr: simState.viscosityCorr
  };

  predictionResult.innerHTML = `
    <div class="loading">
      <div class="loading-spinner"></div>
      <span>正在预测未来 ${duration}s 的污染趋势...</span>
    </div>
  `;
  predictBtn.disabled = true;

  try {
    const result = await runPrediction(params, duration, (p) => {
      predictionResult.innerHTML = `
        <div class="loading">
          <div class="loading-spinner"></div>
          <span>预测进度: ${p}%...</span>
        </div>
      `;
    });

    const traj = result.trajectory;
    const finalTmp = traj[traj.length - 1].tmp;
    const finalRTotal = traj[traj.length - 1].rTotal;
    const fs = result.finalState;

    predictionResult.innerHTML = `
      <div class="prediction-card">
        <h4>预测 TMP （${duration}s 后）</h4>
        <div class="value">${finalTmp.toFixed(1)} kPa</div>
        <div class="sub">当前 ${simState.tmp.toFixed(1)} → 预计上升 ${(finalTmp - simState.tmp).toFixed(1)} kPa</div>
      </div>
      <div class="prediction-card">
        <h4>阻力分布预测</h4>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 12px;">
          <div>Rc 滤饼: <strong>${fs.resistances.cake.toFixed(3)}</strong></div>
          <div>Rp 可逆: <strong>${fs.resistances.poreRev.toFixed(3)}</strong></div>
          <div>Rp 不可逆: <strong>${fs.resistances.poreIrrev.toFixed(3)}</strong></div>
          <div>Rt 总计: <strong>${fs.resistances.total.toFixed(3)}</strong></div>
        </div>
      </div>
      <div class="prediction-card">
        <h4>粒径分布预测</h4>
        <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; font-size: 12px;">
          <div>胶体: <strong>${fs.particleState.colloid.inCake.toFixed(3)}</strong></div>
          <div>絮体: <strong>${fs.particleState.floc.inCake.toFixed(3)}</strong></div>
          <div>EPS: <strong>${fs.particleState.eps.inCake.toFixed(3)}</strong></div>
        </div>
      </div>
    `;
  } catch (err) {
    predictionResult.innerHTML = `<p style="color:#ff6b6b;font-size:13px;">预测失败: ${err.message}</p>`;
  } finally {
    predictBtn.disabled = false;
  }
});

// ---------- 清洗周期优化 ----------
optimizeCleanBtn.addEventListener('click', async () => {
  const threshold = parseInt(tmpThreshold.value);
  const params = {
    flux: simState.flux,
    aeration: simState.aeration,
    mlss: simState.mlss,
    temperature: simState.temperature,
    viscosityCorr: simState.viscosityCorr,
    tmp_threshold: threshold,
    max_seconds: 600
  };

  predictionResult.innerHTML = `
    <div class="loading">
      <div class="loading-spinner"></div>
      <span>正在计算最优清洗周期（TMP 阈值 ${threshold}kPa）...</span>
    </div>
  `;
  optimizeCleanBtn.disabled = true;

  try {
    const res = await fetch('/api/optimize-cleaning', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    const data = await res.json();

    if (!data.success) {
      throw new Error(data.error || '优化失败');
    }

    predictionResult.innerHTML = `
      <div class="prediction-card">
        <h4>推荐清洗周期</h4>
        <div class="value">${data.recommended_interval} s</div>
        <div class="sub">TMP 首次突破 ${threshold}kPa 预计在 ${data.first_cross_time || 'N/A'}s</div>
      </div>
      ${data.schedule ? `
      <div class="prediction-card">
        <h4>推荐清洗方案</h4>
        <div style="font-size:12px;line-height:1.8;">
          <div>• 反冲洗频率: <strong>${data.schedule.backwash_every}</strong></div>
          <div>• 化学清洗: <strong>${data.schedule.chemical_cleaning_every}</strong></div>
        </div>
      </div>` : ''}
      ${data.reason ? `<div class="prediction-card"><h4>说明</h4><div style="font-size:12px;">${data.reason}</div></div>` : ''}
    `;
  } catch (err) {
    predictionResult.innerHTML = `<p style="color:#ff6b6b;font-size:13px;">优化失败: ${err.message}</p>`;
  } finally {
    optimizeCleanBtn.disabled = false;
  }
});

// ---------- 化学品推荐 ----------
recommendChemBtn.addEventListener('click', async () => {
  const R = simState.resistances;
  const totalR = R.total;
  const analysis = {
    organic_ratio: Math.min(0.95, (R.cake * 0.7 + R.poreRev * 0.3) / totalR),
    inorganic_ratio: Math.min(0.8, (R.poreIrrev * 0.6 + R.poreRev * 0.2) / totalR),
    biofilm_ratio: Math.min(0.7, (R.cake * 0.3 + R.poreIrrev * 0.4) / totalR)
  };

  const body = {
    analysis,
    mlss: simState.mlss,
    r_cake: R.cake,
    r_pore_rev: R.poreRev,
    r_pore_irrev: R.poreIrrev,
    blocking_state: simState.blockingState,
    particle_state: {
      colloid: simState.particleState.colloid.inCake,
      floc: simState.particleState.floc.inCake,
      eps: simState.particleState.eps.inCake
    }
  };

  predictionResult.innerHTML = `
    <div class="loading">
      <div class="loading-spinner"></div>
      <span>正在分析污染类型并推荐清洗剂...</span>
    </div>
  `;
  recommendChemBtn.disabled = true;

  try {
    const res = await fetch('/api/recommend-chemicals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();

    if (!data.success) {
      throw new Error(data.error || '推荐失败');
    }

    recommendationPanel.style.display = 'block';
    recommendationContent.innerHTML = renderRecommendation(data);
    predictionResult.innerHTML = `
      <div class="prediction-card">
        <h4>污染诊断结果</h4>
        <div style="font-size:12px;line-height:1.8;">
          <div>• 主导污染: <strong style="color:#c77dff;">${formatFoulingType(data.diagnostics.dominant_fouling)}</strong></div>
          <div>• 滤饼贡献: <strong>${data.diagnostics.cake_contribution}</strong></div>
          <div>• 孔堵贡献: <strong>${data.diagnostics.blocking_contribution}</strong></div>
          <div>• 不可逆贡献: <strong>${data.diagnostics.irreversible_contribution}</strong></div>
        </div>
      </div>
    `;
  } catch (err) {
    predictionResult.innerHTML = `<p style="color:#ff6b6b;font-size:13px;">推荐失败: ${err.message}</p>`;
  } finally {
    recommendChemBtn.disabled = false;
  }
});

function formatFoulingType(type) {
  const map = { organic: '有机污染', inorganic: '无机结垢', biofilm: '生物膜污染', mixed: '复合污染' };
  return map[type] || type;
}

function renderRecommendation(data) {
  const primary = data.primary_recommendation;
  const syn = data.synergistic_recommendations;
  const protocol = data.cleaning_protocol;

  let html = `<div class="chem-card">
    <div class="chem-name">🏆 ${primary.name} <span style="float:right;color:#ffd700;">${primary.score}分</span></div>
    <div class="chem-type">${primary.type} · 目标: ${primary.target.join(', ')}</div>
    <div class="chem-details">
      <span>浓度: ${primary.concentration}</span>
      <span>pH: ${primary.ph}</span>
      <span>接触时间: ${primary.contact_time}</span>
      <span>类型: ${primary.type}</span>
    </div>
    <div style="font-size:11px;color:#8ca8c0;margin-top:6px;">${primary.notes}</div>
  </div>`;

  if (syn.length > 0) {
    html += `<h3>协同清洗方案</h3>`;
    syn.forEach(s => {
      html += `<div class="chem-card" style="opacity:0.85;">
        <div class="chem-name">${s.name} <span style="float:right;color:#ffd700;">${s.score}分</span></div>
        <div class="chem-type">${s.type}</div>
      </div>`;
    });
  }

  if (protocol) {
    html += `<h3>清洗方案流程（预计总时长 ${protocol.total_duration_min} min，TMP 恢复率 ${protocol.estimated_recovery_pct}）</h3>`;
    html += `<div class="protocol-steps">`;
    protocol.phases.forEach(p => {
      html += `<div class="protocol-step">
        <span class="step-order">${p.order}</span>
        <strong>${p.name}</strong>
        ${p.duration ? ` · ${p.duration}` : ''}
        ${p.concentration ? ` · 浓度 ${p.concentration}` : ''}
        ${p.ph ? ` · pH ${p.ph}` : ''}
        ${p.contact_time ? ` · 接触 ${p.contact_time}` : ''}
        <div style="margin-top:4px;color:#8ca8c0;font-size:11px;">${p.description}</div>
      </div>`;
    });
    html += `</div>`;
  }

  return html;
}

// ---------- 预测参数滑块 ----------
predictDuration.addEventListener('input', e => {
  predictDurationVal.textContent = e.target.value;
});

tmpThreshold.addEventListener('input', e => {
  tmpThresholdVal.textContent = e.target.value;
});

// ---------- 扩展主循环 ----------
const originalMainLoop = mainLoop;
mainLoop = function() {
  stepSimulation();
  updateAndDraw();
  updateUI();
  updateTmpChart();
  updateHeatmap();
  animationId = requestAnimationFrame(mainLoop);
};

// ---------- 启动 ----------
initHeatmapData();
initTmpChart();
mainLoop();
