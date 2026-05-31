const express = require('express');
const path = require('path');
const fs = require('fs');
const initSqlJs = require('sql.js');

const app = express();
const PORT = process.env.PORT || 3001;
const DB_FILE = path.join(__dirname, 'mbr.db');

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

let db;

async function initDB() {
  const SQL = await initSqlJs();
  let dbData = null;
  if (fs.existsSync(DB_FILE)) {
    dbData = fs.readFileSync(DB_FILE);
  }
  db = new SQL.Database(dbData);

  db.run(`CREATE TABLE IF NOT EXISTS params (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flux REAL NOT NULL,
    aeration REAL NOT NULL,
    mlss REAL NOT NULL,
    temperature REAL NOT NULL,
    viscosity REAL NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_sec REAL NOT NULL,
    flux REAL NOT NULL,
    aeration REAL NOT NULL,
    mlss REAL NOT NULL,
    tmp REAL NOT NULL,
    r_membrane REAL DEFAULT 0.3,
    r_cake REAL NOT NULL,
    r_pore_rev REAL DEFAULT 0,
    r_pore_irrev REAL DEFAULT 0,
    r_pore REAL DEFAULT 0,
    r_total REAL NOT NULL,
    c_bulk REAL NOT NULL,
    c_surface REAL NOT NULL,
    cake_thickness REAL NOT NULL,
    shear_force REAL DEFAULT 0,
    blocking_complete REAL DEFAULT 0,
    blocking_standard REAL DEFAULT 0,
    blocking_intermediate REAL DEFAULT 0,
    particle_colloid_in_cake REAL DEFAULT 0,
    particle_floc_in_cake REAL DEFAULT 0,
    particle_eps_in_cake REAL DEFAULT 0,
    cleaning_active INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS cleanings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_sec REAL NOT NULL,
    type TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    recovery_pct REAL NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);

  saveDB();
  console.log('Database initialized');
}

function saveDB() {
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_FILE, buffer);
}

app.post('/api/params', (req, res) => {
  const { flux, aeration, mlss, temperature, viscosity } = req.body;
  if (flux == null || aeration == null || mlss == null || temperature == null || viscosity == null) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  db.run(
    'INSERT INTO params (flux, aeration, mlss, temperature, viscosity) VALUES (?, ?, ?, ?, ?)',
    [flux, aeration, mlss, temperature, viscosity]
  );
  saveDB();
  res.json({ success: true, message: 'Parameters saved' });
});

app.get('/api/params/latest', (req, res) => {
  const row = db.exec('SELECT * FROM params ORDER BY id DESC LIMIT 1');
  if (row.length === 0) {
    return res.json({ flux: 20, aeration: 0.5, mlss: 8000, temperature: 20, viscosity: 1.0 });
  }
  const r = row[0].values[0];
  res.json({
    id: r[0],
    flux: r[1],
    aeration: r[2],
    mlss: r[3],
    temperature: r[4],
    viscosity: r[5],
    created_at: r[6]
  });
});

app.get('/api/params', (req, res) => {
  const rows = db.exec('SELECT * FROM params ORDER BY id DESC LIMIT 50');
  if (rows.length === 0) {
    return res.json([]);
  }
  const data = rows[0].values.map(r => ({
    id: r[0],
    flux: r[1],
    aeration: r[2],
    mlss: r[3],
    temperature: r[4],
    viscosity: r[5],
    created_at: r[6]
  }));
  res.json(data);
});

app.post('/api/snapshot', (req, res) => {
  const s = req.body;
  const required = ['time_sec', 'flux', 'aeration', 'mlss', 'tmp', 'r_cake', 'r_pore_rev', 'r_pore_irrev', 'r_total', 'c_bulk', 'c_surface', 'cake_thickness'];
  for (const field of required) {
    if (s[field] == null) {
      return res.status(400).json({ error: `Missing field: ${field}` });
    }
  }
  db.run(
    `INSERT INTO snapshots (
      time_sec, flux, aeration, mlss, tmp, r_membrane, r_cake, r_pore_rev, r_pore_irrev, r_pore, r_total,
      c_bulk, c_surface, cake_thickness, shear_force,
      blocking_complete, blocking_standard, blocking_intermediate,
      particle_colloid_in_cake, particle_floc_in_cake, particle_eps_in_cake,
      cleaning_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      s.time_sec, s.flux, s.aeration, s.mlss, s.tmp,
      s.r_membrane || 0.3, s.r_cake, s.r_pore_rev || 0, s.r_pore_irrev || 0,
      s.r_pore != null ? s.r_pore : (s.r_pore_rev || 0) + (s.r_pore_irrev || 0),
      s.r_total, s.c_bulk, s.c_surface, s.cake_thickness, s.shear_force || 0,
      s.blocking_complete || 0, s.blocking_standard || 0, s.blocking_intermediate || 0,
      s.particle_colloid_in_cake || 0, s.particle_floc_in_cake || 0, s.particle_eps_in_cake || 0,
      s.cleaning_active ? 1 : 0
    ]
  );
  saveDB();
  res.json({ success: true, message: 'Snapshot saved' });
});

