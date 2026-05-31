// ============================================================
//  MBR 模拟器工程化落地 - 端到端测试
//  测试 Worker 预测、清洗优化、化学品推荐 API
// ============================================================

const assert = require('assert');

const API_BASE = 'http://localhost:3001';

async function testOptimizeCleaning() {
  console.log('\n========== 测试 1: 清洗周期优化 API ==========');
  const cases = [
    { flux: 40, aeration: 0.5, mlss: 12000, tmp_threshold: 40, max_seconds: 300, desc: '标准对比工况' },
    { flux: 50, aeration: 0.5, mlss: 12000, tmp_threshold: 40, max_seconds: 300, desc: '高通量（周期应更短）' },
    { flux: 40, aeration: 1.0, mlss: 12000, tmp_threshold: 40, max_seconds: 300, desc: '高曝气（周期应更长）' }
  ];

  const results = [];
  for (const c of cases) {
    const res = await fetch(`${API_BASE}/api/optimize-cleaning`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(c)
    });
    const data = await res.json();
    assert(data.success, `[${c.desc}] API 调用失败: ${data.error}`);
    assert(data.recommended_interval > 0, `[${c.desc}] 推荐周期应为正数，得到 ${data.recommended_interval}`);
    console.log(`  ✓ ${c.desc}: 推荐周期 ${data.recommended_interval}s（首次突破 ${data.first_cross_time || '>300'}s）`);
    results.push(data);
  }

  assert(results[1].recommended_interval < results[0].recommended_interval,
    `高通量 50 LMH (${results[1].recommended_interval}s) 的推荐周期应短于标准工况 40 LMH (${results[0].recommended_interval}s)`);
  console.log('  ✓ 高通量下污染更快，清洗周期更短');

  const highAerationInterval = results[2].first_cross_time === null ? 301 : results[2].recommended_interval;
  const standardInterval = results[0].recommended_interval;
  assert(highAerationInterval > standardInterval,
    `高曝气 1.0 (${highAerationInterval}s) 的推荐周期应长于标准曝气 0.5 (${standardInterval}s)`);
  console.log('  ✓ 高曝气下剪切力更强，污染更慢，清洗周期更长');

  console.log('  清洗周期优化 API 全部通过 ✓');
  return results;
}

