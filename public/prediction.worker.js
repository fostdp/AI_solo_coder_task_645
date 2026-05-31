// ============================================================
// MBR 污染预测 Web Worker
// 独立线程运行，不阻塞 UI，支持批量预测和参数扫描
// ============================================================

const R_MEMBRANE = 0.3;
const VISCOSITY_20 = 1.002;
const TMP_SCALE = 0.5;
const R_PORE_IRREV_MAX = 2.5;
const REV_PORE_MAX = R_MEMBRANE * 1.5;

const PARTICLE_SIZES = {
  colloid: { d: 0.02, dep_prob: 0.3, reatt_prob: 0.015 },
  floc:    { d: 0.08, dep_prob: 0.7, reatt_prob: 0.005 },
  eps:     { d: 0.01, dep_prob: 0.15, reatt_prob: 0.04 }
};
const PARTICLE_FRACTIONS = { colloid: 0.25, floc: 0.55, eps: 0.20 };

const CRIT_SHEAR_COEFF = 0.8;
const EROSION_COEFF = 0.00005;
const CAKE_FLUX_COEFF = 150;
const DEPOSITION_MULTIPLIER = 25;
const ALPHA_MULTIPLIER = 0.05;

const BLOCKING_MODEL_WEIGHTS = { complete: 0.15, standard: 0.55, intermediate: 0.30 };
const IRREV_RATE_COEFF = 0.00002;

// ---------- 模型函数 ----------
function viscosityAtTemp(T) { return VISCOSITY_20 * Math.exp(-0.023 * (T - 20)); }
function massTransferCoeff(a) { return 1.5 * Math.pow(a, 0.4) + 0.3; }
function specificCakeResistance(mlss) { return 6.0 * Math.pow(mlss / 8000, 0.8); }
function shearForce(a, ds = 0.01) { return 8.0 * Math.pow(a, 0.7) + 0.5 * a / (ds * ds); }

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
  return {
    complete: completeBlocking(J, Cs, Cb, dt, Rc),
    standard: standardBlocking(J, Cs, Cb, Rp_prev, dt),
    intermediate: intermediateBlocking(J, Cs, Cb, dt),
    get total() { return this.complete + this.standard + this.intermediate; }
  };
}

function irreversiblePoreBlockingRate(J, Cs, Cb, dt) {
  const J_norm = J / 20;
  const Cs_norm = Cs / Cb;
  return IRREV_RATE_COEFF * Math.pow(J_norm, 2.5) * Cs_norm * dt;
}

// ---------- 模拟状态 ----------
function createSim(params) {
  return {
    running: true, time: 0, dt: 0.05,
    flux: params.flux, aeration: params.aeration,
    mlss: params.mlss || 8000, temperature: params.temperature || 20,
    viscosityCorr: params.viscosityCorr || 1.0,
    resistances: { membrane: R_MEMBRANE, cake: 0, poreRev: 0, poreIrrev: 0,
      get total() { return this.membrane + this.cake + this.poreRev + this.poreIrrev; }
    },
    cakeThickness: 0, cSurface: params.mlss || 8000, tmp: 0, shearForce: 0,
    depositedMass: 0, poreBlockingRev: 0,
    particleState: {
      colloid: { deposited: 0, inCake: 0 },
      floc:    { deposited: 0, inCake: 0 },
      eps:     { deposited: 0, inCake: 0 }
    },
    blockingState: { complete: 0, standard: 0, intermediate: 0 },
    cleaning: false, cleaningType: null, cleaningTimer: 0, cleaningDuration: 0
  };
}