app.get('/api/snapshots', (req, res) => {
  const limit = parseInt(req.query.limit) || 1000;
  const rows = db.exec(`SELECT * FROM snapshots ORDER BY id DESC LIMIT ${limit}`);
  if (rows.length === 0) {
    return res.json([]);
  }
  const data = rows[0].values.map(r => ({
    id: r[0],
    time_sec: r[1],
    flux: r[2],
    aeration: r[3],
    mlss: r[4],
    tmp: r[5],
    r_membrane: r[6] != null ? r[6] : 0.3,
    r_cake: r[7],
    r_pore_rev: r[8] != null ? r[8] : 0,
    r_pore_irrev: r[9] != null ? r[9] : 0,
    r_pore: r[10] != null ? r[10] : (r[8] || 0) + (r[9] || 0),
    r_total: r[11],
    c_bulk: r[12],
    c_surface: r[13],
    cake_thickness: r[14],
    shear_force: r[15] != null ? r[15] : 0,
    blocking_complete: r[16] != null ? r[16] : 0,
    blocking_standard: r[17] != null ? r[17] : 0,
    blocking_intermediate: r[18] != null ? r[18] : 0,
    particle_colloid_in_cake: r[19] != null ? r[19] : 0,
    particle_floc_in_cake: r[20] != null ? r[20] : 0,
    particle_eps_in_cake: r[21] != null ? r[21] : 0,
    cleaning_active: r[22] === 1,
    created_at: r[23]
  }));
  res.json(data);
});

app.post('/api/cleaning', (req, res) => {
  const { time_sec, type, duration_sec, recovery_pct } = req.body;
  if (time_sec == null || !type || duration_sec == null || recovery_pct == null) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  db.run(
    'INSERT INTO cleanings (time_sec, type, duration_sec, recovery_pct) VALUES (?, ?, ?, ?)',
    [time_sec, type, duration_sec, recovery_pct]
  );
  saveDB();
  res.json({ success: true, message: 'Cleaning event saved' });
});

app.get('/api/cleanings', (req, res) => {
  const rows = db.exec('SELECT * FROM cleanings ORDER BY id DESC LIMIT 100');
  if (rows.length === 0) {
    return res.json([]);
  }
  const data = rows[0].values.map(r => ({
    id: r[0],
    time_sec: r[1],
    type: r[2],
    duration_sec: r[3],
    recovery_pct: r[4],
    created_at: r[5]
  }));
  res.json(data);
});

app.delete('/api/reset', (req, res) => {
  db.run('DELETE FROM snapshots');
  db.run('DELETE FROM cleanings');
  saveDB();
  res.json({ success: true, message: 'Data reset' });
});

// ============================================================
//  清洗周期优化 API
//  基于污染预测计算最优清洗间隔
// ============================================================
const R_MEMBRANE = 0.3;
const VISCOSITY_20 = 1.002;
const TMP_SCALE = 0.5;
const R_PORE_IRREV_MAX = 2.5;
const REV_PORE_MAX = R_MEMBRANE * 1.5;

const PARTICLE_SIZES = {
  colloid: { dep_prob: 0.3, reatt_prob: 0.015 },
  floc:    { dep_prob: 0.7, reatt_prob: 0.005 },
  eps:     { dep_prob: 0.15, reatt_prob: 0.04 }
};
const PARTICLE_FRACTIONS = { colloid: 0.25, floc: 0.55, eps: 0.20 };
const CRIT_SHEAR_COEFF = 0.8;
const EROSION_COEFF = 0.00005;
const CAKE_FLUX_COEFF = 150;
const DEPOSITION_MULTIPLIER = 25;
const ALPHA_MULTIPLIER = 0.05;
const BLOCKING_MODEL_WEIGHTS = { complete: 0.15, standard: 0.55, intermediate: 0.30 };
const IRREV_RATE_COEFF = 0.00002;

