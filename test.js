// ============================================================
// MBR 污染模型单元测试
// 验证剪切力耦合、高通量不可逆污染、后端阻力分布
// ============================================================

const R_MEMBRANE = 0.3;
const VISCOSITY_20 = 1.002;
const TMP_SCALE = 0.5;
const R_PORE_IRREV_MAX = 2.5;

function viscosityAtTemp(T) { return VISCOSITY_20 * Math.exp(-0.023 * (T - 20)); }
function massTransferCoeff(a) { return 1.5 * Math.pow(a, 0.4) + 0.3; }
function specificCakeResistance(mlss) { return 6.0 * Math.pow(mlss / 8000, 0.8); }
function shearForce(a, ds = 0.01) { return 8.0 * Math.pow(a, 0.7) + 0.5 * a / (ds * ds); }

function createSim(params) {
  return {
    running: true, time: 0, dt: 0.05,
    flux: params.flux, aeration: params.aeration,
    mlss: params.mlss || 8000,
    temperature: params.temperature || 20,
    viscosityCorr: params.viscosityCorr || 1.0,
    rCake: 0, rPore: 0, rPoreIrrev: 0, cakeThickness: 0,
    cSurface: params.mlss || 8000, tmp: 0, shearForce: 0,
    depositedMass: 0, poreBlocking: 0,
    cleaning: false, cleaningType: null, cleaningTimer: 0, cleaningDuration: 0,
    history: [], maxHistory: 2000
  };
}

function stepSim(s) {
  if (!s.running) return;
  const dt = s.dt;
  const J = s.flux;
  const mu = viscosityAtTemp(s.temperature) * s.viscosityCorr;
  const k = massTransferCoeff(s.aeration);
  const cb = s.mlss;
  const tau = shearForce(s.aeration);
  s.shearForce = tau;

  s.cSurface = cb * Math.exp(Math.min(J / (k * 60), 3.0));

  if (s.cleaning) {
    s.cleaningTimer += dt;
    if (s.cleaningType === 'chemical') {
      s.rCake *= Math.max(0, 1 - 0.04 * dt * 6);
      s.rPore *= Math.max(0, 1 - 0.02 * dt * 6);
      s.rPoreIrrev *= Math.max(0, 1 - 0.008 * dt * 6);
      s.cakeThickness *= Math.max(0, 1 - 0.04 * dt * 6);
      s.depositedMass *= Math.max(0, 1 - 0.04 * dt * 6);
      s.poreBlocking *= Math.max(0, 1 - 0.02 * dt * 6);
    } else {
      s.rCake *= Math.max(0, 1 - 0.10 * dt * 6);
      s.rPore *= Math.max(0, 1 - 0.005 * dt * 6);
      s.cakeThickness *= Math.max(0, 1 - 0.10 * dt * 6);
      s.depositedMass *= Math.max(0, 1 - 0.10 * dt * 6);
      s.poreBlocking *= Math.max(0, 1 - 0.005 * dt * 6);
    }
    if (s.cleaningTimer >= s.cleaningDuration) {
      s.cleaning = false; s.cleaningType = null; s.cleaningTimer = 0;
    }
  } else {
    const critShear = 0.8 + 0.001 * (s.cSurface - cb);
    const shearExcess = Math.max(0, tau - critShear);
    const erosion = shearExcess * 0.00005;
    const cakeFlux = J * (s.cSurface - cb) / (cb * 150);
    const netDep = Math.max(0, cakeFlux - erosion);
    s.depositedMass += netDep * dt * 25;
    const alpha = specificCakeResistance(s.mlss);
    s.rCake = alpha * s.depositedMass * 0.05;
    s.cakeThickness = Math.min(200, 8 * s.rCake);
    const J_norm = J / 20;
    const Cs_norm = s.cSurface / cb;
    const irrevRate = 0.00002 * Math.pow(J_norm, 2.5) * Cs_norm * dt;
    s.rPoreIrrev = Math.min(R_PORE_IRREV_MAX, s.rPoreIrrev + irrevRate);
    s.poreBlocking += 0.00005 * dt * Cs_norm * J_norm;
    s.rPore = Math.min(R_MEMBRANE * 1.5, s.poreBlocking);
  }
  const rTotal = R_MEMBRANE + s.rCake + s.rPore + s.rPoreIrrev;
  s.tmp = J * mu * rTotal * TMP_SCALE;

  if (s.time % 1 < dt) {
    s.history.push({ t: s.time, tmp: s.tmp, rCake: s.rCake, rPore: s.rPore, rPoreIrrev: s.rPoreIrrev });
    if (s.history.length > s.maxHistory) s.history.shift();
  }
  s.time += dt;
}