function stepSim(s) {
  if (!s.running) return;
  const { dt } = s;
  const J = s.flux;
  const mu = viscosityAtTemp(s.temperature) * s.viscosityCorr;
  const k = massTransferCoeff(s.aeration);
  const cb = s.mlss;
  const tau = shearForce(s.aeration);
  s.shearForce = tau;
  s.cSurface = cb * Math.exp(Math.min(J / (k * 60), 3.0));

  if (s.cleaning) {
    s.cleaningTimer += dt;
    const R = s.resistances;
    if (s.cleaningType === 'chemical') {
      R.cake *= Math.max(0, 1 - 0.04 * dt * 6);
      R.poreRev *= Math.max(0, 1 - 0.02 * dt * 6);
      R.poreIrrev *= Math.max(0, 1 - 0.008 * dt * 6);
      s.cakeThickness *= Math.max(0, 1 - 0.04 * dt * 6);
      s.depositedMass *= Math.max(0, 1 - 0.04 * dt * 6);
      s.poreBlockingRev *= Math.max(0, 1 - 0.02 * dt * 6);
      Object.keys(s.particleState).forEach(key => {
        s.particleState[key].deposited *= Math.max(0, 1 - 0.03 * dt * 6);
        s.particleState[key].inCake *= Math.max(0, 1 - 0.04 * dt * 6);
      });
    } else {
      R.cake *= Math.max(0, 1 - 0.10 * dt * 6);
      R.poreRev *= Math.max(0, 1 - 0.005 * dt * 6);
      s.cakeThickness *= Math.max(0, 1 - 0.10 * dt * 6);
      s.depositedMass *= Math.max(0, 1 - 0.10 * dt * 6);
      s.poreBlockingRev *= Math.max(0, 1 - 0.005 * dt * 6);
      Object.keys(s.particleState).forEach(key => {
        s.particleState[key].inCake *= Math.max(0, 1 - 0.08 * dt * 6);
      });
    }
    if (s.cleaningTimer >= s.cleaningDuration) {
      s.cleaning = false; s.cleaningType = null; s.cleaningTimer = 0;
    }
  } else {
    const critShear = CRIT_SHEAR_COEFF + 0.001 * (s.cSurface - cb);
    const shearExcess = Math.max(0, tau - critShear);
    const erosion = shearExcess * EROSION_COEFF;
    const cakeFlux = J * (s.cSurface - cb) / (cb * CAKE_FLUX_COEFF);
    const netDep = Math.max(0, cakeFlux - erosion);
    s.depositedMass += netDep * dt * DEPOSITION_MULTIPLIER;

    const alpha = specificCakeResistance(s.mlss);
    const R = s.resistances;
    R.cake = alpha * s.depositedMass * ALPHA_MULTIPLIER;

    Object.keys(PARTICLE_SIZES).forEach(key => {
      const fraction = PARTICLE_FRACTIONS[key];
      const dep = particleDepositionRate(J, s.cSurface, cb, key) * fraction * netDep * dt * 10;
      const ero = particleErosionRate(tau, critShear, key) * fraction * s.particleState[key].inCake * dt * 2;
      s.particleState[key].inCake += Math.max(-s.particleState[key].inCake, dep - ero);
    });

    s.cakeThickness = Math.min(200, 8 * R.cake);

    const blocking = poreBlockingModel(J, s.cSurface, cb, R.poreRev, dt, R.cake);
    s.blockingState.complete += blocking.complete;
    s.blockingState.standard += blocking.standard;
    s.blockingState.intermediate += blocking.intermediate;
    s.poreBlockingRev += blocking.total * 0.6;
    R.poreRev = Math.min(REV_PORE_MAX, s.poreBlockingRev);

    const irrevRate = irreversiblePoreBlockingRate(J, s.cSurface, cb, dt);
    R.poreIrrev = Math.min(R_PORE_IRREV_MAX, R.poreIrrev + irrevRate);
  }

  s.tmp = J * mu * s.resistances.total * TMP_SCALE;
  s.time += dt;
}