function viscosityAtTemp(T) { return VISCOSITY_20 * Math.exp(-0.023 * (T - 20)); }
function massTransferCoeff(a) { return 1.5 * Math.pow(a, 0.4) + 0.3; }
function specificCakeResistance(mlss) { return 6.0 * Math.pow(mlss / 8000, 0.8); }
function shearForce(a) { return 8.0 * Math.pow(a, 0.7) + 0.5 * a / (0.01 * 0.01); }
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
function irreversiblePoreBlockingRate(J, Cs, Cb, dt) {
  const J_norm = J / 20;
  const Cs_norm = Cs / Cb;
  return IRREV_RATE_COEFF * Math.pow(J_norm, 2.5) * Cs_norm * dt;
}

function runPrediction(params, maxSeconds, stopOnThreshold) {
  const s = {
    running: true, time: 0, dt: 0.05,
    flux: params.flux, aeration: params.aeration,
    mlss: params.mlss || 8000, temperature: params.temperature || 20,
    viscosityCorr: params.viscosityCorr || 1.0,
    R: { membrane: R_MEMBRANE, cake: 0, poreRev: 0, poreIrrev: 0,
      get total() { return this.membrane + this.cake + this.poreRev + this.poreIrrev; }
    },
    cSurface: params.mlss || 8000, tmp: 0, shearForce: 0,
    depositedMass: 0, poreBlockingRev: 0,
    blockingState: { complete: 0, standard: 0, intermediate: 0 },
    particleState: { colloid: 0, floc: 0, eps: 0 }
  };

  const steps = Math.ceil(maxSeconds / s.dt);
  const trajectory = [];
  const sampleInterval = Math.max(1, Math.floor(steps / 200));
  let thresholdTime = null;

  for (let i = 0; i < steps; i++) {
    const { dt } = s;
    const J = s.flux;
    const mu = viscosityAtTemp(s.temperature) * s.viscosityCorr;
    const k = massTransferCoeff(s.aeration);
    const cb = s.mlss;
    const tau = shearForce(s.aeration);
    s.shearForce = tau;
    s.cSurface = cb * Math.exp(Math.min(J / (k * 60), 3.0));

    const critShear = CRIT_SHEAR_COEFF + 0.001 * (s.cSurface - cb);
    const shearExcess = Math.max(0, tau - critShear);
    const erosion = shearExcess * EROSION_COEFF;
    const cakeFlux = J * (s.cSurface - cb) / (cb * CAKE_FLUX_COEFF);
    const netDep = Math.max(0, cakeFlux - erosion);
    s.depositedMass += netDep * dt * DEPOSITION_MULTIPLIER;

    const alpha = specificCakeResistance(s.mlss);
    s.R.cake = alpha * s.depositedMass * ALPHA_MULTIPLIER;

    Object.keys(PARTICLE_SIZES).forEach(key => {
      const fraction = PARTICLE_FRACTIONS[key];
      const dep = particleDepositionRate(J, s.cSurface, cb, key) * fraction * netDep * dt * 10;
      const ero = particleErosionRate(tau, critShear, key) * fraction * s.particleState[key] * dt * 2;
      s.particleState[key] += Math.max(-s.particleState[key], dep - ero);
    });

    const cb_block = completeBlocking(J, s.cSurface, cb, dt, s.R.cake);
    const sb = standardBlocking(J, s.cSurface, cb, s.R.poreRev, dt);
    const ib = intermediateBlocking(J, s.cSurface, cb, dt);
    s.blockingState.complete += cb_block;
    s.blockingState.standard += sb;
    s.blockingState.intermediate += ib;
    s.poreBlockingRev += (cb_block + sb + ib) * 0.6;
    s.R.poreRev = Math.min(REV_PORE_MAX, s.poreBlockingRev);

    const irrevRate = irreversiblePoreBlockingRate(J, s.cSurface, cb, dt);
    s.R.poreIrrev = Math.min(R_PORE_IRREV_MAX, s.R.poreIrrev + irrevRate);

    s.tmp = J * mu * s.R.total * TMP_SCALE;
    s.time += dt;

    if (i % sampleInterval === 0 || i === steps - 1) {
      trajectory.push({ t: s.time, tmp: s.tmp, rTotal: s.R.total });
    }

    if (stopOnThreshold && thresholdTime === null && s.tmp >= stopOnThreshold) {
      thresholdTime = s.time;
      break;
    }
  }

  return {
    trajectory,
    finalTMP: s.tmp,
    finalR: { ...s.R, total: s.R.total },
    blockingState: { ...s.blockingState },
    particleState: { ...s.particleState },
    thresholdTime
  };
}