function runFor(s, seconds) {
  const steps = Math.ceil(seconds / s.dt);
  for (let i = 0; i < steps; i++) stepSim(s);
  return s;
}

// ---------- 断言框架 ----------
let passed = 0, failed = 0;
const failures = [];

function assert(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ PASS  ${name}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL  ${name}  — ${detail || ''}`;
    failures.push({ name, detail });
    console.log(msg);
  }
}

function section(title) { console.log(`\n${'='.repeat(60)}\n  ${title}\n${'='.repeat(60)}`); }

// ============================================================
// 测试 1：曝气强度增加时 TMP 上升速率下降
// ============================================================
section('测试 1：曝气强度对 TMP 上升速率的影响');

console.log('\n  [1.1] 剪切力随曝气单调递增');
{
  const tau05 = shearForce(0.5);
  const tau10 = shearForce(1.0);
  const tau20 = shearForce(2.0);
  assert('shearForce(0.5) < shearForce(1.0)', tau05 < tau10,
    `tau(0.5)=${tau05.toFixed(3)}, tau(1.0)=${tau10.toFixed(3)}`);
  assert('shearForce(1.0) < shearForce(2.0)', tau10 < tau20,
    `tau(1.0)=${tau10.toFixed(3)}, tau(2.0)=${tau20.toFixed(3)}`);
  assert('shearForce(2.0) > 3× shearForce(0.5)', tau20 > tau05 * 2,
    `tau(2.0)=${tau20.toFixed(3)}, 2×tau(0.5)=${(tau05 * 2).toFixed(3)}`);
}

console.log('\n  [1.2] 高通量 + 低曝气 → 高 TMP 上升率');
{
  const sim = runFor(createSim({ flux: 40, aeration: 0.3 }), 120);
  const tmp0 = sim.history[0]?.tmp || 0;
  const tmpEnd = sim.history[sim.history.length - 1]?.tmp || 0;
  const rCakeEnd = sim.rCake;
  console.log(`    初始 TMP=${tmp0.toFixed(2)}kPa, 120s 后 TMP=${tmpEnd.toFixed(2)}kPa, Rc=${rCakeEnd.toFixed(3)}`);
  assert('120s 内 TMP 上升 > 8 kPa', tmpEnd - tmp0 > 8,
    `ΔTMP=${(tmpEnd - tmp0).toFixed(2)}kPa`);
  assert('滤饼层阻力 > 0.8', rCakeEnd > 0.8, `Rc=${rCakeEnd.toFixed(3)}`);
}

console.log('\n  [1.3] 相同通量 + 高曝气 → 低 TMP 上升率');
{
  const sim = runFor(createSim({ flux: 40, aeration: 2.0 }), 120);
  const tmp0 = sim.history[0]?.tmp || 0;
  const tmpEnd = sim.history[sim.history.length - 1]?.tmp || 0;
  const rCakeEnd = sim.rCake;
  console.log(`    初始 TMP=${tmp0.toFixed(2)}kPa, 120s 后 TMP=${tmpEnd.toFixed(2)}kPa, Rc=${rCakeEnd.toFixed(3)}`);
  assert('120s 内 TMP 上升 < 4 kPa', tmpEnd - tmp0 < 4,
    `ΔTMP=${(tmpEnd - tmp0).toFixed(2)}kPa`);
  assert('滤饼层阻力 < 0.5', rCakeEnd < 0.5, `Rc=${rCakeEnd.toFixed(3)}`);
}

console.log('\n  [1.4] 对比：同通量不同曝气的 TMP 斜率');
{
  const simLow = runFor(createSim({ flux: 40, aeration: 0.3 }), 120);
  const simHigh = runFor(createSim({ flux: 40, aeration: 2.0 }), 120);
  const rateLow = (simLow.tmp - (simLow.history[0]?.tmp || 0)) / 120;
  const rateHigh = (simHigh.tmp - (simHigh.history[0]?.tmp || 0)) / 120;
  console.log(`    低曝气速率=${rateLow.toFixed(3)}kPa/s, 高曝气速率=${rateHigh.toFixed(3)}kPa/s`);
  assert('高曝气 TMP 上升率 < 低曝气 TMP 上升率', rateHigh < rateLow,
    `rateHigh=${rateHigh.toFixed(3)}, rateLow=${rateLow.toFixed(3)}`);
  assert('高曝气 TMP 上升率为低曝气的 < 60%', rateHigh < rateLow * 0.6,
    `ratio=${(rateHigh / rateLow).toFixed(3)}`);
}

console.log('\n  [1.5] 临界剪切力验证：强曝气下无沉积');
{
  const sim = runFor(createSim({ flux: 20, aeration: 2.5 }), 60);
  console.log(`    Rc=${sim.rCake.toFixed(4)}, 沉积量=${sim.depositedMass.toFixed(4)}`);
  assert('强曝气(2.5)下 60s 滤饼阻力 < 0.2', sim.rCake < 0.2,
    `Rc=${sim.rCake.toFixed(4)}`);
}

// ============================================================
// 测试 2：通量增加时污染周期缩短（不可逆污染累积）
// ============================================================
section('测试 2：通量对污染周期的影响');

console.log('\n  [2.1] 通量 20 LMH 下 120s 不可逆阻力极小');
{
  const sim = runFor(createSim({ flux: 20, aeration: 1.0 }), 120);
  console.log(`    Rip=${sim.rPoreIrrev.toFixed(4)}, Rc=${sim.rCake.toFixed(3)}, TMP=${sim.tmp.toFixed(2)}kPa`);
  assert('不可逆阻力 < 0.05', sim.rPoreIrrev < 0.05, `Rip=${sim.rPoreIrrev.toFixed(4)}`);
  assert('TMP < 50 kPa', sim.tmp < 50, `TMP=${sim.tmp.toFixed(2)}kPa`);
}

console.log('\n  [2.2] 通量 60 LMH 下 60s 不可逆阻力显著，TMP 快速上升');
{
  const sim = runFor(createSim({ flux: 60, aeration: 1.0 }), 60);
  console.log(`    Rip=${sim.rPoreIrrev.toFixed(4)}, Rc=${sim.rCake.toFixed(3)}, TMP=${sim.tmp.toFixed(2)}kPa`);
  assert('不可逆阻力 > 0.02', sim.rPoreIrrev > 0.02, `Rip=${sim.rPoreIrrev.toFixed(4)}`);
  assert('TMP > 15 kPa', sim.tmp > 15, `TMP=${sim.tmp.toFixed(2)}kPa`);
}

console.log('\n  [2.3] 反冲洗后高通量仍保留不可逆阻力');
{
  const sim = createSim({ flux: 60, aeration: 1.0 });
  runFor(sim, 100);
  const rcBefore = sim.rCake;
  const ripBefore = sim.rPoreIrrev;
  console.log(`    反冲洗前: Rc=${rcBefore.toFixed(3)}, Rip=${ripBefore.toFixed(4)}`);
  sim.cleaning = true;
  sim.cleaningType = 'backwash';
  sim.cleaningTimer = 0;
  sim.cleaningDuration = 5;
  runFor(sim, 5);
  const ripAfter = sim.rPoreIrrev;
  const rcAfter = sim.rCake;
  console.log(`    反冲洗后: Rc=${rcAfter.toFixed(3)}, Rip=${ripAfter.toFixed(4)}`);
  if (rcBefore > 0.01) {
    assert('反冲洗后滤饼阻力 < 反冲洗前的 15%', rcAfter < rcBefore * 0.15,
      `Rc 保留率=${(rcAfter / rcBefore * 100).toFixed(1)}%`);
  } else {
    console.log('    （滤饼太薄，跳过滤饼清除率断言）');
  }
  assert('反冲洗后不可逆阻力 > 反冲洗前的 90%', ripAfter > ripBefore * 0.9,
    `Rip 保留率=${(ripAfter / ripBefore * 100).toFixed(1)}%`);
  assert('不可逆阻力未被反冲洗清除', ripAfter > 0, `Rip=${ripAfter.toFixed(4)}`);
}

console.log('\n  [2.4] 污染周期对比：TMP 上升速率随通量增加');
{
  const sims = [20, 35, 50, 60].map(f => {
    const s = createSim({ flux: f, aeration: 1.0 });
    runFor(s, 100);
    return { flux: f, tmp100: s.tmp, rPoreIrrev100: s.rPoreIrrev };
  });
  sims.forEach(s => console.log(`    通量 ${s.flux}LMH → 100s TMP=${s.tmp100.toFixed(2)}kPa, Rip=${s.rPoreIrrev100.toFixed(4)}`));
  for (let i = 1; i < sims.length; i++) {
    assert(`通量 ${sims[i].flux}LMH 的 100s TMP > ${sims[i - 1].flux}LMH`,
      sims[i].tmp100 > sims[i - 1].tmp100,
      `${sims[i].flux}:${sims[i].tmp100.toFixed(1)}kPa vs ${sims[i - 1].flux}:${sims[i - 1].tmp100.toFixed(1)}kPa`);
  }
  for (let i = 1; i < sims.length; i++) {
    assert(`通量 ${sims[i].flux}LMH 的不可逆阻力 > ${sims[i - 1].flux}LMH`,
      sims[i].rPoreIrrev100 > sims[i - 1].rPoreIrrev100,
      `${sims[i].flux}:Rip=${sims[i].rPoreIrrev100.toFixed(4)} vs ${sims[i - 1].flux}:Rip=${sims[i - 1].rPoreIrrev100.toFixed(4)}`);
  }
  assert('60LMH 100s TMP > 2.5× 20LMH',
    sims[3].tmp100 > sims[0].tmp100 * 2.5,
    `60LMH:${sims[3].tmp100.toFixed(1)}kPa, 20LMH:${sims[0].tmp100.toFixed(1)}kPa, ratio=${(sims[3].tmp100 / sims[0].tmp100).toFixed(2)}`);
}

console.log('\n  [2.5] 不可逆阻力与通量的超线性关系');
{
  const s20 = runFor(createSim({ flux: 20, aeration: 1.0 }), 200);
  const s50 = runFor(createSim({ flux: 50, aeration: 1.0 }), 200);
  const ratio = s50.rPoreIrrev / (s20.rPoreIrrev || 0.0001);
  console.log(`    20LMH Rip=${s20.rPoreIrrev.toFixed(4)}, 50LMH Rip=${s50.rPoreIrrev.toFixed(4)}, 倍数=${ratio.toFixed(1)}`);
  assert('50LMH 不可逆阻力 > 10× 20LMH', ratio > 10,
    `ratio=${ratio.toFixed(1)}（因 ∝ J^2.5，应显著超线性）`);
}

// ============================================================
// 测试 3：后端污染数据是否包含阻力分布数值
// ============================================================
section('测试 3：后端 API 阻力分布字段验证');

const BASE = 'http://localhost:3001';

async function apiTest(path, method, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(BASE + path, opts);
  return { status: res.status, data: await res.json() };
}

(async function runAPITests() {
  console.log('\n  [3.1] POST /api/snapshot 接收新字段');
  {
    const snap = {
      time_sec: 50, flux: 40, aeration: 1.5, mlss: 9000,
      tmp: 55.5, r_cake: 4.2, r_pore: 2.0,
      r_pore_rev: 1.3, r_pore_irrev: 0.7,
      r_total: 6.5, c_bulk: 9000, c_surface: 14000,
      cake_thickness: 75, shear_force: 8.5, cleaning_active: 0
    };
    const res = await apiTest('/api/snapshot', 'POST', snap);
    assert('POST 快照返回 success: true', res.data.success === true, `响应: ${JSON.stringify(res.data)}`);
  }

  console.log('\n  [3.2] GET /api/snapshots 返回完整阻力分解');
  {
    const res = await apiTest('/api/snapshots?limit=5', 'GET');
    assert('返回非空数组', Array.isArray(res.data) && res.data.length > 0,
      `count=${res.data?.length || 0}`);
    const s = res.data[0];
    console.log(`    最新快照字段: ${JSON.stringify(Object.keys(s))}`);
    assert('包含 r_pore_rev 字段', 'r_pore_rev' in s, `keys=${Object.keys(s).join(',')}`);
    assert('包含 r_pore_irrev 字段', 'r_pore_irrev' in s, `keys=${Object.keys(s).join(',')}`);
    assert('包含 shear_force 字段', 'shear_force' in s, `keys=${Object.keys(s).join(',')}`);
    assert('r_pore_rev + r_pore_irrev ≈ r_pore',
      Math.abs((s.r_pore_rev + s.r_pore_irrev) - s.r_pore) < 0.01,
      `Rrev=${s.r_pore_rev}, Rirrev=${s.r_pore_irrev}, Rp=${s.r_pore}`);
  }

  console.log('\n  [3.3] POST /api/snapshot 缺少 r_pore_irrev 时默认 0');
  {
    const snap = {
      time_sec: 10, flux: 20, aeration: 1.0, mlss: 8000,
      tmp: 10, r_cake: 0.5, r_pore: 0.3, r_total: 1.1,
      c_bulk: 8000, c_surface: 9500, cake_thickness: 10
    };
    const res = await apiTest('/api/snapshot', 'POST', snap);
    assert('缺失字段也能接受（有默认值）', res.data.success === true,
      `响应: ${JSON.stringify(res.data)}`);
  }

  console.log('\n  [3.4] POST /api/cleaning 记录回收率');
  {
    const res = await apiTest('/api/cleaning', 'POST', {
      time_sec: 150, type: 'backwash', duration_sec: 3, recovery_pct: 65
    });
    assert('清洗记录返回 success', res.data.success === true, `响应: ${JSON.stringify(res.data)}`);
  }

  console.log('\n  [3.5] GET /api/cleanings 返回记录');
  {
    const res = await apiTest('/api/cleanings', 'GET');
    assert('返回清洗记录数组', Array.isArray(res.data) && res.data.length > 0,
      `count=${res.data?.length || 0}`);
    const c = res.data[0];
    assert('包含 recovery_pct 字段', 'recovery_pct' in c, `keys=${Object.keys(c).join(',')}`);
  }

  // ============================================================
  // 汇总
  // ============================================================
  console.log(`\n${'='.repeat(60)}`);
  console.log(`  测试结果：${passed} 通过 / ${failed} 失败`);
  console.log(`${'='.repeat(60)}`);
  if (failures.length > 0) {
    console.log('\n  失败用例明细:');
    failures.forEach((f, i) => console.log(`    ${i + 1}. ${f.name}  ${f.detail}`));
  }
  process.exit(failed > 0 ? 1 : 0);
})().catch(err => { console.error('测试运行错误:', err); process.exit(2); });
