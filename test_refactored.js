// ============================================================
// MBR 污染模型单元测试 - 重构后统一动力学框架
// 验证：粒子输运-沉积-脱落、粒径堵塞模型、结构化阻力
// ============================================================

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
    resistances: {
      membrane: R_MEMBRANE, cake: 0, poreRev: 0, poreIrrev: 0,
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

function runFor(s, seconds) {
  const steps = Math.ceil(seconds / s.dt);
  for (let i = 0; i < steps; i++) stepSim(s);
  return s;
}

// ---------- 测试框架 ----------
let passed = 0, failed = 0;
const failures = [];

function assert(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✓ PASS  ${name}`); }
  else {
    failed++;
    failures.push({ name, detail });
    console.log(`  ✗ FAIL  ${name}  — ${detail || ''}`);
  }
}

function section(title) { console.log(`\n${'='.repeat(60)}\n  ${title}\n${'='.repeat(60)}`); }

// ---------- 测试 1：结构化阻力框架 ----------
section('测试 1：结构化阻力存储框架');

console.log('\n  [1.1] 阻力对象结构完整性');
{
  const s = createSim({ flux: 20, aeration: 0.5 });
  assert('包含 membrane 字段', s.resistances.membrane === R_MEMBRANE, `Rm=${s.resistances.membrane}`);
  assert('包含 cake 字段', s.resistances.cake === 0, `Rc=${s.resistances.cake}`);
  assert('包含 poreRev 字段', s.resistances.poreRev === 0, `Rp_rev=${s.resistances.poreRev}`);
  assert('包含 poreIrrev 字段', s.resistances.poreIrrev === 0, `Rp_irrev=${s.resistances.poreIrrev}`);
  assert('total getter 返回正确值', s.resistances.total === R_MEMBRANE, `total=${s.resistances.total}`);
}

console.log('\n  [1.2] 阻力动态更新');
{
  const s = runFor(createSim({ flux: 40, aeration: 0.5 }), 30);
  const R = s.resistances;
  assert('cake > 0 （滤饼积累）', R.cake > 0, `Rc=${R.cake.toFixed(4)}`);
  assert('poreRev > 0 （可逆孔堵）', R.poreRev > 0, `Rp_rev=${R.poreRev.toFixed(4)}`);
  assert('poreIrrev > 0 （不可逆孔堵）', R.poreIrrev > 0, `Rp_irrev=${R.poreIrrev.toFixed(4)}`);
  assert('total = Rm + Rc + Rp_rev + Rp_irrev',
    Math.abs(R.total - (R_MEMBRANE + R.cake + R.poreRev + R.poreIrrev)) < 0.0001,
    `total=${R.total.toFixed(4)}, sum=${(R_MEMBRANE + R.cake + R.poreRev + R.poreIrrev).toFixed(4)}`);
}

// ---------- 测试 2：粒子输运-沉积-脱落动力学 ----------
section('测试 2：粒子输运-沉积-脱落动力学');

console.log('\n  [2.1] 不同粒径沉积概率不同');
{
  const rates = {
    colloid: particleDepositionRate(40, 12000, 8000, 'colloid'),
    floc:    particleDepositionRate(40, 12000, 8000, 'floc'),
    eps:     particleDepositionRate(40, 12000, 8000, 'eps')
  };
  console.log(`    胶体:${rates.colloid.toFixed(4)}, 絮体:${rates.floc.toFixed(4)}, EPS:${rates.eps.toFixed(4)}`);
  assert('絮体沉积概率 > 胶体', rates.floc > rates.colloid, `floc=${rates.floc.toFixed(4)} > colloid=${rates.colloid.toFixed(4)}`);
  assert('絮体沉积概率 > EPS', rates.floc > rates.eps, `floc=${rates.floc.toFixed(4)} > eps=${rates.eps.toFixed(4)}`);
}

console.log('\n  [2.2] 不同粒径侵蚀概率不同');
{
  const rates = {
    colloid: particleErosionRate(8, 1.0, 'colloid'),
    floc:    particleErosionRate(8, 1.0, 'floc'),
    eps:     particleErosionRate(8, 1.0, 'eps')
  };
  console.log(`    胶体:${rates.colloid.toFixed(4)}, 絮体:${rates.floc.toFixed(4)}, EPS:${rates.eps.toFixed(4)}`);
  assert('EPS 侵蚀概率 > 胶体', rates.eps > rates.colloid, `eps=${rates.eps.toFixed(4)} > colloid=${rates.colloid.toFixed(4)}`);
  assert('EPS 侵蚀概率 > 絮体', rates.eps > rates.floc, `eps=${rates.eps.toFixed(4)} > floc=${rates.floc.toFixed(4)}`);
}

console.log('\n  [2.3] 滤饼中粒子分布反映粒径差异');
{
  const s = runFor(createSim({ flux: 40, aeration: 0.5 }), 60);
  const ps = s.particleState;
  const total = ps.colloid.inCake + ps.floc.inCake + ps.eps.inCake;
  console.log(`    胶体:${(ps.colloid.inCake/total*100).toFixed(1)}%, 絮体:${(ps.floc.inCake/total*100).toFixed(1)}%, EPS:${(ps.eps.inCake/total*100).toFixed(1)}%`);
  assert('絮体占比最高', ps.floc.inCake > ps.colloid.inCake && ps.floc.inCake > ps.eps.inCake,
    `floc=${ps.floc.inCake.toFixed(4)}, colloid=${ps.colloid.inCake.toFixed(4)}, eps=${ps.eps.inCake.toFixed(4)}`);
  assert('总量 > 0', total > 0, `total=${total.toFixed(4)}`);
}

console.log('\n  [2.4] 高曝气加速侵蚀 → 滤饼减少');
{
  const s1 = runFor(createSim({ flux: 40, aeration: 0.3 }), 60);
  const s2 = runFor(createSim({ flux: 40, aeration: 2.0 }), 60);
  console.log(`    低曝气 Rc=${s1.resistances.cake.toFixed(3)}, 高曝气 Rc=${s2.resistances.cake.toFixed(3)}`);
  assert('高曝气滤饼 < 低曝气滤饼', s2.resistances.cake < s1.resistances.cake,
    `高:${s2.resistances.cake.toFixed(4)} < 低:${s1.resistances.cake.toFixed(4)}`);
}

// ---------- 测试 3：粒径相关堵塞模型 ----------
section('测试 3：粒径相关膜孔堵塞模型');

console.log('\n  [3.1] 三类堵塞模型同时贡献');
{
  const blocking = poreBlockingModel(50, 13000, 8000, 0.2, 0.05, 0.3);
  console.log(`    完全:${blocking.complete.toFixed(6)}, 标准:${blocking.standard.toFixed(6)}, 中间:${blocking.intermediate.toFixed(6)}, 总:${blocking.total.toFixed(6)}`);
  assert('完全堵塞 > 0', blocking.complete > 0, `complete=${blocking.complete.toFixed(6)}`);
  assert('标准堵塞 > 0', blocking.standard > 0, `standard=${blocking.standard.toFixed(6)}`);
  assert('中间堵塞 > 0', blocking.intermediate > 0, `intermediate=${blocking.intermediate.toFixed(6)}`);
  const sorted = [blocking.complete, blocking.standard, blocking.intermediate].sort((a,b) => b-a);
  const isMax = blocking.standard >= blocking.complete && blocking.standard >= blocking.intermediate;
  assert('标准堵塞占比最大（权重 0.55）', isMax,
    `standard=${blocking.standard.toFixed(6)}, complete=${blocking.complete.toFixed(6)}, intermediate=${blocking.intermediate.toFixed(6)}`);
}

console.log('\n  [3.2] 高通量加速标准堵塞');
{
  const b1 = poreBlockingModel(20, 10000, 8000, 0.2, 0.05, 0.2);
  const b2 = poreBlockingModel(60, 12000, 8000, 0.2, 0.05, 0.5);
  console.log(`    20LMH 标准:${b1.standard.toFixed(6)}, 60LMH 标准:${b2.standard.toFixed(6)}`);
  assert('60LMH 标准堵塞 > 20LMH', b2.standard > b1.standard,
    `60:${b2.standard.toFixed(6)} > 20:${b1.standard.toFixed(6)}`);
}

console.log('\n  [3.3] 堵塞状态随时间累积');
{
  const s = createSim({ flux: 50, aeration: 0.5 });
  runFor(s, 30);
  const bs = s.blockingState;
  console.log(`    完全:${bs.complete.toFixed(5)}, 标准:${bs.standard.toFixed(5)}, 中间:${bs.intermediate.toFixed(5)}`);
  assert('完全堵塞 > 0', bs.complete > 0, `complete=${bs.complete.toFixed(5)}`);
  assert('标准堵塞 > 0', bs.standard > 0, `standard=${bs.standard.toFixed(5)}`);
  assert('中间堵塞 > 0', bs.intermediate > 0, `intermediate=${bs.intermediate.toFixed(5)}`);
}

console.log('\n  [3.4] 不可逆污染仅被化学清洗部分恢复');
{
  const s = createSim({ flux: 60, aeration: 1.0 });
  runFor(s, 60);
  const ripBefore = s.resistances.poreIrrev;
  console.log(`    反冲洗前 Rip=${ripBefore.toFixed(4)}`);
  s.cleaning = true; s.cleaningType = 'backwash'; s.cleaningDuration = 5;
  runFor(s, 5);
  const ripAfterBW = s.resistances.poreIrrev;
  console.log(`    反冲洗后 Rip=${ripAfterBW.toFixed(4)}`);
  assert('反冲洗后不可逆保留 > 95%', ripAfterBW > ripBefore * 0.95,
    `保留率=${(ripAfterBW/ripBefore*100).toFixed(1)}%`);
  s.cleaning = true; s.cleaningType = 'chemical'; s.cleaningDuration = 8;
  runFor(s, 8);
  const ripAfterChem = s.resistances.poreIrrev;
  console.log(`    化学清洗后 Rip=${ripAfterChem.toFixed(4)}`);
  assert('化学清洗后不可逆 < 反冲洗后', ripAfterChem < ripAfterBW,
    `化学:${ripAfterChem.toFixed(4)} < 反冲:${ripAfterBW.toFixed(4)}`);
}

// ---------- 测试 4：后端 API 结构化数据 ----------
section('测试 4：后端 API 结构化阻力分布');

const BASE = 'http://localhost:3001';

async function apiTest(path, method, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(BASE + path, opts);
  return { status: res.status, data: await res.json() };
}

(async function runAPITests() {
  console.log('\n  [4.1] 重置数据库');
  await apiTest('/api/reset', 'DELETE');

  console.log('\n  [4.2] POST 结构化快照数据');
  {
    const snap = {
      time_sec: 60, flux: 40, aeration: 1.5, mlss: 9000, tmp: 45.5,
      r_membrane: 0.3, r_cake: 2.5, r_pore_rev: 0.8, r_pore_irrev: 0.3,
      r_pore: 1.1, r_total: 3.9,
      c_bulk: 9000, c_surface: 14000, cake_thickness: 75, shear_force: 8.5,
      blocking_complete: 0.002, blocking_standard: 0.008, blocking_intermediate: 0.004,
      particle_colloid_in_cake: 15, particle_floc_in_cake: 30, particle_eps_in_cake: 10,
      cleaning_active: 0
    };
    const res = await apiTest('/api/snapshot', 'POST', snap);
    assert('POST 快照返回 success', res.data.success === true, `响应: ${JSON.stringify(res.data)}`);
  }

  console.log('\n  [4.3] GET 返回完整结构化数据');
  {
    const res = await apiTest('/api/snapshots?limit=5', 'GET');
    assert('返回数组', Array.isArray(res.data) && res.data.length > 0, `count=${res.data?.length || 0}`);
    const s = res.data[0];
    console.log(`    字段数量: ${Object.keys(s).length}`);
    const required = ['r_membrane','r_cake','r_pore_rev','r_pore_irrev','r_total',
      'blocking_complete','blocking_standard','blocking_intermediate',
      'particle_colloid_in_cake','particle_floc_in_cake','particle_eps_in_cake'];
    required.forEach(field => {
      assert(`包含 ${field}`, field in s && s[field] != null,
        `${field}=${s[field]}`);
    });
  }

  console.log('\n  [4.4] 数据完整性：阻力平衡');
  {
    const res = await apiTest('/api/snapshots?limit=1', 'GET');
    const s = res.data[0];
    const calcTotal = s.r_membrane + s.r_cake + s.r_pore_rev + s.r_pore_irrev;
    assert('r_total = Rm + Rc + Rp_rev + Rp_irrev',
      Math.abs(calcTotal - s.r_total) < 0.1,
      `计算:${calcTotal.toFixed(2)}, 存储:${s.r_total.toFixed(2)}`);
    assert('r_pore = Rp_rev + Rp_irrev',
      Math.abs((s.r_pore_rev + s.r_pore_irrev) - s.r_pore) < 0.001,
      `计算:${(s.r_pore_rev+s.r_pore_irrev).toFixed(2)}, 存储:${s.r_pore.toFixed(2)}`);
  }

  console.log('\n  [4.5] 缺失可选字段使用默认值');
  {
    const snap = {
      time_sec: 10, flux: 20, aeration: 1.0, mlss: 8000, tmp: 10,
      r_cake: 0.2, r_pore_rev: 0.1, r_pore_irrev: 0.05,
      r_total: 0.3 + 0.2 + 0.1 + 0.05,
      c_bulk: 8000, c_surface: 9500, cake_thickness: 10
    };
    const res = await apiTest('/api/snapshot', 'POST', snap);
    assert('缺失可选字段也能写入', res.data.success === true, `响应: ${JSON.stringify(res.data)}`);
  }

  // ---------- 汇总 ----------
  console.log(`\n${'='.repeat(60)}`);
  console.log(`  测试结果：${passed} 通过 / ${failed} 失败`);
  console.log(`${'='.repeat(60)}`);
  if (failures.length > 0) {
    console.log('\n  失败用例明细:');
    failures.forEach((f, i) => console.log(`    ${i + 1}. ${f.name}  ${f.detail}`));
  }
  process.exit(failed > 0 ? 1 : 0);
})().catch(err => { console.error('测试运行错误:', err); process.exit(2); });