app.post('/api/optimize-cleaning', (req, res) => {
  const { flux, aeration, mlss, temperature, viscosityCorr, tmp_threshold = 40, max_seconds = 600 } = req.body;
  if (flux == null || aeration == null || mlss == null) {
    return res.status(400).json({ error: '缺少必要参数: flux, aeration, mlss' });
  }

  const params = { flux, aeration, mlss, temperature: temperature || 20, viscosityCorr: viscosityCorr || 1.0 };
  const result = runPrediction(params, max_seconds, tmp_threshold);

  if (result.thresholdTime === null) {
    return res.json({
      success: true,
      recommended_interval: max_seconds,
      first_cross_time: null,
      final_tmp: result.finalTMP.toFixed(2),
      reason: `TMP 在 ${max_seconds}s 内未达到 ${tmp_threshold}kPa`,
      trajectory: result.trajectory
    });
  }

  const safetyFactor = 0.85;
  const recommended = Math.max(1, Math.floor(result.thresholdTime * safetyFactor));
  const bwFrequency = Math.max(1, Math.ceil(recommended / 30));
  const chemInterval = Math.max(recommended * 4, Math.ceil(recommended * 8));

  res.json({
    success: true,
    recommended_interval: recommended,
    first_cross_time: Math.round(result.thresholdTime),
    tmp_at_cross: result.finalTMP.toFixed(2),
    safety_factor: safetyFactor,
    tmp_threshold,
    schedule: {
      backwash_every: `${bwFrequency * 30}s（每次 3-5s）`,
      chemical_cleaning_every: `${chemInterval}s（每次 8-12min）`
    },
    trajectory: result.trajectory,
    final_state: {
      r_cake: result.finalR.cake.toFixed(4),
      r_pore_rev: result.finalR.poreRev.toFixed(4),
      r_pore_irrev: result.finalR.poreIrrev.toFixed(4)
    }
  });
});

// ============================================================
//  化学品推荐 API
//  基于污染类型分析推荐清洗剂和剂量
// ============================================================
const CHEMICAL_DATABASE = {
  naclo: {
    name: '次氯酸钠 NaClO',
    type: '氧化剂',
    target: ['EPS', '胶体', '有机物'],
    concentration: '500-2000 mg/L',
    contact_time: '30-120 min',
    ph: '7-9',
    notes: '适用于微生物污染和有机污染，价廉但需注意余氯',
    effectiveness: { organic: 0.85, biofilm: 0.90, inorganic: 0.30 }
  },
  citric: {
    name: '柠檬酸',
    type: '有机酸',
    target: ['无机盐垢', '金属氧化物'],
    concentration: '1-3%',
    contact_time: '60-180 min',
    ph: '2-3',
    notes: '对 Ca、Mg 结垢效果好，环境友好',
    effectiveness: { organic: 0.20, biofilm: 0.15, inorganic: 0.90 }
  },
  hcl: {
    name: '盐酸 HCl',
    type: '无机酸',
    target: ['碳酸钙垢', '金属氢氧化物'],
    concentration: '0.5-2%',
    contact_time: '30-90 min',
    ph: '<2',
    notes: '效果强但腐蚀性高，需注意材质兼容',
    effectiveness: { organic: 0.10, biofilm: 0.10, inorganic: 0.95 }
  },
  naoh: {
    name: '氢氧化钠 NaOH',
    type: '强碱',
    target: ['蛋白质', '多糖', '油脂'],
    concentration: '0.1-1%',
    contact_time: '60-120 min',
    ph: '11-13',
    notes: '水解有机物，对蛋白质类污染效果好',
    effectiveness: { organic: 0.80, biofilm: 0.75, inorganic: 0.10 }
  },
  sds: {
    name: '十二烷基硫酸钠 SDS',
    type: '表面活性剂',
    target: ['疏水性污染物', '蛋白结合物'],
    concentration: '0.1-0.5%',
    contact_time: '30-60 min',
    ph: '7-10',
    notes: '降低表面张力，协同增强其他清洗剂效果',
    effectiveness: { organic: 0.70, biofilm: 0.50, inorganic: 0.05 }
  },
  edta: {
    name: 'EDTA',
    type: '螯合剂',
    target: ['金属离子络合物', '复合结垢'],
    concentration: '0.2-1%',
    contact_time: '60-180 min',
    ph: '8-10',
    notes: '络合重金属，常用于复合污染协同清洗',
    effectiveness: { organic: 0.40, biofilm: 0.30, inorganic: 0.75 }
  }
};