async function testRecommendChemicals() {
  console.log('\n========== 测试 2: 化学品推荐 API ==========');

  const cases = [
    {
      analysis: { organic_ratio: 0.7, inorganic_ratio: 0.2, biofilm_ratio: 0.4 },
      r_cake: 1.5, r_pore_rev: 0.4, r_pore_irrev: 0.8,
      desc: '有机/生物膜主导污染（应推荐 NaClO）'
    },
    {
      analysis: { organic_ratio: 0.2, inorganic_ratio: 0.7, biofilm_ratio: 0.1 },
      r_cake: 0.3, r_pore_rev: 0.6, r_pore_irrev: 1.8,
      desc: '无机结垢主导（应推荐 HCl 或柠檬酸）'
    }
  ];

  for (const c of cases) {
    const res = await fetch(`${API_BASE}/api/recommend-chemicals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        analysis: c.analysis,
        r_cake: c.r_cake,
        r_pore_rev: c.r_pore_rev,
        r_pore_irrev: c.r_pore_irrev,
        blocking_state: { complete: 0.1, standard: 0.3, intermediate: 0.15 },
        particle_state: { colloid: 0.5, floc: 1.2, eps: 0.3 }
      })
    });
    const data = await res.json();

    assert(data.success, `[${c.desc}] API 调用失败: ${data.error}`);
    assert(data.primary_recommendation, `[${c.desc}] 应有主推荐`);
    assert(data.primary_recommendation.score > 0, `[${c.desc}] 推荐评分应为正数`);
    assert(data.cleaning_protocol, `[${c.desc}] 应有清洗方案`);
    assert(data.cleaning_protocol.phases.length >= 3, `[${c.desc}] 清洗方案至少 3 步`);
    console.log(`  ✓ ${c.desc}`);
    console.log(`    主推荐: ${data.primary_recommendation.name} (${data.primary_recommendation.score}分)`);
    console.log(`    预计 TMP 恢复率: ${data.cleaning_protocol.estimated_recovery_pct}`);

    if (c.desc.includes('有机')) {
      const nacloScore = data.all_chemicals.find(x => x.id === 'naclo')?.score || 0;
      const hclScore = data.all_chemicals.find(x => x.id === 'hcl')?.score || 0;
      assert(nacloScore > hclScore, '有机污染时 NaClO 评分应高于 HCl');
      console.log('    ✓ 有机污染时 NaClO 优先推荐');
    }
    if (c.desc.includes('无机')) {
      const citricScore = data.all_chemicals.find(x => x.id === 'citric')?.score || 0;
      const naohScore = data.all_chemicals.find(x => x.id === 'naoh')?.score || 0;
      assert(citricScore > naohScore, '无机污染时柠檬酸评分应高于 NaOH');
      console.log('    ✓ 无机污染时柠檬酸/HCl 优先推荐');
    }
  }

  console.log('  化学品推荐 API 全部通过 ✓');
}

async function testWorkerPrediction() {
  console.log('\n========== 测试 3: 前端 Web Worker 预测（逻辑验证） ==========');

  const params = {
    flux: 20,
    aeration: 0.5,
    mlss: 8000,
    temperature: 20,
    viscosityCorr: 1.0
  };

  const res = await fetch(`${API_BASE}/api/optimize-cleaning`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, tmp_threshold: 40, max_seconds: 300 })
  });
  const data = await res.json();

  assert(data.trajectory, '应有预测轨迹数据');
  assert(data.trajectory.length > 0, '轨迹点数量应 > 0');

  const firstPoint = data.trajectory[0];
  const lastPoint = data.trajectory[data.trajectory.length - 1];
  assert(firstPoint.tmp > 0, '初始 TMP 应 > 0');
  assert(lastPoint.tmp > firstPoint.tmp, 'TMP 应随时间上升');
  assert(lastPoint.rTotal > firstPoint.rTotal, '总阻力应随时间上升');

  console.log(`  ✓ 轨迹点数量: ${data.trajectory.length}`);
  console.log(`  ✓ 初始 TMP: ${firstPoint.tmp.toFixed(2)}kPa → 最终 TMP: ${lastPoint.tmp.toFixed(2)}kPa`);
  console.log(`  ✓ 总阻力增长: ${(lastPoint.rTotal - firstPoint.rTotal).toFixed(4)}`);
  console.log('  污染预测逻辑验证通过 ✓');
}

async function testAPIIntegrity() {
  console.log('\n========== 测试 4: API 完整性 ==========');

  const endpoints = [
    { method: 'GET', path: '/api/snapshots' },
    { method: 'GET', path: '/api/cleanings' },
    { method: 'GET', path: '/api/params/latest' }
  ];

  for (const ep of endpoints) {
    const res = await fetch(`${API_BASE}${ep.path}`, { method: ep.method });
    assert(res.status === 200, `${ep.method} ${ep.path} 返回 ${res.status}`);
    console.log(`  ✓ ${ep.method} ${ep.path}`);
  }

  console.log('  基础 API 完整性通过 ✓');
}

async function main() {
  console.log('='.repeat(60));
  console.log('MBR 模拟器工程化落地 - 端到端测试');
  console.log('='.repeat(60));

  try {
    await testAPIIntegrity();
    await testOptimizeCleaning();
    await testRecommendChemicals();
    await testWorkerPrediction();

    console.log('\n' + '='.repeat(60));
    console.log('🎉 所有测试通过！');
    console.log('='.repeat(60));
    process.exit(0);
  } catch (err) {
    console.error('\n❌ 测试失败:', err.message);
    console.error(err.stack);
    process.exit(1);
  }
}

main();