// ---------- 预测计算 ----------
function predictTMP(params, predictSeconds, progressCb) {
  const s = createSim(params);
  const steps = Math.ceil(predictSeconds / s.dt);
  const sampleInterval = Math.max(1, Math.floor(steps / 200));
  const trajectory = [];
  const sendProgress = typeof progressCb === 'function';

  for (let i = 0; i < steps; i++) {
    stepSim(s);
    if (i % sampleInterval === 0 || i === steps - 1) {
      trajectory.push({
        t: s.time,
        tmp: s.tmp,
        rCake: s.resistances.cake,
        rPoreRev: s.resistances.poreRev,
        rPoreIrrev: s.resistances.poreIrrev,
        rTotal: s.resistances.total
      });
    }
    if (sendProgress && i % Math.floor(steps / 20) === 0) {
      progressCb(Math.round((i / steps) * 100));
    }
  }

  return {
    trajectory,
    finalState: {
      tmp: s.tmp,
      resistances: {
        cake: s.resistances.cake,
        poreRev: s.resistances.poreRev,
        poreIrrev: s.resistances.poreIrrev,
        total: s.resistances.total
      },
      blockingState: { ...s.blockingState },
      particleState: {
        colloid: { ...s.particleState.colloid },
        floc:    { ...s.particleState.floc },
        eps:     { ...s.particleState.eps }
      }
    }
  };
}

// ---------- 参数扫描 ----------
function parameterSweep(baseParams, paramName, values, predictSeconds) {
  return values.map(val => {
    const params = { ...baseParams, [paramName]: val };
    const result = predictTMP(params, predictSeconds);
    return {
      paramValue: val,
      finalTMP: result.finalState.tmp,
      finalRTotal: result.finalState.resistances.total,
      trajectory: result.trajectory
    };
  });
}

// ---------- 清洗周期优化 ----------
function optimizeCleaningInterval(params, tmpThreshold = 40, maxSeconds = 600) {
  const s = createSim(params);
  const steps = Math.ceil(maxSeconds / s.dt);
  let firstCrossTime = null;
  let tmpAtFirstCross = 0;
  let tmpBeforeClean = 0;
  let timeToThreshold = 0;

  for (let i = 0; i < steps; i++) {
    stepSim(s);
    if (firstCrossTime === null && s.tmp >= tmpThreshold) {
      firstCrossTime = s.time;
      tmpAtFirstCross = s.tmp;
      break;
    }
  }

  if (firstCrossTime === null) {
    return {
      recommendedInterval: maxSeconds,
      firstCrossTime: null,
      reason: `TMP 在 ${maxSeconds}s 内未达到 ${tmpThreshold}kPa`
    };
  }

  timeToThreshold = firstCrossTime;
  tmpBeforeClean = tmpAtFirstCross;

  const safetyFactor = 0.85;
  const recommended = Math.floor(timeToThreshold * safetyFactor);

  return {
    recommendedInterval: recommended,
    firstCrossTime: Math.round(firstCrossTime),
    tmpAtFirstCross: tmpAtFirstCross.toFixed(1),
    safetyFactor,
    timeToThreshold: Math.round(timeToThreshold),
    tmpAtEnd: s.tmp.toFixed(1)
  };
}

// ---------- Worker 消息处理 ----------
self.onmessage = function(e) {
  const { type, id, payload } = e.data;
  try {
    switch (type) {
      case 'predict': {
        const result = predictTMP(
          payload.params,
          payload.predictSeconds,
          (progress) => self.postMessage({ type: 'progress', id, progress })
        );
        self.postMessage({ type: 'result', id, result });
        break;
      }
      case 'sweep': {
        const results = parameterSweep(
          payload.baseParams,
          payload.paramName,
          payload.values,
          payload.predictSeconds
        );
        self.postMessage({ type: 'result', id, result: results });
        break;
      }
      case 'optimizeCleaning': {
        const result = optimizeCleaningInterval(
          payload.params,
          payload.tmpThreshold,
          payload.maxSeconds
        );
        self.postMessage({ type: 'result', id, result });
        break;
      }
      case 'ping': {
        self.postMessage({ type: 'pong', id });
        break;
      }
      default:
        self.postMessage({ type: 'error', id, error: `未知消息类型: ${type}` });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id, error: err.message });
  }
};

self.postMessage({ type: 'ready' });