app.post('/api/recommend-chemicals', (req, res) => {
  const { analysis, mlss, r_cake, r_pore_rev, r_pore_irrev, blocking_state, particle_state, operating_conditions } = req.body;

  if (!analysis || typeof analysis !== 'object') {
    return res.status(400).json({ error: '缺少污染分析数据 analysis' });
  }

  const organicRatio = analysis.organic_ratio || 0.5;
  const inorganicRatio = analysis.inorganic_ratio || 0.3;
  const biofilmRatio = analysis.biofilm_ratio || 0.2;
  const dominantType = organicRatio > 0.5 ? 'organic' :
                       inorganicRatio > 0.5 ? 'inorganic' :
                       biofilmRatio > 0.3 ? 'biofilm' : 'mixed';

  const recommendations = Object.entries(CHEMICAL_DATABASE).map(([key, chem]) => {
    const score = (
      chem.effectiveness.organic * organicRatio +
      chem.effectiveness.inorganic * inorganicRatio +
      chem.effectiveness.biofilm * biofilmRatio
    );
    return { id: key, ...chem, score: Number((score * 100).toFixed(1)) };
  }).sort((a, b) => b.score - a.score);

  const topPrimary = recommendations[0];
  const synergistic = recommendations
    .filter(c => c.id !== topPrimary.id)
    .slice(0, 2)
    .map(c => ({ id: c.id, name: c.name, type: c.type, score: c.score }));

  const protocol = generateCleaningProtocol(topPrimary, synergistic, r_pore_irrev);

  const diagnostics = {
    dominant_fouling: dominantType,
    cake_contribution: r_cake ? (r_cake / (R_MEMBRANE + r_cake + r_pore_rev + r_pore_irrev) * 100).toFixed(1) + '%' : '未知',
    blocking_contribution: r_pore_rev ? (r_pore_rev / (R_MEMBRANE + r_cake + r_pore_rev + r_pore_irrev) * 100).toFixed(1) + '%' : '未知',
    irreversible_contribution: r_pore_irrev ? (r_pore_irrev / (R_MEMBRANE + r_cake + r_pore_rev + r_pore_irrev) * 100).toFixed(1) + '%' : '未知'
  };

  if (blocking_state) {
    const totalBlocking = blocking_state.complete + blocking_state.standard + blocking_state.intermediate;
    if (totalBlocking > 0) {
      diagnostics.blocking_mechanism = {
        complete: (blocking_state.complete / totalBlocking * 100).toFixed(1) + '%',
        standard: (blocking_state.standard / totalBlocking * 100).toFixed(1) + '%',
        intermediate: (blocking_state.intermediate / totalBlocking * 100).toFixed(1) + '%'
      };
    }
  }

  if (particle_state) {
    diagnostics.particle_distribution = {
      colloid: particle_state.colloid || 0,
      floc: particle_state.floc || 0,
      eps: particle_state.eps || 0
    };
  }

  res.json({
    success: true,
    diagnostics,
    primary_recommendation: topPrimary,
    synergistic_recommendations: synergistic,
    cleaning_protocol: protocol,
    all_chemicals: recommendations
  });
});

function generateCleaningProtocol(primary, synergistic, rPoreIrrev) {
  const hasIrreversible = rPoreIrrev > 0.1;
  const phases = [];

  phases.push({
    order: 1,
    name: '预处理冲洗',
    duration: '5-10 min',
    description: '用产水或去离子水反冲洗，去除松散滤饼'
  });

  phases.push({
    order: 2,
    name: `主清洗（${primary.name}）`,
    chemical: primary.name,
    type: primary.type,
    concentration: primary.concentration,
    ph: primary.ph,
    contact_time: primary.contact_time,
    flow_rate: hasIrreversible ? '低流量循环浸泡为主' : '循环+浸泡结合',
    temperature: '25-35°C',
    description: primary.notes
  });

  if (synergistic.length > 0) {
    phases.push({
      order: 3,
      name: `协同清洗（${synergistic[0].name}）`,
      chemical: synergistic[0].name,
      type: synergistic[0].type,
      concentration: CHEMICAL_DATABASE[synergistic[0].id].concentration,
      ph: CHEMICAL_DATABASE[synergistic[0].id].ph,
      contact_time: CHEMICAL_DATABASE[synergistic[0].id].contact_time,
      description: '针对次级污染类型进行补充清洗'
    });
  }

  phases.push({
    order: 4,
    name: '冲洗与中和',
    duration: '15-30 min',
    description: '用去离子水冲洗至中性 pH，检查 TMP 恢复率'
  });

  return {
    total_duration_min: '90-240',
    estimated_recovery_pct: hasIrreversible ? '85-92%' : '92-98%',
    phases
  };
}

initDB().then(() => {
  app.listen(PORT, () => {
    console.log(`MBR Fouling Simulator running at http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('Failed to initialize database:', err);
});
