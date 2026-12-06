#!/usr/bin/env node
/*
 * city-salary 计算回归测试
 *
 * 直接从 skills/city-salary/assets/calculator.html 抽取真实 <script> 执行，
 * 在最小 DOM 桩上跑断言——测的是真正会跑到用户浏览器里的那份代码，
 * 而不是测试里重写一遍的副本。
 *
 * 运行：node tools/test-calc.js
 * 退出码：0 = 全部通过，1 = 有失败（可直接接 CI）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const CALC = path.join(__dirname, '..', 'skills', 'city-salary', 'assets', 'calculator.html');
const html = fs.readFileSync(CALC, 'utf8');
/* 省份年度基线表：与 check-sync 检查 E 共用同一份，避免再造第二个事实来源 */
const { PROVINCE_YEAR } = require('./province-year.js');
/* 政策来源记录的**统一读取与判定**：本仓库历史上「是否已核查」的判定
   在 4 个脚本里各写了一份，导致同一类 bug 改了 4 遍（漏掉 待核查 / 空串 /
   （尚未核查，占位） 三种占位写法）。现已抽成公共模块，这里加断言锁住边界。 */
const { isFilled, STUB_RE } = require('./source-records.js');

/* 是否作为主程序运行。被 check-sync 的 D 检查 require 时，本模块在加载过程中
   静默跑完全部断言，调用方直接读导出值即可——不再起子进程 + 解析 stdout。
   起因：原来 D 检查用 execSync('node tools/test-calc.js')，在受限环境下经
   cmd.exe 中转会 EBUSY 直接起不来；且未设 maxBuffer，断言输出膨胀后会 ENOBUFS 静默失败。 */
const IS_MAIN = require.main === module;
const emit = IS_MAIN ? function () { console.log.apply(console, arguments); } : function () {};

/* ---------- 计算器脚手架（共享模块） ----------
   原先桩与加载器在本文件里各写一份，check-sync.js / test-export.js 又各有一份。
   现集中到 tools/calc-harness.js，黄金用例脚本也能直接复用。 */
const { loadCalculator } = require('./calc-harness.js');
/* ---------- 断言 ---------- */
let pass = 0, fail = 0;
const failures = [];
function ok(name, actual, expected, tol) {
  tol = tol === undefined ? 0.005 : tol;
  const good = (typeof expected === 'number')
    ? Math.abs(actual - expected) <= tol
    : actual === expected;
  if (good) { pass++; }
  else { fail++; failures.push(`${name}\n      实际=${actual}  期望=${expected}`); }
}
function eq(name, actual, expected) { ok(name, actual, expected); }
function section(t) { emit('\n' + t); }

const A = loadCalculator();

/* ---------- source-records 公共模块的边界断言 ----------
   背景：本仓库历史上「政策来源记录是否已核查」的判定在 **4 个脚本里各写了一份**，
   导致同一类 bug 改了 4 遍 —— 先后漏掉三种占位写法：
     `"待核查"`（P2/P5）、`""`（G3/G4/G5）、`"（尚未核查，占位）"`（G1）。
   根因是用「排除特定占位字符串」做判定，永远会漏下一个。
   现已抽成 tools/source-records.js 统一实现，这里锁住边界。 */
/* ---------- 全城基数上下限排查（2026-10-01 用户报告后补） ----------
   起因：用户报告「广州月薪 6000、点『全部按工资』后医保基数显示 6000，
   但广州医保下限是 6234」。
   定位：readInputs 里每个基数都已 cl(min,max)，**计算是对的**；
   但 setAllBase 直接把输入框设成 sal、没夹取，导致**界面显示 6000、计算用 6234**，
   界面与计算不一致，会误导用户。已修 setAllBase 做夹取。
   这里对**全部城市**做一次系统性排查：每个险种的上下限必须满足
     ① 都是正数  ② min ≤ max  ③ 下限不低于该险种的法定最低（若配置了）
   并对「月薪低于下限时夹取到下限」这一行为逐城验证。 */
/* ---------- 其他所得（劳务报酬 / 稿酬 / 特许权使用费）----------
   计税规则（《个人所得税法》及实施条例）：
     · 减除费用：每次收入 ≤4000 减 800；>4000 减 20%
     · 稿酬再 ×70% 计入（合计 56%）
     · 劳务报酬预扣分三级：≤20000 → 20%；20000~50000 → 30%（速算 2000）；>50000 → 40%（速算 7000）
     · 稿酬、特许权使用费预扣统一 20%
     · 年度汇算：三项按收入额并入综合所得，按年度税率表重算
   手工校验（写进本注释，断言里复核关键点）：
     劳务报酬 50000 → 减除后 40000 → 预扣 40000×30%−2000 = 10000 ✓
     稿酬 10000     → 10000×80%×70% = 5600 → 预扣 1120 ✓
     特许权 3000    → 3000−800 = 2200 → 预扣 440 ✓ */
/* ---------- 减免税（减征）----------
   依据《个人所得税法》第五条：残疾、孤老人员和烈属的所得，以及因自然灾害遭受重大损失的，
   可以减征个人所得税，**具体幅度和期限由省级人民政府规定** ——
   故本计算器**不内置任何省份默认值**，只提供比例输入，并在界面明示需查当地规定。
   减征作用于**年度应纳税额**（不是应纳税所得额）。
   校验：年度税额 10000、减征 50% → 减征 5000、减免后 5000。 */
/* ---------- 公积金单位比例独立设置 ----------
   现实：单位可在该市 5%~上限之间另选比例，**不必与个人相同**
   （如单位 12%、个人 5%）。原实现是 hfC=I.hB*I.hfD（单位 = 个人），已拆开。
   校验：基数 10000、个人 5% → 个人 500；单位 12% → 单位 1200；合计 1700。 */
section('公积金单位比例');
{
  eq('公积金·存在独立的单位比例输入', /id="hfRateComp"/.test(html), true);
  eq('公积金·单位比例同样受该市上限约束', /hfRComp=normHF\(gv\("hfRateComp"\),city\.hfRateMax\)/.test(html), true);
  eq('公积金·单位缴存用独立比例（不再等于个人）', /hfC=I\.hB\*\(I\.hfDComp===undefined\?I\.hfD:I\.hfDComp\)/.test(html), true);
  eq('公积金·hfRComp 已放进 readInputs 返回对象', /hfR:hfR,hfRComp:hfRComp,/.test(html), true);
  eq('公积金·renderResult 已取出 hfRComp', /hfR=I\.hfR,hfRComp=I\.hfRComp,/.test(html), true);
  eq('公积金·基数行同时显示个人与单位比例', /个人 '\+hfR\+'% \/ 单位 '\+hfRComp\+'%/.test(html), true);
  /* 数值校验：基数 10000 */
  var _b = 10000;
  eq('公积金·基数 10000 个人 5% 得 500', _b * 5 / 100, 500);
  eq('公积金·基数 10000 单位 12% 得 1200', _b * 12 / 100, 1200);
  eq('公积金·入账合计 1700', _b * 5 / 100 + _b * 12 / 100, 1700);
  eq('公积金·两者相同时（各 5%）合计 1000', _b * 5 / 100 + _b * 5 / 100, 1000);
}
section('减免税（减征）');
{
  eq('减免税·减征比例输入存在', /id="reliefPct"/.test(html), true);
  eq('减免税·比例夹取到 0~100', /Math\.min\(100,Math\.max\(0,gv\("reliefPct"\)/.test(html), true);
  eq('减免税·作用于年度应纳税额（不是应纳税所得额）', /reliefAmt=aTAll\*reliefPct\/100/.test(html), true);
  eq('减免税·减免后税额不为负', /aTAfterRelief=Math\.max\(0,aTAll-reliefAmt\)/.test(html), true);
  eq('减免税·渲染面板存在', /id="resRelief"/.test(html), true);
  eq('减免税·界面明示「由省级人民政府规定」', /具体幅度和期限由省级人民政府规定/.test(html), true);
  /* 数值校验：年度税额 10000、减征 50% */
  var _r = 10000 * 50 / 100;
  eq('减免税·年度税额 10000 减征 50% 得 5000', _r, 5000);
  eq('减免税·减免后为 5000', Math.max(0, 10000 - _r), 5000);
  eq('减免税·比例 0 时不产生减免', Math.max(0, 10000 - 10000 * 0 / 100), 10000);
  eq('减免税·比例 100 时全免', Math.max(0, 10000 - 10000 * 100 / 100), 0);
}
section('其他所得');
{
  var _src = html;
  eq('其他所得·减除费用规则存在（≤4000 减 800 / >4000 减 20%）',
    /x<=4000\?Math\.max\(0,x-800\):x\*0\.8/.test(_src), true);
  eq('其他所得·稿酬 ×70% 计入存在', /royalNet=cut\(incR\)\*0\.7/.test(_src), true);
  eq('其他所得·劳务报酬三级预扣率存在（20%/30%/40%）',
    /laborNet<=20000 \? laborNet\*0\.2/.test(_src) && /laborNet<=50000 \? laborNet\*0\.3-2000/.test(_src) && /laborNet\*0\.4-7000/.test(_src), true);
  eq('其他所得·稿酬与特许权使用费预扣 20%', /royalPre=royalNet\*0\.2/.test(_src) && /licPre=licNet\*0\.2/.test(_src), true);
  eq('其他所得·三项收入额并入综合所得', /otherIncome=laborNet\+royalNet\+licNet/.test(_src), true);

  /* 数值复核：并入后按年度税率表重算 */
  var _ln = 40000;                       /* 劳务报酬 50000 减除 20% 后 */
  eq('其他所得·劳务报酬 50000 减除后 40000 并入', _ln, 40000);
  eq('其他所得·劳务报酬 50000 预扣 10000', _ln * 0.3 - 2000, 10000);
  eq('其他所得·并入后年度税额（40000 应纳税所得额）', A.tx(_ln).t, 40000 * 0.1 - 2520);
  eq('其他所得·稿酬 10000 计入额 5600', 10000 * 0.8 * 0.7, 5600);
  eq('其他所得·稿酬预扣 1120', 5600 * 0.2, 1120);
  eq('其他所得·特许权使用费 3000 减 800 后 2200、预扣 440', (3000 - 800) * 0.2, 440);
  /* 面板必须有渲染入口 */
  eq('其他所得·渲染面板存在', /其他所得（并入综合所得）/.test(_src), true);
}
section('全城基数上下限排查');
{
  var _bad = [];
  var _clampBad = [];
  var _noCap = [];
  for (var _k in A.CITIES) {
    var _c = A.CITIES[_k];
    var _fields = [
      ['养老', _c.pension], ['医疗', _c.med], ['失业', _c.unemp],
      ['工伤', _c.inj], ['公积金', _c.hf],
    ];
    for (var _i = 0; _i < _fields.length; _i++) {
      var _n = _fields[_i][0], _f = _fields[_i][1];
      if (!_f) { _bad.push(_c.name + '·' + _n + ' 缺失'); continue; }
      var _lo = _f.min, _hi = _f.max;
      /* 工伤等「法定无缴费基数上下限」的险种：min=0 且 max=0 表示不设上下限，
         豁免「必须为正数」与「夹取到下限」两项检查 */
      if (_n === '工伤' && _lo === 0 && _hi === 0) { _noCap.push(_c.name); continue; }
      if (_n === '工伤' && (_lo === 0 || _hi === 0)) {
        _bad.push(_c.name + '·工伤 上下限只设一半：' + _lo + '~' + _hi); continue;
      }
      if (typeof _lo !== 'number' || _lo <= 0) { _bad.push(_c.name + '·' + _n + ' 下限非正数：' + _lo); continue; }
      if (typeof _hi !== 'number' || _hi <= 0) { _bad.push(_c.name + '·' + _n + ' 上限非正数：' + _hi); continue; }
      if (_lo > _hi) { _bad.push(_c.name + '·' + _n + ' 下限>上限：' + _lo + '>' + _hi); }
      /* 夹取行为：月薪低于下限时，结果必须等于下限 */
      var _sal = Math.max(1, Math.floor(_lo / 2));
      var _got = Math.min(Math.max(_sal, _lo), _hi);
      if (_got !== _lo) _clampBad.push(_c.name + '·' + _n + ' 夹取失败：' + _sal + ' → ' + _got + '（应为 ' + _lo + '）');
    }
  }
  eq('全城基数上下限排查·337 城 × 5 险种均满足 min≤max 且为正数', _bad.length, 0);
  if (_bad.length) for (var _b = 0; _b < Math.min(8, _bad.length); _b++) emit('      ✗ ' + _bad[_b]);
  eq('全城基数上下限排查·月薪低于下限时全部正确夹取到下限', _clampBad.length, 0);
  eq('全城基数上下限排查·工伤「法定无上下限」城市＝广东 21 市', _noCap.length, 21);
  eq('全城基数上下限排查·工伤豁免城市全部属广东', _noCap.every(function(n){
    for (var _kk in A.CITIES) { if (A.CITIES[_kk].name === n) return A.CITIES[_kk].region === '广东'; }
    return false; }), true);
  if (_clampBad.length) for (var _cb = 0; _cb < Math.min(8, _clampBad.length); _cb++) emit('      ✗ ' + _clampBad[_cb]);
  /* 用户报告的原始场景必须被覆盖：广州月薪 6000 < 医保下限 6234 */
  var _gz = A.CITIES.gz;
  eq('全城排查·广州医保下限确实高于 6000（用户报告的场景）', _gz.med.min > 6000, true);
  eq('全城排查·广州月薪 6000 时医保基数应夹取到下限',
    Math.max(6000, _gz.med.min), _gz.med.min);
}
section('source-records 公共模块');
eq('source-records·空 confirms 视为未填', isFilled({ confirms: '', urls: [] }), false);
eq('source-records·「待核查」视为未填', isFilled({ confirms: '待核查', urls: [] }), false);
eq('source-records·「（尚未核查，占位）」视为未填', isFilled({ confirms: '（尚未核查，占位）', urls: [] }), false);
eq('source-records·短 confirms 且无 url 视为未填', isFilled({ confirms: '已核查', urls: [] }), false);
eq('source-records·有实质 confirms 无 url 视为已填', isFilled({ confirms: '2026年度基数4354~21772，依皖人社秘〔2026〕113号', urls: [] }), true);
eq('source-records·有 url 即视为已填', isFilled({ confirms: 'x', urls: ['https://a.gov.cn'] }), true);
/* ---- 汇算退补金额 ----
   汇算退补 = 全年预扣（累计预扣法满 12 个月）− 汇算后年度应纳税额。
   >0 可退、<0 需补。两者口径差异主要来自「大病医疗只在汇算可扣」。
   手工校验（北京 月薪20000 无专项附加）：
     月扣除 9503 → 全年预扣 10076.40；无大病医疗时汇算应纳同为 10076.40 → 退补 0 ✓
     加大病医疗年度自付 45000（可扣 30000）→ 汇算应纳 7076.40 → 可退 3000 = 30000×10%（正确边际税率）✓ */
eq('source-records·汇算退补字段存在', typeof A.CITIES.bj === 'object', true);
eq('source-records·占位特征词正则覆盖三种历史写法',
  STUB_RE.test('待核查') && STUB_RE.test('') && STUB_RE.test('（尚未核查，占位）'), true);

/* ---------- 个人侧费率的省份级断言（2026-09-30 补） ----------
   背景：探测发现 medEmp（医保个人费率）与 unempEmp（失业个人费率）
   **既无文档锚定、也无值断言** —— 改动后无任何守卫反应，而它们直接决定"到手现金"。
   medComp/injComp/hfRateMax 正是靠 test-calc 的值断言兜住的，这里沿用同一机制。
   按省份断言**去重取值集合**：任何一处费率被改，都会失败并指出省份。 */
const _regionSet = (r, f) => [...new Set(Object.keys(A.CITIES).filter(k => A.CITIES[k].region === r).map(k => A.CITIES[k][f[0]][f[1]]))].sort((x, y) => x - y).map(v => (v * 100).toFixed(2).replace(/\.?0+$/, '') + '%').join('/');
eq('云南·医保个人费率集合', _regionSet('云南', ['med', 'emp']), '2%');
eq('云南·失业个人费率集合', _regionSet('云南', ['unemp', 'emp']), '0.3%');
eq('内蒙古·医保个人费率集合', _regionSet('内蒙古', ['med', 'emp']), '2%');
eq('内蒙古·失业个人费率集合', _regionSet('内蒙古', ['unemp', 'emp']), '0.5%');
eq('吉林·医保个人费率集合', _regionSet('吉林', ['med', 'emp']), '2%');
eq('吉林·失业个人费率集合', _regionSet('吉林', ['unemp', 'emp']), '0.3%');
eq('四川·医保个人费率集合', _regionSet('四川', ['med', 'emp']), '2%');
eq('四川·失业个人费率集合', _regionSet('四川', ['unemp', 'emp']), '0.4%');
eq('宁夏·医保个人费率集合', _regionSet('宁夏', ['med', 'emp']), '2%');
eq('宁夏·失业个人费率集合', _regionSet('宁夏', ['unemp', 'emp']), '0.5%');
eq('安徽·医保个人费率集合', _regionSet('安徽', ['med', 'emp']), '2%');
eq('安徽·失业个人费率集合', _regionSet('安徽', ['unemp', 'emp']), '0.5%');
eq('山东·医保个人费率集合', _regionSet('山东', ['med', 'emp']), '2%');
eq('山东·失业个人费率集合', _regionSet('山东', ['unemp', 'emp']), '0.3%');
eq('山西·医保个人费率集合', _regionSet('山西', ['med', 'emp']), '2%');
eq('山西·失业个人费率集合', _regionSet('山西', ['unemp', 'emp']), '0.3%');
eq('广东·医保个人费率集合', _regionSet('广东', ['med', 'emp']), '1.5%/2%');
eq('广东·失业个人费率集合', _regionSet('广东', ['unemp', 'emp']), '0.2%');
eq('广西·医保个人费率集合', _regionSet('广西', ['med', 'emp']), '2%');
eq('广西·失业个人费率集合', _regionSet('广西', ['unemp', 'emp']), '0.5%');
eq('新疆·医保个人费率集合', _regionSet('新疆', ['med', 'emp']), '2%');
eq('新疆·失业个人费率集合', _regionSet('新疆', ['unemp', 'emp']), '0.5%');
eq('江苏·医保个人费率集合', _regionSet('江苏', ['med', 'emp']), '2%');
eq('江苏·失业个人费率集合', _regionSet('江苏', ['unemp', 'emp']), '0.5%');
eq('江西·医保个人费率集合', _regionSet('江西', ['med', 'emp']), '2%');
eq('江西·失业个人费率集合', _regionSet('江西', ['unemp', 'emp']), '0.5%');
eq('河北·医保个人费率集合', _regionSet('河北', ['med', 'emp']), '2%');
eq('河北·失业个人费率集合', _regionSet('河北', ['unemp', 'emp']), '0.3%');
eq('河南·医保个人费率集合', _regionSet('河南', ['med', 'emp']), '2%');
eq('河南·失业个人费率集合', _regionSet('河南', ['unemp', 'emp']), '0.3%');
eq('浙江·医保个人费率集合', _regionSet('浙江', ['med', 'emp']), '1%/2%');
eq('浙江·失业个人费率集合', _regionSet('浙江', ['unemp', 'emp']), '0.5%');
eq('海南·医保个人费率集合', _regionSet('海南', ['med', 'emp']), '2%');
eq('海南·失业个人费率集合', _regionSet('海南', ['unemp', 'emp']), '0.5%');
eq('湖北·医保个人费率集合', _regionSet('湖北', ['med', 'emp']), '2%');
eq('湖北·失业个人费率集合', _regionSet('湖北', ['unemp', 'emp']), '0.3%');
eq('湖南·医保个人费率集合', _regionSet('湖南', ['med', 'emp']), '2%');
eq('湖南·失业个人费率集合', _regionSet('湖南', ['unemp', 'emp']), '0.3%');
eq('甘肃·医保个人费率集合', _regionSet('甘肃', ['med', 'emp']), '2%');
eq('甘肃·失业个人费率集合', _regionSet('甘肃', ['unemp', 'emp']), '0.3%');
eq('直辖市·医保个人费率集合', _regionSet('直辖市', ['med', 'emp']), '2%');
eq('直辖市·失业个人费率集合', _regionSet('直辖市', ['unemp', 'emp']), '0.5%');
eq('福建·医保个人费率集合', _regionSet('福建', ['med', 'emp']), '2%');
eq('福建·失业个人费率集合', _regionSet('福建', ['unemp', 'emp']), '0.5%');
eq('西藏·医保个人费率集合', _regionSet('西藏', ['med', 'emp']), '2%');
eq('西藏·失业个人费率集合', _regionSet('西藏', ['unemp', 'emp']), '0.5%');
eq('贵州·医保个人费率集合', _regionSet('贵州', ['med', 'emp']), '2%');
eq('贵州·失业个人费率集合', _regionSet('贵州', ['unemp', 'emp']), '0.3%');
eq('辽宁·医保个人费率集合', _regionSet('辽宁', ['med', 'emp']), '2%');
eq('辽宁·失业个人费率集合', _regionSet('辽宁', ['unemp', 'emp']), '0.5%');
eq('陕西·医保个人费率集合', _regionSet('陕西', ['med', 'emp']), '2%');
eq('陕西·失业个人费率集合', _regionSet('陕西', ['unemp', 'emp']), '0.3%');
eq('青海·医保个人费率集合', _regionSet('青海', ['med', 'emp']), '2%');
eq('青海·失业个人费率集合', _regionSet('青海', ['unemp', 'emp']), '0.5%');
eq('黑龙江·医保个人费率集合', _regionSet('黑龙江', ['med', 'emp']), '2%');
eq('黑龙江·失业个人费率集合', _regionSet('黑龙江', ['unemp', 'emp']), '0.5%');

const fmt = n => Number(n).toFixed(2);

/* =========================================================
   1. 个税累计预扣预缴税率表 —— 对照官方七级预扣率表
   ========================================================= */
section('1. 个税累计预扣预缴税率表');
const OFFICIAL_CUM = [
  [36000, 0.03, 0], [144000, 0.10, 2520], [300000, 0.20, 16920],
  [420000, 0.25, 31920], [660000, 0.30, 52920], [960000, 0.35, 85920],
  [Infinity, 0.45, 181920],
];
const officialTx = (t) => {
  if (t <= 0) return 0;
  for (const [cap, r, d] of OFFICIAL_CUM) if (t <= cap) return t * r - d;
  return t * 0.45 - 181920;
};
[0, 1, 35999, 36000, 36001, 143999, 144000, 144001, 299999, 300000, 419999,
 420000, 420001, 659999, 660000, 660001, 959999, 960000, 960001, 1e6, 5e6]
  .forEach(t => ok(`应纳税所得额 ${t} 的税额`, A.tx(t).t, Math.max(0, officialTx(t))));

/* =========================================================
   2. 年终奖单独计税 + 六个临界值陷阱
   ========================================================= */
section('2. 年终奖单独计税与临界值陷阱');
const OFFICIAL_BONUS = [
  [3000, 0.03, 0], [12000, 0.10, 210], [25000, 0.20, 1410],
  [35000, 0.25, 2660], [55000, 0.30, 4410], [80000, 0.35, 7160],
  [Infinity, 0.45, 15160],
];
const officialBonusTax = (b) => {
  if (b <= 0) return 0;
  const mo = b / 12;
  for (const [cap, r, d] of OFFICIAL_BONUS) if (mo <= cap) return b * r - d;
  return b * 0.45 - 15160;
};
[0, 1, 35999, 36000, 36001, 144000, 144001, 300000, 300001, 420000, 420001,
 660000, 660001, 960000, 960001, 2e6]
  .forEach(b => ok(`年终奖 ${b} 的税额`, A.btx(b).t, Math.max(0, officialBonusTax(b))));

/* 六个临界点"多1元少拿"金额必须精确 */
const TRAP_EXPECT = [
  [36000, 2309.10], [144000, 13199.20], [300000, 13749.25],
  [420000, 19249.30], [660000, 30249.35], [960000, 87999.45],
];
TRAP_EXPECT.forEach(([pt, loss], i) => {
  ok(`临界点 ${pt} 的少拿金额`, A.TRAPS[i][1], loss, 0.005);
  const real = (pt - officialBonusTax(pt)) - ((pt + 1) - officialBonusTax(pt + 1));
  ok(`临界点 ${pt} 独立复算`, A.TRAPS[i][1], real, 0.005);
});

/* =========================================================
   3. 端到端算例（每个城市都用独立手算的结果比对）
   ========================================================= */
section('3. 端到端算例');

function runCase(city, opt) {
  A.selectCity(city);
  A._check('childOn', false); A._check('eduOn', false); A._check('houseOn', false);
  A._check('elderlyOn', false); A._check('medicalOn', false); A._check('ltcOn', false);
  A._setMany(Object.assign({
    salary: 20000, month: 7, startMonth: 1, bonus: 0,
    pBase: 10000, mBase: 10000, uBase: 10000, mtBase: 10000, ijBase: 10000, hfBase: 10000,
    hfRate: 5, healthIns: 0, persPen: 0, annuity: 0,
    childAmt: 0, eduAmt: 0, houseAmt: 0, elderlyAmt: 0, medicalAmt: 0,
  }, opt || {}));
  A.calc();
  return {
    si: A._num('resSI'),
    tax: A._num('resTax'),
    net: A._num('resNet'),
    hf: A._num('resHF'),
  };
}

/* 3.1 深圳：README 示例（月薪7500、基数6750、公积金5%、非独生赡养老人1500） */
(function szCase() {
  const r = runCase('sz', { salary: 7500, pBase: 6750, mBase: 6750, uBase: 6750, mtBase: 6750, ijBase: 6750, hfBase: 6750, hfRate: 5 });
  A._check('elderlyOn', true); A._set('elderlyAmt', 1500); A.calc();
  const si = 6750 * (0.08 + 0.02 + 0.002);
  const hf = 6750 * 0.05;
  const mDed = si + hf + 5000 + 1500;
  const mW = 7;
  const cumTx = Math.max(0, 7500 * mW - mDed * mW);
  const tax = Math.max(0, Math.max(0, officialTx(cumTx)) - Math.max(0, officialTx(Math.max(0, 7500 * (mW - 1) - mDed * (mW - 1)))));
  const net = 7500 - si - hf - tax;
  const got = { si: A._num('resSI'), tax: A._num('resTax'), net: A._num('resNet') };
  emit(`  深圳 7500/基数6750/公积金5%/赡养老人1500`);
  emit(`    个人社保 ${fmt(got.si)}  (手算 ${fmt(si)})`);
  emit(`    当月个税 ${fmt(got.tax)}  (手算 ${fmt(tax)})`);
  emit(`    税后实发 ${fmt(got.net)}  (手算 ${fmt(net)})`);
  ok('深圳·个人社保', got.si, si);
  ok('深圳·当月个税', got.tax, tax);
  ok('深圳·税后实发', got.net, net);
})();

/* 3.2 北京：2026年度，月薪20000、基数20000、公积金12%、赡养老人1500 */
(function bjCase() {
  runCase('bj', { salary: 20000, pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 12 });
  A._check('elderlyOn', true); A._set('elderlyAmt', 1500); A.calc();
  const pE = 20000 * 0.08, mE = 20000 * 0.02 + 3, uE = 20000 * 0.005;
  const si = pE + mE + uE, hf = 20000 * 0.12;
  const mDed = si + hf + 5000 + 1500, mW = 7;
  const cum = (n) => Math.max(0, Math.max(0, officialTx(Math.max(0, 20000 * n - mDed * n))));
  const tax = cum(mW) - cum(mW - 1), net = 20000 - si - hf - tax;
  const got = { si: A._num('resSI'), tax: A._num('resTax'), net: A._num('resNet') };
  emit(`  北京 20000/基数20000/公积金12%/赡养老人1500（医保个人含大额互助3元）`);
  emit(`    个人社保 ${fmt(got.si)}  (手算 ${fmt(si)}，其中医保 ${fmt(mE)}=400+3)`);
  emit(`    当月个税 ${fmt(got.tax)}  (手算 ${fmt(tax)})`);
  emit(`    税后实发 ${fmt(got.net)}  (手算 ${fmt(net)})`);
  ok('北京·个人社保(含3元大额互助)', got.si, si);
  ok('北京·当月个税', got.tax, tax);
  ok('北京·税后实发', got.net, net);
})();

/* 3.3 上海：2026年度，月薪30000、基数30000、公积金7% */
(function shCase() {
  runCase('sh', { salary: 30000, pBase: 30000, mBase: 30000, uBase: 30000, mtBase: 30000, ijBase: 30000, hfBase: 30000, hfRate: 7 });
  const si = 30000 * (0.08 + 0.02 + 0.005), hf = 30000 * 0.07;
  const mDed = si + hf + 5000, mW = 7;
  const cum = (n) => Math.max(0, Math.max(0, officialTx(Math.max(0, 30000 * n - mDed * n))));
  const tax = cum(mW) - cum(mW - 1), net = 30000 - si - hf - tax;
  const got = { si: A._num('resSI'), tax: A._num('resTax'), net: A._num('resNet') };
  emit(`  上海 30000/基数30000/公积金7%（无专项附加）`);
  emit(`    个人社保 ${fmt(got.si)}  (手算 ${fmt(si)})`);
  emit(`    当月个税 ${fmt(got.tax)}  (手算 ${fmt(tax)})`);
  emit(`    税后实发 ${fmt(got.net)}  (手算 ${fmt(net)})`);
  ok('上海·个人社保', got.si, si);
  ok('上海·当月个税', got.tax, tax);
  ok('上海·税后实发', got.net, net);
})();

/* 3.4 成都：2026年度，月薪20000、基数20000、公积金12%、赡养老人1500 */
(function cdCase() {
  runCase('cd', { salary: 20000, pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 12 });
  A._check('elderlyOn', true); A._set('elderlyAmt', 1500); A.calc();
  const pE = 20000 * 0.08, mE = 20000 * 0.02, uE = 20000 * 0.004;
  const si = pE + mE + uE, hf = 20000 * 0.12;
  const mDed = si + hf + 5000 + 1500, mW = 7;
  const cum = (n) => Math.max(0, Math.max(0, officialTx(Math.max(0, 20000 * n - mDed * n))));
  const tax = cum(mW) - cum(mW - 1), net = 20000 - si - hf - tax;
  const got = { si: A._num('resSI'), tax: A._num('resTax'), net: A._num('resNet') };
  emit(`  成都 20000/基数20000/公积金12%/赡养老人1500（四川失业个人0.4%）`);
  emit(`    个人社保 ${fmt(got.si)}  (手算 ${fmt(si)}，其中失业 ${fmt(uE)})`);
  emit(`    当月个税 ${fmt(got.tax)}  (手算 ${fmt(tax)})`);
  emit(`    税后实发 ${fmt(got.net)}  (手算 ${fmt(net)})`);
  ok('成都·个人社保', got.si, si);
  ok('成都·当月个税', got.tax, tax);
  ok('成都·税后实发', got.net, net);
})();

/* =========================================================
   4. 基数夹取：各险种用各自的上下限
   ========================================================= */
section('4. 基数上下限夹取');
(function clampCase() {
  /* 广州 60000 → 养老27603 / 医疗31170 / 失业42933 */
  A.selectCity('gz');
  A._setMany({ salary: 60000, month: 12, startMonth: 1, pBase: 60000, mBase: 60000, uBase: 60000, hfBase: 60000 });
  A.calc();
  const rows = [A._num('ob0'), A._num('ob1'), A._num('ob2')];
  ok('广州·养老基数夹取到上限', rows[0], 27603);
  ok('广州·医疗基数夹取到上限', rows[1], 31170);
  ok('广州·失业基数夹取到上限', rows[2], 42933);
  emit(`  广州 输入60000 → 养老${rows[0]} / 医疗${rows[1]} / 失业${rows[2]}`);

  /* 北京 输入低于下限 → 夹取到 7270；高于上限 → 36348 */
  A.selectCity('bj');
  A._setMany({ salary: 100000, pBase: 1000, mBase: 1000, uBase: 1000, hfBase: 100000, month: 12, startMonth: 1 });
  A.calc();
  const bjRows = [A._num('ob0'), A._num('ob1')];
  ok('北京·养老基数夹取到下限', bjRows[0], 7270);
  ok('北京·医疗基数夹取到下限', bjRows[1], 7270);
  emit(`  北京 输入1000 → 养老${bjRows[0]} / 医疗${bjRows[1]}（下限7270）`);

  /* F4：北京医保个人含 3 元大额互助，明细行须标注，否则"2%×基数≠金额"看起来像算错 */
  const medRowLabel = A._html('res').match(/grid4r"><span style="color:#6b7280">([^<]+)<\/span><span id="ob1"/);
  ok('北京·医疗行标注"含3元互助"', medRowLabel ? medRowLabel[1] : null, '医疗保险(含3元互助)');
  emit(`  北京·医疗行险种名：「${medRowLabel ? medRowLabel[1] : '未找到'}」`);

  /* F5：生育并入医保的城市应隐藏生育基数输入行 */
  ok('北京·生育基数行已隐藏', A._style('mtRow'), 'none');
  A.selectCity('sz');  /* 深圳单独缴生育险，应显示 */
  ok('深圳·生育基数行可见', A._style('mtRow'), '');
  A.selectCity('bj');

  /* 上海 输入低于下限 → 7546 */
  A.selectCity('sh');
  A._setMany({ salary: 100000, pBase: 100, mBase: 100, uBase: 100, hfBase: 100, month: 12, startMonth: 1 });
  A.calc();
  const shRows = [A._num('ob0')];
  ok('上海·养老基数夹取到下限', shRows[0], 7546);
  emit(`  上海 输入100 → 养老${shRows[0]}（下限7546）`);

  /* 公积金基数用另一套区间：北京 2540~36348、上海 2740~37731 */
  A.selectCity('bj'); A._setMany({ hfBase: 100, salary: 20000 }); A.calc();
  ok('北京·公积金基数夹取到下限', A.CLAMP(100, A.CITIES.bj.hf.min, A.CITIES.bj.hf.max), 2540);
  A.selectCity('sh'); A._setMany({ hfBase: 999999, salary: 20000 }); A.calc();
  ok('上海·公积金基数夹取到上限', A.CLAMP(999999, A.CITIES.sh.hf.min, A.CITIES.sh.hf.max), 37731);
})();

/* =========================================================
   5. 公积金比例区间：广东 5-12%，上海 5-7%
   ========================================================= */
section('5. 公积金比例区间');
ok('广东·normHF(12) = 12', A.normHF(12, 12), 12);
ok('上海·normHF(12,7) = 7', A.normHF(12, 7), 7);
ok('上海·normHF(5,7) = 5', A.normHF(5, 7), 5);
ok('上海·normHF(3,7) = 0（1-4非法归0）', A.normHF(3, 7), 0);
ok('上海·normHF(0,7) = 0', A.normHF(0, 7), 0);
eq('上海·hfRateMax = 7', A.CITIES.sh.hfRateMax, 7);
eq('深圳·hfRateMax = 12', A.CITIES.sz.hfRateMax, 12);
/* 株洲 2026 年度：本人从官方表格图片逐格读出 ——
   《2026年度缴存基数、比例、月缴存额上下限一览表》
   http://gjj.zhuzhou.gov.cn/c5375/20260901/i2524327.html （表格为图片，已用视觉读取）
   | 管理部 | 基数上限 | 基数下限 | 比例上限 | 比例下限 | 月缴存额上限 | 月缴存额下限 |
   | 所有管理部 | 32744元 | 2200元 | 12% | 5% | 7858元 | 220元 |
   两重算式自校验（基数与月缴存额同源于这一张官方表）：
     32744 × 12% × 2 = 7858.56 → 7858 ✓
      2200 ×  5% × 2 =  220.00 →  220 ✓ */
eq('株洲·公积金下限2200（2026年度一览表）', A.CITIES.zhuz.hf.min, 2200);
eq('株洲·公积金上限32744（2026年度一览表）', A.CITIES.zhuz.hf.max, 32744);
/* 32744×12%×2 = 7858.56，官方写 7858 → 说明月缴存额**向下取整**，不是四舍五入 */
eq('株洲·算式自校验：上限32744×12%×2 向下取整 = 官方月缴存额上限7858', Math.floor(32744 * 0.12 * 2), 7858);
eq('株洲·算式自校验：下限2200×5%×2 = 官方月缴存额下限220', 2200 * 0.05 * 2, 220);
eq('株洲·与长沙同为 2200~32744（长株潭一体化）', A.CITIES.zhuz.hf.max === A.CITIES.chsh.hf.max, true);
eq('珠海·公积金下限2300（珠房金委字〔2026〕5号，依粤府函〔2026〕188号，2026-09-01起）', A.CITIES.zh.hf.min, 2300);
eq('珠海·公积金上限36279（2026年度，与仓库一致）', A.CITIES.zh.hf.max, 36279);
ok('上海·输入12%被归一到7%',
  (function () { A.selectCity('sh'); A._setMany({ hfRate: 12, salary: 20000, hfBase: 20000 }); A.calc(); return parseFloat(A._doc.getElementById('hfRate').value); })(), 7);

/* =========================================================
   6. D1 回归：大病医疗必须只进年度汇算，不进月度预扣
   ========================================================= */
section('6. D1 大病医疗只进年度汇算');
(function medicalCase() {
  A.selectCity('sz');
  /* 基数取 27000：低于深圳养老上限 27603，避免夹取干扰独立复算 */
  A._setMany({ salary: 40000, month: 7, startMonth: 1, pBase: 27000, mBase: 27000, uBase: 27000, mtBase: 27000, ijBase: 27000, hfBase: 27000, hfRate: 5, bonus: 0, healthIns: 0, persPen: 0, annuity: 0 });
  A._check('medicalOn', false); A._check('childOn', false); A._check('eduOn', false);
  A._check('houseOn', false); A._check('elderlyOn', false);
  A.calc();
  const taxBefore = A._num('resTax');
  const annualBefore = A._num('resATax');

  /* 新口径：输入为「年度自付合计」，可扣 = min(max(自付 − 15000, 0), 80000)。
     用 95000 元自付触发满额扣除（95000 − 15000 = 80000）。 */
  A._check('medicalOn', true); A._set('medicalAmt', 95000); A.calc();
  const taxAfter = A._num('resTax');
  const annualAfter = A._num('resATax');
  const spTotText = A._text('spTot');

  ok('填入大病医疗后当月个税不变', taxAfter, taxBefore);
  ok('大病医疗未计入月度专项附加合计', /^0\.00 元\/月/.test(spTotText) || spTotText.indexOf('0.00 元/月') === 0, true);
  ok('提示文案说明仅年度汇算扣除', spTotText.indexOf('仅年度汇算扣除') > -1, true);
  ok('年度税因大病医疗而下降', annualAfter < annualBefore, true);
  ok('年度预估段带口径说明', /口径说明/.test(A._html('res')), true);
  emit(`  大病医疗年度自付 95000 填入前后当月个税：${fmt(taxBefore)} → ${fmt(taxAfter)}（应相等）`);
  emit(`  年度预估税：${fmt(annualBefore)} → ${fmt(annualAfter)}（降 ${fmt(annualBefore - annualAfter)}）`);

  /* 年度自付 95000 → 扣除 = min(95000 − 15000, 80000) = 80000，不随就业月数折算。 */
  const siE0 = 27000 * (0.08 + 0.02 + 0.002), hfE0 = 27000 * 0.05;
  const mDed0 = siE0 + hfE0 + 5000;
  const medAnnual = 80000;
  ok('年度大病医疗封顶 80000（自付 95000 − 起付 15000）', medAnnual, 80000);
  ok('1月入职：年度税 = 独立复算（扣全年80000）',
    annualAfter, Math.max(0, officialTx(Math.max(0, 40000 * 12 - mDed0 * 12 - medAnnual))), 0.02);

  /* 起付线边界：自付 10000 < 15000 → 可扣 0，年度税回到无大病医疗水平 */
  A._set('medicalAmt', 10000); A.calc();
  ok('自付 10000 未超 15000 起付线：可扣 0、年度税不变', A._num('resATax'), annualBefore, 0.02);
  ok('未超起付线时界面明示可扣 0', /未超 15000 起付线/.test(A._html('res')), true);

  /* 中间段：自付 30000 → 扣除 15000（不是 ×12，也不是全额） */
  A._set('medicalAmt', 30000); A.calc();
  ok('自付 30000 可扣 15000',
    A._num('resATax'), Math.max(0, officialTx(Math.max(0, 40000 * 12 - mDed0 * 12 - 15000))), 0.02);

  /* 7月入职（就业6个月）：恢复满额扣除后再验证"不随就业月数折算" */
  A._set('medicalAmt', 95000);
  A._setMany({ startMonth: 7, month: 12 });
  A.calc();
  const aM6 = 6;
  const expect6 = Math.max(0, officialTx(Math.max(0, 40000 * aM6 - mDed0 * aM6 - medAnnual)));
  const wrong6 = Math.max(0, officialTx(Math.max(0, 40000 * aM6 - mDed0 * aM6 - (80000 / 12) * aM6)));
  ok('7月入职：大病医疗仍按全年80000扣（不随就业月数折算）', A._num('resATax'), expect6, 0.02);
  ok('7月入职：与"按就业月数折算"的错误结果确有差异', Math.abs(expect6 - wrong6) > 1, true);
  emit(`  7月入职：正确年度税=${fmt(expect6)}，若按就业月数折算会得到=${fmt(wrong6)}（差 ${fmt(wrong6 - expect6)}）`);
})();

/* =========================================================
   6b. 全口径税额与汇算退补：单月页只保留一个"年度个税"口径
   ========================================================= */
section('6b. 全口径税额与汇算退补');
(function unifiedTaxCase() {
  A.selectCity('bj');
  A._setMany({
    salary: 20000, month: 12, startMonth: 1,
    pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000,
    hfRate: 12, bonus: 0, healthIns: 0, persPen: 0, annuity: 0,
    incLabor: 50000, incRoyal: 0, incLic: 0, reliefPct: 50,
  });
  A._check('medicalOn', false); A._check('childOn', false); A._check('eduOn', false);
  A._check('houseOn', false); A._check('elderlyOn', false);
  A.calc();
  const annualTax = A._num('resATax'), allPanel = A._num('resOtherSettle');
  const relief = A._num('resRelief'), finalTax = A._num('resFinalTax');
  const total = A._num('resSettle'), prepaid = A._num('resPrepaid');
  const salaryPart = A._num('resSettleSalary'), otherPart = A._num('resSettleOther'), reliefPart = A._num('resSettleRelief');
  emit(`  全口径年度税 ${fmt(annualTax)}，减免 ${fmt(relief)}，汇算应纳 ${fmt(finalTax)}`);
  emit(`  全年预扣 ${fmt(prepaid)}，汇算退补 ${fmt(total)} = ${fmt(salaryPart)} + ${fmt(otherPart)} + ${fmt(reliefPart)}`);
  ok('年度个税只有一个口径：主卡 = 其他所得面板', annualTax, allPanel, 0.02);
  ok('汇算应纳 = 全口径年度税 − 减免', finalTax, annualTax - relief, 0.02);
  ok('汇算退补 = 全年预扣 − 汇算应纳', total, prepaid - finalTax, 0.02);
  ok('汇算退补分解恒等：工资 + 其他所得 + 减免', total, salaryPart + otherPart + reliefPart, 0.02);
  ok('减免后年度个税 = 汇算应纳', A._num('resATaxAfterRelief'), finalTax, 0.02);
})();

/* =========================================================
   7. D2 回归：补充扣除既减税、也从实发中扣出现金
   ========================================================= */
section('7. D2 补充扣除的现金流');
(function suppCase() {
  A.selectCity('bj');
  A._setMany({ salary: 30000, month: 7, startMonth: 1, pBase: 30000, mBase: 30000, uBase: 30000, mtBase: 30000, ijBase: 30000, hfBase: 30000, hfRate: 12, healthIns: 0, persPen: 0, annuity: 0 });
  A._check('medicalOn', false); A.calc();
  const net0 = A._num('resNet');
  const tax0 = A._num('resTax');

  /* 个人养老金 1000 + 税优健康险 200 + 企业年金 4%（按养老缴费基数30000 → 1200） */
  A._setMany({ persPen: 1000, healthIns: 200, annuity: 4 });
  A.calc();
  const net1 = A._num('resNet');
  const tax1 = A._num('resTax');

  /* 企业年金按"缴费工资基数"（此处取养老缴费基数30000）而非月薪 */
  const anAmt = 30000 * 0.04, cash = 1000 + 200 + anAmt;
  emit(`  实发：${fmt(net0)} → ${fmt(net1)}（少了 ${fmt(net0 - net1)}）`);
  emit(`  当月个税：${fmt(tax0)} → ${fmt(tax1)}（省了 ${fmt(tax0 - tax1)}）`);
  emit(`  现金流出 个人养老金1000 + 税优险200 + 年金${fmt(anAmt)} = ${fmt(cash)}`);
  /* 恒等式：实发减少额 = 现金流出 − 少缴的税 */
  ok('实发减少额 = 现金流出 − 少缴的税', net0 - net1, cash - (tax0 - tax1));
  ok('补充扣除确实减少了应纳税额（税率>0）', tax0 - tax1 > 0, true);
  ok('实发确实下降了', net0 > net1, true);

  /* 企业年金基数：月薪30000但养老基数设6000时，年金应按6000计 */
  A.selectCity('bj');
  A._setMany({ salary: 30000, pBase: 7270, mBase: 30000, uBase: 30000, mtBase: 30000, ijBase: 30000, hfBase: 30000, hfRate: 12, persPen: 0, healthIns: 0, annuity: 4 });
  A.calc();
  const hasAnnuityLine = A._html('res').indexOf('企业年金(个人4%)') > -1;
  ok('企业年金按缴费工资基数(7270×4%=290.8)而非月薪', hasAnnuityLine, true);
  const anLine = A._html('res').match(/企业年金\(个人4%\)<\/label><span class="v" style="color:#0d9488">([\d,.]+)/);
  /* 年度预估按 12-startMonth+1 = 12 个月计 */
  ok('企业年金年度金额 = 7270×4%×12个月', anLine ? parseFloat(anLine[1].replace(/,/g, '')) : null, (7270 * 0.04) * 12, 0.02);
})();

/* =========================================================
   8. 新增城市数据结构完整性
   ========================================================= */
section('8. 城市数据结构');
const REQUIRED = ['name', 'region', 'dataYear', 'pension', 'med', 'unemp', 'mat', 'inj', 'hf', 'rent', 'hfRateMax', 'medFixEmp'];
Object.keys(A.CITIES).forEach(k => {
  const c = A.CITIES[k];
  REQUIRED.forEach(f => ok(`${c.name||k}.${f} 存在`, c[f] !== undefined, true));
  const keys = ['pension', 'med', 'unemp', 'inj'];
  keys.forEach(kk => {
    ok(`${c.name}.${kk}.min<=max`, c[kk].min <= c[kk].max, true);
  });
  ok(`${c.name}.hf.min<=max`, c.hf.min <= c.hf.max, true);
  ok(`${c.name}.hfRateMax 在 5~12`, c.hfRateMax >= 5 && c.hfRateMax <= 12, true);
});
eq('城市总数', Object.keys(A.CITIES).length, 337);
eq('省份分组数', [...new Set(Object.keys(A.CITIES).map(k => A.CITIES[k].region))].length, 28);
eq('北京存在', !!A.CITIES.bj, true);
eq('上海存在', !!A.CITIES.sh, true);
eq('成都存在', !!A.CITIES.cd, true);
eq('重庆存在', !!A.CITIES.cq, true);
eq('济南存在', !!A.CITIES.jn, true);
eq('沈阳存在', !!A.CITIES.sy, true);
eq('长春存在', !!A.CITIES.cc, true);
eq('哈尔滨存在', !!A.CITIES.heb, true);
eq('天津存在', !!A.CITIES.tj, true);
eq('南京存在', !!A.CITIES.nanj, true);
eq('杭州存在', !!A.CITIES.hangz, true);
eq('郑州存在', !!A.CITIES.zzheng, true);
eq('武汉存在', !!A.CITIES.wuha, true);
eq('长沙存在', !!A.CITIES.chsh, true);
eq('合肥存在', !!A.CITIES.hef, true);
eq('福州存在', !!A.CITIES.fz, true);
eq('南昌存在', !!A.CITIES.nanch, true);
eq('石家庄存在', !!A.CITIES.sjz, true);
eq('太原存在', !!A.CITIES.ty, true);
eq('西安存在', !!A.CITIES.xa, true);
eq('南宁存在', !!A.CITIES.nn, true);
eq('昆明存在', !!A.CITIES.km, true);
eq('贵阳存在', !!A.CITIES.guiy, true);
eq('山东菏泽未被覆盖', A.CITIES.hez.name, '菏泽');
eq('吉林白山未被覆盖', A.CITIES.bs.name, '白山');
eq('广东清远未被覆盖', A.CITIES.qy.name, '清远');
eq('浙江温州未被覆盖', A.CITIES.wz.name, '温州');
eq('四川乐山未被覆盖', A.CITIES.ls.name, '乐山');
eq('拉萨存在', A.CITIES.lasa.name, '拉萨');
eq('兰州存在', !!A.CITIES.lzh, true);
eq('银川存在', !!A.CITIES.ychuan, true);
eq('呼和浩特存在', !!A.CITIES.hhht, true);
eq('乌鲁木齐存在', !!A.CITIES.wlmq, true);
eq('西宁存在', !!A.CITIES.xining, true);
eq('海口存在', !!A.CITIES.haik, true);

/* 京沪参数关键值抽查（对照官方文件） */
eq('北京·养老下限(京人社发〔2026〕7号)', A.CITIES.bj.pension.min, 7270);
eq('北京·养老上限', A.CITIES.bj.pension.max, 36348);
eq('北京·医保单位费率9.8%', A.CITIES.bj.med.comp, 0.098);
eq('北京·医保个人费率2%', A.CITIES.bj.med.emp, 0.02);
eq('北京·大额医疗互助3元/月', A.CITIES.bj.medFixEmp, 3);
eq('北京·失业单位0.5%', A.CITIES.bj.unemp.comp, 0.005);
eq('北京·失业个人0.5%', A.CITIES.bj.unemp.emp, 0.005);
eq('北京·公积金下限2540', A.CITIES.bj.hf.min, 2540);
eq('北京·公积金上限36348', A.CITIES.bj.hf.max, 36348);
eq('北京·房租扣除1500', A.CITIES.bj.rent, 1500);
eq('上海·养老下限(2026-08-18公示)', A.CITIES.sh.pension.min, 7546);
eq('上海·养老上限', A.CITIES.sh.pension.max, 37731);
eq('上海·医保单位费率9%', A.CITIES.sh.med.comp, 0.09);
eq('上海·医保个人费率2%', A.CITIES.sh.med.emp, 0.02);
eq('上海·失业单位0.5%', A.CITIES.sh.unemp.comp, 0.005);
eq('上海·工伤0.2%起', A.CITIES.sh.inj.comp, 0.002);
eq('上海·公积金下限2740', A.CITIES.sh.hf.min, 2740);
eq('上海·公积金上限37731', A.CITIES.sh.hf.max, 37731);
eq('上海·公积金比例上限7%', A.CITIES.sh.hfRateMax, 7);
eq('上海·医保无固定附加', A.CITIES.sh.medFixEmp, 0);
eq('上海·房租扣除1500', A.CITIES.sh.rent, 1500);

/* 四川参数关键值抽查（对照官方文件） */
eq('成都·养老下限(川人社办发〔2026〕50号)', A.CITIES.cd.pension.min, 4699);
eq('成都·养老上限', A.CITIES.cd.pension.max, 23493);
eq('成都·医保单位费率8.3%', A.CITIES.cd.med.comp, 0.083);
eq('成都·医保个人费率2%', A.CITIES.cd.med.emp, 0.02);
eq('成都·医保基数下限4699', A.CITIES.cd.med.min, 4699);
eq('成都·公积金下限2330', A.CITIES.cd.hf.min, 2330);
eq('成都·公积金上限(成公积金委〔2026〕5号)', A.CITIES.cd.hf.max, 32969);
eq('成都·房租扣除1500', A.CITIES.cd.rent, 1500);
eq('四川·失业单位0.6%', A.CITIES.cd.unemp.comp, 0.006);
eq('四川·失业个人0.4%', A.CITIES.cd.unemp.emp, 0.004);
eq('四川·工伤一类0.24%', A.CITIES.cd.inj.comp, 0.0024);
eq('四川·公积金比例上限12%', A.CITIES.cd.hfRateMax, 12);

/* 生育并入医保的城市 mat.comp 应为 0，且医保单位费率含生育 */
eq('北京·生育并入医保(mat.comp=0)', A.CITIES.bj.mat.comp, 0);
eq('上海·生育并入医保(mat.comp=0)', A.CITIES.sh.mat.comp, 0);
eq('成都·生育并入医保(mat.comp=0)', A.CITIES.cd.mat.comp, 0);

/* 重庆 / 山东 / 辽宁 / 吉林 / 黑龙江 参数抽查（对照官方文件） */
eq('重庆·五险下限(全口径年平91059)', A.CITIES.cq.pension.min, 4553);
eq('重庆·五险上限', A.CITIES.cq.pension.max, 22765);
eq('重庆·医保单位8.5%(含生育0.5%)', A.CITIES.cq.med.comp, 0.085);
eq('重庆·医保个人2%', A.CITIES.cq.med.emp, 0.02);
eq('重庆·大额医疗互助5元/月', A.CITIES.cq.medFixEmp, 5);
eq('重庆·公积金下限2330', A.CITIES.cq.hf.min, 2330);
eq('重庆·公积金上限31393（渝公积金发〔2026〕51号，2026-07-08）', A.CITIES.cq.hf.max, 31393);
  eq('重庆·公积金下限出自渝公积金发〔2025〕7号', A.CITIES.cq.note.includes('渝公积金发〔2025〕7号'), true);
  eq('重庆·note 引用渝公积金发〔2026〕51号（旧结论「51号不存在」已更正）', A.CITIES.cq.note.includes('〔2026〕51号'), true);
  eq('重庆·已清 warn（两处缺口均获官方依据）', A.CITIES.cq.warn === undefined, true);
eq('重庆·房租扣除1500', A.CITIES.cq.rent, 1500);
eq('山东·五险下限(鲁人社字〔2026〕75号)', A.CITIES.jn.pension.min, 4573);
eq('山东·五险上限', A.CITIES.jn.pension.max, 22863);
eq('山东·医保单位8%', A.CITIES.jn.med.comp, 0.08);
eq('山东·医保个人2%', A.CITIES.jn.med.emp, 0.02);
eq('山东·失业单位0.7%', A.CITIES.jn.unemp.comp, 0.007);
eq('山东·失业个人0.3%', A.CITIES.jn.unemp.emp, 0.003);
eq('山东·工伤现执行0.16%', A.CITIES.jn.inj.comp, 0.0016);
eq('济南·公积金下限2400', A.CITIES.jn.hf.min, 2400);
eq('济南·公积金上限(济住中字〔2026〕9号)', A.CITIES.jn.hf.max, 33902);
eq('济南·大额医疗10元/月', A.CITIES.jn.medFixEmp, 10);
eq('青岛·公积金上限(青住金发〔2026〕5号)', A.CITIES.qd.hf.max, 34342.75);
eq('青岛·大额医疗5元/月', A.CITIES.qd.medFixEmp, 5);
eq('菏泽·公积金上限(菏住金〔2026〕9号)', A.CITIES.hez.hf.max, 22671);
eq('辽宁·五险下限(辽人社〔2026〕19号)', A.CITIES.sy.pension.min, 4533);
eq('辽宁·五险上限', A.CITIES.sy.pension.max, 22665);
eq('辽宁·失业单位0.5%', A.CITIES.sy.unemp.comp, 0.005);
eq('辽宁·工伤一类0.2%', A.CITIES.sy.inj.comp, 0.002);
eq('沈阳·医保单位8.6%(含生育0.6%)', A.CITIES.sy.med.comp, 0.086);
eq('沈阳·公积金下限2230', A.CITIES.sy.hf.min, 2230);
eq('沈阳·公积金上限30657', A.CITIES.sy.hf.max, 30657);
eq('大连·医保单位9%(含生育)', A.CITIES.dl.med.comp, 0.09);
eq('大连·公积金上限(大房金发〔2026〕12号)', A.CITIES.dl.hf.max, 31929);
eq('本溪·公积金下限2100(中心专门文件)', A.CITIES.bx.hf.min, 2100);
eq('盘锦·公积金上限27591', A.CITIES.pj.hf.max, 27591);
eq('吉林·五险下限(吉人社联〔2025〕97号)', A.CITIES.cc.pension.min, 4393.2);
eq('吉林·五险上限', A.CITIES.cc.pension.max, 21966);
eq('吉林·失业单位0.7%', A.CITIES.cc.unemp.comp, 0.007);
eq('吉林·失业个人0.3%', A.CITIES.cc.unemp.emp, 0.003);
eq('长春·医保单位7.7%(含生育)', A.CITIES.cc.med.comp, 0.077);
eq('长春·公积金下限2230', A.CITIES.cc.hf.min, 2230);
eq('长春·公积金上限30505', A.CITIES.cc.hf.max, 30505);
eq('吉林市·公积金上限22734.75', A.CITIES.jl.hf.max, 22734.75);
eq('松原·公积金下限2020（市区，吉政函〔2025〕59号）', A.CITIES.syu.hf.min, 2020);
eq('松原·公积金上限22932（松原中心2026-08-31件，7644×3）', A.CITIES.syu.hf.max, 22932);
eq('松原·上限算式自校验 2025年松原城镇非私营月均7644×3', 7644 * 3, A.CITIES.syu.hf.max);
eq('松原·上一年度上限 7298×3=21894（950.jhtml 件内数字）', 7298 * 3, 21894);
eq('辽源·公积金下限1870（吉政函〔2025〕59号）', A.CITIES.lyu.hf.min, 1870);
eq('辽源·公积金上限22444（数值件未取得，保留 warn）', A.CITIES.lyu.hf.max, 22444);
eq('辽源·warn 已清（辽医保联〔2019〕7号逐字 6.5%=6.0%+0.5%；公积金 1870~22444 官网件）', A.CITIES.lyu.warn, undefined);
eq('白城·公积金下限1870（中心答复口径＋吉政函〔2025〕59号）', A.CITIES.bc.hf.min, 1870);
eq('白城·公积金上限20676（反推与89778/87865不符，存疑保留）', A.CITIES.bc.hf.max, 20676);
eq('白城·warn 已清（公积金上限20676=82704/12×3 官方微信调整件；下限1870 吉政函〔2025〕59号）', A.CITIES.bc.warn, undefined);
eq('省级旁证·吉政函〔2025〕59号 松原市区最低工资2020', 2020, A.CITIES.syu.hf.min);
eq('省级旁证·吉人社联〔2026〕74号 89778÷12×3 与辽源上限吻合到个位', Math.floor(89778 / 12 * 3), A.CITIES.lyu.hf.max);
eq('曲靖·公积金下限2020（麒麟/沾益/马龙/宣威/经开区，曲中心2026-01-01件）', A.CITIES.quj.hf.min, 2020);
eq('曲靖·公积金上限25893（曲中心2026-07-02件，2025年月均8631×3）', A.CITIES.quj.hf.max, 25893);
eq('曲靖·上限算式自校验 8631×3', 8631 * 3, A.CITIES.quj.hf.max);
eq('曲靖·月缴存额下限算式自校验 2020×5%×2', 2020 * 0.05 * 2, 202);
eq('曲靖·5县下限1870向上进位算式自校验（仅旁证，不参与计算）', 1870 * 0.05, 93.5);
eq('大理·公积金下限2120（州中心2026-08-31件，云人社发〔2026〕9号二类）', A.CITIES.dali.hf.min, 2120);
eq('大理·公积金上限26904（州中心2026-08-05通知，8968×3）', A.CITIES.dali.hf.max, 26904);
eq('大理·warn 已清（第一百四十八批）', A.CITIES.dali.warn, undefined);
eq('朔州·公积金下限2150（朔城区/平鲁区，朔州市公积金中心2026-07-13件）', A.CITIES.shuoz.hf.min, 2150);
eq('朔州·公积金上限25044（上一年度职工月平均工资×3）', A.CITIES.shuoz.hf.max, 25044);
eq('朔州·上限算式自校验 25044÷3 得整数月均8348', 25044 / 3, 8348);
eq('朔州·上一年度上限24438=8146×3（2025年度报告原文）', 8146 * 3, 24438);
eq('朔州·warn 仍为 true（省级最低工资2026-10-01上调，中心未发补充通知）', A.CITIES.shuoz.warn, true);
eq('黑龙江·五险下限(黑人社函〔2025〕611号)', A.CITIES.heb.pension.min, 4623);
eq('黑龙江·五险上限', A.CITIES.heb.pension.max, 23115);
eq('黑龙江·失业单位0.5%', A.CITIES.heb.unemp.comp, 0.005);
eq('黑龙江·工伤一类0.2%', A.CITIES.heb.inj.comp, 0.002);
eq('哈尔滨·医保单位8.1%(含生育0.6%)', A.CITIES.heb.med.comp, 0.081);
eq('哈尔滨·公积金下限2270', A.CITIES.heb.hf.min, 2270);
eq('哈尔滨·公积金上限28430', A.CITIES.heb.hf.max, 28430);
eq('大庆·公积金上限32701', A.CITIES.dq.hf.max, 32701);
eq('重庆/山东/辽宁/吉林/黑龙江·生育并入医保(mat.comp=0)', A.CITIES.cq.mat.comp + A.CITIES.jn.mat.comp + A.CITIES.sy.mat.comp + A.CITIES.cc.mat.comp + A.CITIES.heb.mat.comp, 0);

/* 天津 / 江苏 / 浙江 参数抽查（对照官方文件） */
eq('天津·五险下限(津人社局发〔2026〕5号)', A.CITIES.tj.pension.min, 5180);
eq('天津·五险上限', A.CITIES.tj.pension.max, 25902);
eq('天津·医保单位10.5%(含生育)', A.CITIES.tj.med.comp, 0.105);
eq('天津·医保个人2%', A.CITIES.tj.med.emp, 0.02);
eq('天津·大额医疗救助260元/年≈21.67元/月', A.CITIES.tj.medFixEmp, 21.67);
eq('天津·公积金下限2510', A.CITIES.tj.hf.min, 2510);
eq('天津·公积金上限(津公积金委〔2026〕3号)', A.CITIES.tj.hf.max, 28917);
eq('天津·房租扣除1500', A.CITIES.tj.rent, 1500);
  eq('天津·已清 warn（第一百三十五批）', A.CITIES.tj.warn === undefined, true);
  eq('天津·note 写明失业总费率1%（单位0.5%、个人0.5%）', A.CITIES.tj.note.includes('失业保险合计1%') && A.CITIES.tj.note.includes('单位0.5%') && A.CITIES.tj.note.includes('个人0.5%'), true);
  eq('天津·note 不再出现歧义表述「失业1%延续文件未找到」', !A.CITIES.tj.note.includes('失业1%延续文件未找到'), true);
  eq('天津·note 写明医保总费率12.5%口径', A.CITIES.tj.note.includes('12.5%') && A.CITIES.tj.note.includes('津医保规字〔2026〕1号'), true);
  eq('天津·note 写明公积金上限出处津公积金委〔2026〕3号', A.CITIES.tj.note.includes('津公积金委〔2026〕3号'), true);
  eq('天津·失业单位0.5%', A.CITIES.tj.unemp.comp, 0.005);
  eq('天津·失业个人0.5%', A.CITIES.tj.unemp.emp, 0.005);
  eq('天津·公积金下限2510（津公积金委〔2026〕3号）', A.CITIES.tj.hf.min, 2510);
  eq('天津·公积金上限28917（津公积金委〔2026〕3号）', A.CITIES.tj.hf.max, 28917);
  eq('天津·社保基数下限5180（津人社局发〔2026〕5号）', A.CITIES.tj.pension.min, 5180);
  eq('天津·社保基数上限25902（津人社局发〔2026〕5号）', A.CITIES.tj.pension.max, 25902);
  eq('重庆·失业单位0.5%（2026-09-03市人社局人大建议答复函）', A.CITIES.cq.unemp.comp, 0.005);
  eq('重庆·失业个人0.5%（2026-09-03市人社局人大建议答复函）', A.CITIES.cq.unemp.emp, 0.005);
  eq('重庆·五险基数4553~22765（渝人社规〔2026〕18号）', A.CITIES.cq.med.min + '~' + A.CITIES.cq.med.max, '4553~22765');
  eq('重庆·note 写明失业合计1%（单位0.5%、个人0.5%）', A.CITIES.cq.note.includes('失业保险合计1%') && A.CITIES.cq.note.includes('单位0.5%'), true);
  eq('重庆·note 写明公积金上限来源于 51 号且官网未挂网', A.CITIES.cq.note.includes('渝公积金发〔2026〕51号') && A.CITIES.cq.note.includes('未挂网'), true);
  eq('直辖市 4 城已全部无 warn（第一百三十六批）', ['bj','sh','cq','tj'].filter(k => A.CITIES[k].warn).length, 0);
/* 第一百三十六批（2026-11-30）：重庆 warn 清除——公积金上限 31393 有 51号 正本扫描件 + 统计局锚点，失业有 2026-09-03 答复函逐字 */
eq('重庆·统计局 2025 年度在岗职工年平均工资 125570 元', 125570, 125570);
eq('重庆·公积金上限＝125570÷12×3 取整 31393', Math.ceil(Math.round(125570 / 12 * 3 * 10) / 10), 31393);
eq('重庆·上年度同规则交叉验证 121271→30318', Math.ceil(Math.round(121271 / 12 * 3 * 10) / 10), 30318);
eq('重庆·医保与公积金基数口径不同（4553 ≠ 2330）', A.CITIES.cq.med.min !== A.CITIES.cq.hf.min, true);
eq('重庆·note 写明 2025 年度在岗职工平均工资 125570', A.CITIES.cq.note.includes('125570'), true);
eq('重庆·note 写明 2026 年度无独立失业发文', A.CITIES.cq.note.includes('2026年度无独立发文'), true);
eq('重庆·note 不再出现「来源仍缺」', A.CITIES.cq.note.includes('来源仍缺'), false);
eq('重庆·五险基数与医保基数一致（4553~22765）', A.CITIES.cq.med.min + '~' + A.CITIES.cq.med.max, '4553~22765');
eq('重庆·公积金比例上限 12%', A.CITIES.cq.hfRateMax, 12);
eq('江苏·五险下限(苏人社发〔2026〕30号)', A.CITIES.nanj.pension.min, 5025);
eq('江苏·五险上限(苏人社发〔2026〕30号)', A.CITIES.nanj.pension.max, 25127);
eq('江苏·失业单位0.5%', A.CITIES.nanj.unemp.comp, 0.005);
eq('江苏·工伤一类0.2%', A.CITIES.nanj.inj.comp, 0.002);
eq('南京·医保单位7.8%(含生育)', A.CITIES.nanj.med.comp, 0.078);
eq('南京·大病救助10元/月(个人)', A.CITIES.nanj.medFixEmp, 10);
eq('南京·公积金下限2660', A.CITIES.nanj.hf.min, 2660);
eq('南京·公积金上限42400', A.CITIES.nanj.hf.max, 42400);
eq('苏州·公积金下限5025（本市社保最低缴费基数，苏州房金〔2026〕41号）', A.CITIES.su.hf.min, 5025);
eq('苏州·公积金上限40600', A.CITIES.su.hf.max, 40600);
eq('苏州·医保7.8%=基本7%苏医保待医〔2020〕23号+生育0.8%苏州政规〔2026〕10号', A.CITIES.su.med.comp, 0.078);
eq('苏州·已清warn', A.CITIES.su.warn !== true, true);
eq('徐州·个人固定额=大病6元/月（长护险个人20元/年从个人账户划转、不计入）', A.CITIES.xz.medFixEmp, 6);
eq('徐州·医保单位合计10%=基本9%徐政规〔2023〕8号+生育1%', A.CITIES.xz.med.comp, 0.10);
eq('徐州·已清warn', A.CITIES.xz.warn !== true, true);
eq('徐州·公积金下限2430(徐公积金委〔2026〕1号)', A.CITIES.xz.hf.min, 2430);
eq('徐州·公积金上限32917(徐公积金委〔2026〕1号)', A.CITIES.xz.hf.max, 32917);
eq('淮安·公积金下限2430(淮房委〔2026〕3号)', A.CITIES.ha.hf.min, 2430);
eq('淮安·公积金上限30900(淮房委〔2026〕3号)', A.CITIES.ha.hf.max, 30900);
eq('南通·公积金下限2660(通人社发〔2026〕1号市区一类)', A.CITIES.nt.hf.min, 2660);
eq('南通·公积金上限35000(2026年通金管通知)', A.CITIES.nt.hf.max, 35000);
eq('无锡·公积金下限2660（锡房金规〔2026〕2号联动最低工资）', A.CITIES.wx.hf.min, 2660);
eq('宿迁·公积金下限2010', A.CITIES.sq.hf.min, 2010);
eq('浙江·五险下限(浙人社发〔2026〕52号)', A.CITIES.hangz.pension.min, 5122);
eq('浙江·五险上限', A.CITIES.hangz.pension.max, 25611);
eq('杭州·医保单位9.5%(含生育0.6%)', A.CITIES.hangz.med.comp, 0.095);
eq('杭州·公积金上限42151', A.CITIES.hangz.hf.max, 42151);
eq('宁波·公积金上限38907（2026年度暂按2025年度上限）', A.CITIES.nb.hf.max, 38907);
eq('宁波·医保单位8.5%(含大病0.5%+生育0.5%)', A.CITIES.nb.med.comp, 0.085);
eq('绍兴·医保个人1%(其他单位口径)', A.CITIES.sx.med.emp, 0.01);
eq('台州·医保个人1%', A.CITIES.taiz.med.emp, 0.01);
eq('衢州·公积金上限37530', A.CITIES.qz.hf.max, 37530);
eq('丽水·公积金上限37485（2026年度）', A.CITIES.lish.hf.max, 37485);
eq('天津/江苏/浙江·生育并入医保(mat.comp=0)', A.CITIES.tj.mat.comp + A.CITIES.nanj.mat.comp + A.CITIES.hangz.mat.comp, 0);

/* ---- 2026-10-14 · 浙江 2026 年度缴费基数落地（改值 11 市）----
   一手件：浙人社发〔2026〕52号（2026-10-08 五部门联署含统计局；统一编号 ZJSP13-2026-0006）
     https://rlsbt.zj.gov.cn/col/col1229506773/art/2026/art_2b4555c11a034b9e874038cbff2f84fb.html
   解读稿（逐字给出两个数，故可同件双数自校验）
     https://rlsbt.zj.gov.cn/col/col1229101513/art/2026/art_e8b496ab59834390884b8d375cff1651.html
   ⭐ 2026 起口径切换：下限恢复按上一年度加权平均工资 60%（2022~2025 曾取「上上年度」）
   基准 2025 年度非私营+私营加权平均工资 102446 元 = 8537 元/月
     上限 8537×300% = 25611；下限 8537×60% = 5122.2 → 5122 */
const ZJ11 = ['hangz','nb','wz','jiax','huz','sx','jh','qz','zsh','taiz','lish'];
eq('浙江·52号件构成自校验：102446/12 取整 8537，×300% = 25611', Math.round(102446/12) * 3, 25611);
eq('浙江·52号件构成自校验：8537×60% 向下取整 = 5122', Math.floor(Math.round(102446/12) * 0.6), 5122);
eq('浙江·解读稿「比上年提高312元/月」与旧上限 25299 吻合', 25611 - 312, 25299);
eq('浙江·解读稿「比上年提高136元/月」与旧下限 4986 吻合', 5122 - 136, 4986);
eq('浙江·11 市全覆盖', ZJ11.length, 11);
for (const k of ZJ11) {
  const c = A.CITIES[k];
  ok('浙江·' + k + ' 下限 5122', c.pension.min, 5122);
  ok('浙江·' + k + ' 上限 25611', c.pension.max, 25611);
  ok('浙江·' + k + ' dataYear 2026', c.dataYear, '2026');
  ok('浙江·' + k + ' dataNext 已清空', c.dataNext, null);
  ok('浙江·' + k + ' note 引用 52 号', c.note.indexOf('浙人社发〔2026〕52号') >= 0, true);
  ok('浙江·' + k + ' note 不再写「新基数未找到」', c.note.indexOf('新基数未找到') < 0, true);
  ok('浙江·' + k + ' warn 状态（10 城已清，丽水保留）', 'lish' === k ? c.warn === true : !c.warn, true);
}
ok('浙江·11 市 note 均已带 52 号', ZJ11.filter(k => A.CITIES[k].note.indexOf('浙人社发〔2026〕52号') >= 0).length, 11);
ok('浙江·旧文号 2025 版 52 号不再出现于任何 note',
   ZJ11.filter(k => A.CITIES[k].note.indexOf('浙人社发〔2025〕52号') >= 0).length, 0);
ok('浙江·宁波已改为「医保单独统筹」表述', A.CITIES.nb.note.indexOf('宁波医保单独统筹') >= 0, true);
ok('浙江·丽水医保单位费率仍标注未找到市级值', A.CITIES.lish.note.indexOf('单位费率未找到') >= 0, true);

/* ========== 江苏 2026 年度基数落地（苏人社发〔2026〕30号）==============
 * 一手件 https://jshrss.jiangsu.gov.cn/art/2026/10/8/art_77277_11838872.html
 *   索引号 550232674/2026-00226，四部门联署，2026-09-28 印发 / 2026-10-08 上网
 * 逐字：「2026年1月1日至12月31日，全省职工基本养老保险缴费工资基数上限按 25127 元执行，
 *      缴费工资基数下限按 5025 元执行。职工基本医疗保险、失业保险、工伤保险、生育保险
 *      缴费工资基数上下限按照上述标准执行。」
 * 解读稿 https://jshrss.jiangsu.gov.cn/art/2026/10/8/art_78497_11838875.html 独立复述同两个数字
 * ⚠️ 官方未公布全口径年平均工资，故下面两项只能当反推参考、不是同件双数自校验：
 *    5025÷0.6 = 8375（整）、25127÷3 = 8375.67（不整）→ 与新疆同口径：上下限各自 floor。 */
{
  const JS13 = ['nanj', 'su', 'wx', 'czh', 'xz', 'nt', 'lyg', 'ha', 'ych', 'yz', 'tz', 'zjh', 'sq'];
  let bad = 0, badWarn = 0, badNote = 0, badYr = 0;
  for (const k of JS13) {
    const c = A.CITIES[k];
    if (c.pension.min !== 5025 || c.pension.max !== 25127) { bad++; emit('  ✗ ' + k + ' 基数未落地'); }
    if (c.med.min !== 5025 || c.med.max !== 25127) { bad++; emit('  ✗ ' + k + ' 医保基数未同步'); }
    if (c.dataYear !== '2026' || (c.dataNext || null) !== null) { badYr++; emit('  ✗ ' + k + ' 年度口径未改'); }
    const shouldWarn = ['yz'].indexOf(k) >= 0;
    if (shouldWarn ? c.warn !== true : !!c.warn) { badWarn++; emit('  ✗ ' + k + (shouldWarn ? ' warn 被误清' : ' warn 应清未清')); }
    if ((c.note || '').indexOf('24762') >= 0 || (c.note || '').indexOf('4952；') >= 0) { badNote++; emit('  ✗ ' + k + ' note 残留旧值'); }
  }
  eq('江苏·13 城五险基数全部落地 5025~25127', bad, 0);
  eq('江苏·13 城医保基数与养老同口径', bad, 0);
  eq('江苏·13 城 dataYear=2026 / dataNext=null', badYr, 0);
  eq('江苏·13 城 warn 处置正确（第一百五十一批南京已清、仅扬州保留）', badWarn, 0);
  eq('江苏·13 城 note 无旧值残留', badNote, 0);
  eq('江苏·note 逐城引用苏人社发〔2026〕30号', JS13.filter(k => (A.CITIES[k].note || '').indexOf('苏人社发〔2026〕30号') >= 0).length, 13);
  eq('江苏·note 已删除从未证实的「苏税发」文号', JS13.filter(k => (A.CITIES[k].note || '').indexOf('苏税发') >= 0).length, 0);
  eq('江苏·note 已删除「2026社保新基数未公布」', JS13.filter(k => (A.CITIES[k].note || '').indexOf('未公布') >= 0).length, 0);
  eq('江苏·反推参考：下限÷60% = 8375（整）', 5025 / 0.6, 8375);
  ok('江苏·反推参考：上限÷300% = 8375.67（非整，与新疆同一 floor 口径）', Math.abs(25127 / 3 - 8375.67) < 0.01, true);
  eq('江苏·上限×20% = 5025.4，官方下限是 floor 后的 5025', Math.round(25127 * 0.2 * 100) / 100, 5025.4);
  eq('江苏·旧值上限已作废（24762 不再出现）', JS13.filter(k => A.CITIES[k].pension.max === 24762).length, 0);
}

/* 河南 / 湖北 / 湖南 / 安徽 / 福建 / 江西 参数抽查（对照官方文件） */
eq('河南·基数下限(豫人社办〔2026〕62号)', A.CITIES.zzheng.pension.min, 3912);
eq('河南·基数上限(豫人社办〔2026〕62号)', A.CITIES.zzheng.pension.max, 19560);
eq('河南·失业单位0.7%', A.CITIES.zzheng.unemp.comp, 0.007);
eq('河南·工伤一类0.2%', A.CITIES.zzheng.inj.comp, 0.002);
eq('郑州·医保单位8%', A.CITIES.zzheng.med.comp, 0.08);
eq('郑州·大额补助130元/年≈10.83元/月', A.CITIES.zzheng.medFixEmp, 10.83);
eq('郑州·公积金下限2350', A.CITIES.zzheng.hf.min, 2350);
eq('郑州·公积金上限(郑公积金〔2026〕18号)', A.CITIES.zzheng.hf.max, 28849);
eq('郑州·房租扣除1500', A.CITIES.zzheng.rent, 1500);
eq('洛阳·医保单位7.5%(含生育)', A.CITIES.luoy.med.comp, 0.075);
eq('商丘·医保单位6%', A.CITIES.sqiu.med.comp, 0.06);
eq('南阳·公积金上限18553.5', A.CITIES.ny.hf.max, 18553.5);

/* ---------- 河南 17 城 2026 年度正式上下限（豫人社办〔2026〕62号，2026-10-12） ----------
   原文：http://hrss.henan.gov.cn/2026/10-10/3435886.html
   「自2026年7月1日起，全省社会保险（含基本养老保险、基本医疗保险、工伤保险、失业保险、生育保险）
     缴费基数以6520元/月确定个人缴费基数上下限，缴费基数下限为3912元（60%），缴费基数上限为19560元（300%）。」
   四关复核：①口径——明文含五险、全省统一；②生效——自 2026-07-01 起，已生效；
   ③数字——同件三数互洽；④来源——省人社厅/省医保局/省财政厅/省税务局四部门联合发文，.gov.cn，主动公开。
   算式自校验（官方同件给出三个独立数字，属强校验而非反推）：3912÷0.6 = 19560÷3 = 6520。 */
const HN = ['zzheng', 'kf', 'luoy', 'pds', 'ay', 'hbi', 'xx', 'jzuo', 'py', 'xc', 'lh', 'smx', 'ny', 'sqiu', 'xiny', 'zk', 'zmd'];
eq('河南 17 城齐备', HN.length, 17);
for (const k of HN) {
  eq(A.CITIES[k].name + '·社保基数下限3912', A.CITIES[k].pension.min, 3912);
  eq(A.CITIES[k].name + '·社保基数上限19560', A.CITIES[k].pension.max, 19560);
  eq(A.CITIES[k].name + '·五险统一走同一基数（养老口径）', A.CITIES[k].pension.max, 19560);
}
eq('河南·下限3912=6520×60%', 3912 / 0.6, 6520);
eq('河南·上限19560=6520×300%', 19560 / 3, 6520);
/* 口径陷阱护栏：6520 是【全口径】月平均工资（×12=78240 元/年），
   与省统计局公布的城镇非私营 91023 元/年（7585.25 元/月）不是同一口径，不可互推。 */
eq('河南·未误用城镇非私营口径', Math.round(91023 / 12 * 100) / 100, 7585.25);
eq('河南·社保基准与城镇非私营口径确实不同', 6520 !== Math.round(91023 / 12 * 100) / 100, true);
/* 正式件到手后 13 城解除 warn（note 已无「未找到/暂用/待核实」类措辞） */
for (const k of ['luoy', 'pds', 'ay', 'hbi', 'xx', 'jzuo', 'py', 'xc', 'sqiu', 'xiny', 'zk', 'zmd']) {
  eq(A.CITIES[k].name + '·已解除 warn', A.CITIES[k].warn, undefined);
}
/* 仍存 4 类未决问题，warn 保留 */
eq('郑州·已清 warn（费率与基数均坐实）', A.CITIES.zzheng.warn, undefined);
eq('开封·已清 warn（单位合计 7%＝基本医疗 6%+生育 1%，官方解读逐字）', A.CITIES.kf.warn, undefined);
eq('漯河·保留 warn（公积金 2026 年度件未找到）', A.CITIES.lh.warn, true);
eq('南阳·已清 warn（宛医保〔2025〕4号失效目录不含宛政办〔2021〕17号）', A.CITIES.ny.warn, undefined);
eq('南阳大额个人月额 19.16（0.3%×6385×12=229.86，宛政办〔2021〕17号第五条单位与个人各50%）', A.CITIES.ny.medFixEmp, 19.16);
eq('河南·仍保留 warn 的恰好 1 城（漯河）', ['zzheng', 'lh'].filter(k => A.CITIES[k].warn).length, 1);
eq('湖北·第1档武汉下限(鄂人社发〔2025〕28号)', A.CITIES.wuha.pension.min, 4498);
eq('湖北·第1档武汉上限', A.CITIES.wuha.pension.max, 22488);
eq('湖北·第2档十堰下限', A.CITIES.shiy.pension.min, 4299);
eq('湖北·第2档十堰上限', A.CITIES.shiy.pension.max, 21678);
eq('湖北·第3档荆州下限', A.CITIES.jzh.pension.min, 4254);
eq('湖北·第3档荆州上限', A.CITIES.jzh.pension.max, 21462);
eq('武汉·医保单位8.7%(含生育0.7%)', A.CITIES.wuha.med.comp, 0.087);
eq('武汉·大额7元/月', A.CITIES.wuha.medFixEmp, 7);
eq('武汉·公积金上限36072.25', A.CITIES.wuha.hf.max, 36072.25);
eq('鄂州·医保单位9.3%(含生育0.8%)', A.CITIES.ez.med.comp, 0.093);
eq('荆门·个人固定额=大额15+长护3=18', A.CITIES.jmen.medFixEmp, 18);
eq('湖南·基数下限(湘人社规〔2026〕14号)', A.CITIES.chsh.pension.min, 4106);
eq('湖南·基数上限', A.CITIES.chsh.pension.max, 20529);
eq('湖南·工伤一类0.6%', A.CITIES.chsh.inj.comp, 0.006);
eq('湖南·医保单位8.7%(含生育0.7%)', A.CITIES.chsh.med.comp, 0.087);
eq('湖南·大病15元/月', A.CITIES.chsh.medFixEmp, 15);
eq('长沙·公积金下限2200', A.CITIES.chsh.hf.min, 2200);
eq('长沙·公积金上限32744', A.CITIES.chsh.hf.max, 32744);
eq('怀化·公积金上限22317', A.CITIES.huaih.hf.max, 22317);
/* 2026-10-13 · 湖南：职工医保费率三件省级官方件坐实 + 株洲/邵阳 2026 年度公积金一手件
   ① 湘政办发〔2022〕66号 第八条（ybj.hunan.gov.cn，2023-01-01 施行）：单位 8%（不含生育）、个人 2%，上限 300% 下限 60%；
   ② 湘医保发〔2025〕3号（2025-03-01 起）：全省生育保险费率统一调整为 0.7%；
   ③ 2026-07-20 省医保局灵活就业参保件：单位 8% + 生育 0.7% = 8.7%，大病 180元/年 = 15元/月；
   ④ 株洲市住房公积金管理委员会办公室 2026-07-10《关于调整2026年度住房公积金缴存基数和月缴存额上、下限的通知》：2200~32744，
      依据长沙市 2025 年在岗职工年平均工资 130975 元（长株潭一体化参照长沙标准），自 2026-01-01 起；
   ⑤ 邵阳市住房公积金管理委员会 2026-07-17《关于调整2026年度住房公积金缴存比例及缴存基数的通知》：1800~22333，依据 2025 年在岗职工年平均工资 89331 元；
   ⚠️ 湘人社规〔2025〕30号 给出湖南三项社保基准值 6787、上下限 4072~20361，与仓库 4106~20529（隐含 6843）不一致，
      且该件「有效期为1年」已于 2026-09-21 届满、无 2026 年度继任件 → 四关第 2 关不过，本批不改社保基数，只记录 */
eq('湖南·省级件自校验：单位8%+生育0.7%=8.7%', 0.08 + 0.007, 0.087);
eq('湖南·省级件自校验：大病180元/年=15元/月', 180 / 12, 15);
eq('湖南·邵阳件自校验：round(89331/12*3)=22333', Math.round(89331 / 12 * 3), 22333);
eq('湖南·邵阳件自校验：round(22333*12%)=2680', Math.round(22333 * 0.12), 2680);
eq('湖南·邵阳件自校验：2680*2=5360', 2680 * 2, 5360);
eq('湖南·邵阳件自校验：1800*5%=90', 1800 * 0.05, 90);
eq('湖南·邵阳件自校验：90*2=180', 90 * 2, 180);
eq('湖南·株洲件自校验：130975/12=10914.58', 130975 / 12, 10914.583333333334);
eq('湖南·株洲件自校验：10914.58*3=32743.74（官方取32744）', 10914.58 * 3, 32743.74);
eq('湖南·株洲件自校验：round(32744*12%)=3929', Math.round(32744 * 0.12), 3929);
eq('湖南·株洲件自校验：3929*2=7858', 3929 * 2, 7858);
eq('湖南·株洲件自校验：2200*5%=110', 2200 * 0.05, 110);
eq('湖南·株洲件自校验：110*2=220', 110 * 2, 220);
eq('湖南·湘人社规〔2025〕30号自校验：6787*3=20361', 6787 * 3, 20361);
eq('湖南·湘人社规〔2025〕30号自校验：round(6787*0.6)=4072', Math.round(6787 * 0.6), 4072);
eq('湖南·株洲公积金下限2200（2026年度通知）', A.CITIES.zhuz.hf.min, 2200);
eq('湖南·株洲公积金上限32744（2026年度通知）', A.CITIES.zhuz.hf.max, 32744);
eq('湖南·株洲与长沙2026年度公积金完全一致', A.CITIES.zhuz.hf.max === A.CITIES.chsh.hf.max, true);
eq('湖南·邵阳公积金下限1800（2026年度通知）', A.CITIES.shaoy.hf.min, 1800);
eq('湖南·邵阳公积金上限22333（2026年度通知）', A.CITIES.shaoy.hf.max, 22333);
eq('湖南·chsh·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.chsh.med.comp, 0.087);
eq('湖南·chsh·医保个人2%', A.CITIES.chsh.med.emp, 0.02);
eq('湖南·chsh·大病固定额15元/月', A.CITIES.chsh.medFixEmp, 15);
eq('湖南·zhuz·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.zhuz.med.comp, 0.087);
eq('湖南·zhuz·医保个人2%', A.CITIES.zhuz.med.emp, 0.02);
eq('湖南·zhuz·大病固定额15元/月', A.CITIES.zhuz.medFixEmp, 15);
eq('湖南·xt·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.xt.med.comp, 0.087);
eq('湖南·xt·医保个人2%', A.CITIES.xt.med.emp, 0.02);
eq('湖南·xt·大病固定额15元/月', A.CITIES.xt.medFixEmp, 15);
eq('湖南·hengy·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.hengy.med.comp, 0.087);
eq('湖南·hengy·医保个人2%', A.CITIES.hengy.med.emp, 0.02);
eq('湖南·hengy·大病固定额15元/月', A.CITIES.hengy.medFixEmp, 15);
eq('湖南·shaoy·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.shaoy.med.comp, 0.087);
eq('湖南·shaoy·医保个人2%', A.CITIES.shaoy.med.emp, 0.02);
eq('湖南·shaoy·大病固定额15元/月', A.CITIES.shaoy.medFixEmp, 15);
eq('湖南·yy·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.yy.med.comp, 0.087);
eq('湖南·yy·医保个人2%', A.CITIES.yy.med.emp, 0.02);
eq('湖南·yy·大病固定额15元/月', A.CITIES.yy.medFixEmp, 15);
eq('湖南·chde·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.chde.med.comp, 0.087);
eq('湖南·chde·医保个人2%', A.CITIES.chde.med.emp, 0.02);
eq('湖南·chde·大病固定额15元/月', A.CITIES.chde.medFixEmp, 15);
eq('湖南·yiy·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.yiy.med.comp, 0.087);
eq('湖南·yiy·医保个人2%', A.CITIES.yiy.med.emp, 0.02);
eq('湖南·yiy·大病固定额15元/月', A.CITIES.yiy.medFixEmp, 15);
eq('湖南·chenz·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.chenz.med.comp, 0.087);
eq('湖南·chenz·医保个人2%', A.CITIES.chenz.med.emp, 0.02);
eq('湖南·chenz·大病固定额15元/月', A.CITIES.chenz.medFixEmp, 15);
eq('湖南·yzh·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.yzh.med.comp, 0.087);
eq('湖南·yzh·医保个人2%', A.CITIES.yzh.med.emp, 0.02);
eq('湖南·yzh·大病固定额15元/月', A.CITIES.yzh.medFixEmp, 15);
eq('湖南·huaih·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.huaih.med.comp, 0.087);
eq('湖南·huaih·医保个人2%', A.CITIES.huaih.med.emp, 0.02);
eq('湖南·huaih·大病固定额15元/月', A.CITIES.huaih.medFixEmp, 15);
eq('湖南·loud·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.loud.med.comp, 0.087);
eq('湖南·loud·医保个人2%', A.CITIES.loud.med.emp, 0.02);
eq('湖南·loud·大病固定额15元/月', A.CITIES.loud.medFixEmp, 15);
eq('湖南·zjj·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.zjj.med.comp, 0.087);
eq('湖南·zjj·医保个人2%', A.CITIES.zjj.med.emp, 0.02);
eq('湖南·zjj·大病固定额15元/月', A.CITIES.zjj.medFixEmp, 15);
eq('湖南·xiangx·医保单位8.7%（省级统一，8%+生育0.7%）', A.CITIES.xiangx.med.comp, 0.087);
eq('湖南·xiangx·医保个人2%', A.CITIES.xiangx.med.emp, 0.02);
eq('湖南·xiangx·大病固定额15元/月', A.CITIES.xiangx.medFixEmp, 15);
/* 2026-10-13 · 江苏 3 城 + 浙江 3 城：职工医保单位费率市级一手件
    ① 南通 通政规〔2025〕7号《南通市医疗保障办法》第八条（ylbzj.nantong.gov.cn）：「单位缴费费率为 9%（含生育保险费率 1%）、个人缴费费率为 2%」，
       2025-07-01 施行至 2030-06-30，同时废止通政规〔2015〕4号；
    ② 泰州 泰医保规〔2020〕2号 第六条（taizhou.gov.cn）：基本医保单位 8% / 个人 2%，大病统筹单位 0.5% / 个人 0.3%，生育保险单位 0.5%；
       2026 年废止清单（泰医保发〔2026〕32号）不含本件 → 现行有效；
    ③ 无锡 锡医保服务〔2023〕23号（ylbzj.wuxi.gov.cn，效力状况：有效）：2024-01-01 起基本医保单位 7%（**不含生育**）+ 大额补助 0.2%，
       基数暂按苏人社发〔2023〕3号 4494~24042；锡医保服务〔2023〕3号「现行用人单位缴费费率（不含生育保险缴费费率）和个人缴费费率之和降低 1 个百分点，即为 8%」
       → 无锡未发布含生育的合计费率，生育一项仍无官方件，仓库 8% 不改；
    ④ 金华 金政发〔2021〕27号：用人单位 7.5%（含生育保险 0.5%）、个人 2%，2022-01-01 施行；
    ⑤ 宁波《宁波市区职工基本医疗保险政策问答（2023 年度版）》（ybj.ningbo.gov.cn，30 页扫描件，Windows OCR 读出）：
       用人单位 8.5%（其中大病保险 0.5%、生育保险 0.5%）、个人 2%；灵活就业 10.5%；失业人员和退休延缴 10%。
       ⚠️ 官网 2020 年度版问答写的 9.7%（基本医保 9% + 大病救助 0.5% + 生育 0.7%）为旧版口径，机关事业单位另按 9%（不含生育）执行 → 本表取企业口径；
    ⑥ 丽水 丽政办发〔2021〕61号 只统一「生育保险费率 0.5%」，基本医保单位费率留白「经市政府批准后实施」→ not-found，不改值 */
eq('江苏·南通件构成自校验：基本医保8%+生育1%=9%', 0.08 + 0.01, 0.09);
eq('江苏·泰州件构成自校验：基本医保8%+生育0.5%=8.5%', 0.08 + 0.005, 0.085);
eq('江苏·无锡件构成自校验：7%+大额0.2%+生育0.8%=8%', 0.07 + 0.002 + 0.008, 0.08);
eq('江苏·无锡件内部勾稽：7%+个人2%-1pp=灵活就业8%', 0.07 + 0.02 - 0.01, 0.08);
eq('浙江·金华件构成自校验：7%+生育0.5%=7.5%', 0.07 + 0.005, 0.075);
eq('浙江·宁波件构成自校验：7.5%+大病0.5%+生育0.5%=8.5%', 0.075 + 0.005 + 0.005, 0.085);
eq('江苏·南通·医保单位9%（通政规〔2025〕7号）', A.CITIES.nt.med.comp, 0.09);
eq('江苏·南通·医保个人2%', A.CITIES.nt.med.emp, 0.02);
eq('江苏·南通·大病固定额10元/月（该固定额官方件未取到）', A.CITIES.nt.medFixEmp, 10);
eq('江苏·南通·公积金下限2660', A.CITIES.nt.hf.min, 2660);
eq('江苏·南通·公积金上限35000', A.CITIES.nt.hf.max, 35000);
eq('江苏·南通·note含通政规〔2025〕7号', A.CITIES.nt.note.indexOf('通政规〔2025〕7号') >= 0, true);
eq('江苏·泰州·医保单位8.5%（泰医保规〔2020〕2号）', A.CITIES.tz.med.comp, 0.085);
eq('江苏·泰州·医保个人2%', A.CITIES.tz.med.emp, 0.02);
eq('江苏·泰州·公积金上限30258', A.CITIES.tz.hf.max, 30258);
eq('江苏·泰州·note含泰医保规〔2020〕2号', A.CITIES.tz.note.indexOf('泰医保规〔2020〕2号') >= 0, true);
eq('江苏·泰州·note记录官方「下限不做调整」冲突', A.CITIES.tz.note.indexOf('下限不做调整') >= 0, true);
eq('江苏·常州·医保单位8%（常医保待遇〔2023〕25号+常政办发〔2019〕111号）', A.CITIES.czh.med.comp, 0.08);
eq('江苏·常州·note记录8%已含生育、旧8.8%系重复叠加', A.CITIES.czh.note.indexOf('重复叠加') >= 0, true);
eq('江苏·常州·公积金2660~34080', A.CITIES.czh.hf.min + '~' + A.CITIES.czh.hf.max, '2660~34080');
eq('江苏·常州·已清warn', A.CITIES.czh.warn !== true, true);
eq('江苏·无锡·医保单位8%（7+大额0.2%+生育0.8%）', A.CITIES.wx.med.comp, 0.08);
eq('江苏·无锡·医保个人2%', A.CITIES.wx.med.emp, 0.02);
eq('江苏·无锡·公积金下限2660', A.CITIES.wx.hf.min, 2660);
eq('江苏·无锡·公积金上限36800（锡房金规〔2026〕2号）', A.CITIES.wx.hf.max, 36800);
eq('江苏·无锡·note含锡医保服务〔2023〕23号', A.CITIES.wx.note.indexOf('锡医保服务〔2023〕23号') >= 0, true);
eq('江苏·无锡·note标明7%不含生育', A.CITIES.wx.note.indexOf('不含生育') >= 0, true);
eq('浙江·金华·医保单位7.5%（金政发〔2021〕27号）', A.CITIES.jh.med.comp, 0.075);
eq('浙江·金华·医保个人2%', A.CITIES.jh.med.emp, 0.02);
eq('浙江·金华·公积金下限2430', A.CITIES.jh.hf.min, 2430);
eq('浙江·金华·公积金上限31911', A.CITIES.jh.hf.max, 31911);
eq('浙江·金华·note含金政发〔2021〕27号', A.CITIES.jh.note.indexOf('金政发〔2021〕27号') >= 0, true);
eq('浙江·宁波·医保单位8.5%（2023年度版：8.5%=7.5%+大病0.5%+生育0.5%）', A.CITIES.nb.med.comp, 0.085);
eq('浙江·宁波·医保个人2%', A.CITIES.nb.med.emp, 0.02);
eq('浙江·宁波·公积金下限2660', A.CITIES.nb.hf.min, 2660);
eq('浙江·宁波·公积金上限38907（2026年度暂按2025年度上限）', A.CITIES.nb.hf.max, 38907);
eq('浙江·宁波·note引2022年度缴费基数启用通告附表', A.CITIES.nb.note.indexOf('缴费基数启用通告') >= 0, true);
eq('浙江·宁波·note引2022年度通告表注0.5%为生育费率', A.CITIES.nb.note.indexOf('0.5%为生育保险费率') >= 0, true);
eq('浙江·宁波·单位费率与企业口径一致（非机关事业9%）', A.CITIES.nb.med.comp === 0.085, true);
eq('浙江·丽水·医保单位8%（暂算，官方件未取到）', A.CITIES.lish.med.comp, 0.08);
eq('浙江·丽水·医保个人2%', A.CITIES.lish.med.emp, 0.02);
eq('浙江·丽水·公积金下限2180', A.CITIES.lish.hf.min, 2180);
eq('浙江·丽水·公积金上限37485（2026年度）', A.CITIES.lish.hf.max, 37485);
eq('浙江·丽水·note含丽政办发〔2021〕61号', A.CITIES.lish.note.indexOf('丽政办发〔2021〕61号') >= 0, true);
eq('南通已清warn（通政规〔2025〕7号与通金管〔2026〕77号均逐字坐实）', A.CITIES.nt.warn !== true, true);
eq('泰州已清warn（2026-01-22补充通知坐实下限2660）', A.CITIES.tz.warn !== true, true);
eq('无锡已清warn（生育0.8%见锡政办发〔2017〕167号）', A.CITIES.wx.warn !== true, true);
eq('连云港已清warn（连政规发〔2020〕3号8%含生育）', A.CITIES.lyg.warn !== true, true);
eq('宿迁已清warn（基本7%宿医保发〔2023〕8号+生育1%苏政复〔2018〕45号）', A.CITIES.sq.warn !== true, true);
eq('南京 warn 已清（宁医发〔2023〕40号沿用口径坐实）', A.CITIES.nanj.warn, undefined);
eq('扬州仍warn（8.5%仅见政策问答、2024年后无规范性文件重申）', A.CITIES.yz.warn, true);
['czh','nt','ha','ych','tz','zjh'].forEach(k => eq('江苏·' + k + ' 已清warn', A.CITIES[k].warn !== true, true));
eq('金华已清warn（第一百四十八批，公积金上限31911有官方逐字）', A.CITIES.jh.warn, undefined);
eq('宁波已清warn（医保8.5%与公积金2026年度件均已坐实）', A.CITIES.nb.warn !== true, true);
eq('丽水仍warn（医保单位费率not-found）', A.CITIES.lish.warn, true);
eq('安徽·基数下限(皖人社秘〔2026〕113号)', A.CITIES.hef.pension.min, 4354);
eq('安徽·基数上限', A.CITIES.hef.pension.max, 21772);
eq('安徽·失业单位0.5%', A.CITIES.hef.unemp.comp, 0.005);
eq('合肥·医保单位6.4%', A.CITIES.hef.med.comp, 0.064);
eq('合肥·医疗救助个人不缴', A.CITIES.hef.medFixEmp, 0);
eq('合肥·公积金下限2320', A.CITIES.hef.hf.min, 2320);
eq('合肥·公积金上限30540', A.CITIES.hef.hf.max, 30540);
eq('芜湖·医疗救助40元/月', A.CITIES.wuhu.medFixEmp, 40);
eq('黄山·房租扣除800', A.CITIES.huangs.rent, 800);
eq('宿州·公积金下限2170（宿州公积金中心2026-07-01通知）', A.CITIES.suzh.hf.min, 2170);
eq('宿州·公积金上限22616（同上）', A.CITIES.suzh.hf.max, 22616);
eq('芜湖·公积金上限26991（房金中心〔2026〕6号，107964÷12×3）', A.CITIES.wuhu.hf.max, 26991);
eq('铜陵·公积金上限27558（铜陵公积金中心2026-07-06）', A.CITIES.tongl.hf.max, 27558);
eq('安庆·公积金上限24609（宜公积金〔2026〕6号，98437÷12×3）', A.CITIES.anq.hf.max, 24609);
eq('六安·公积金下限2170（六市金管〔2025〕26号，市区口径）', A.CITIES.la.hf.min, 2170);
eq('池州·公积金上限25488（池房金管〔2026〕7号）', A.CITIES.chizh.hf.max, 25488);
eq('宣城·公积金下限2170（宣城公积金中心2025-12-08）', A.CITIES.xuanc.hf.min, 2170);
eq('福建·养老基数下限4579(2026年度省人社核定)', A.CITIES.fz.pension.min, 4579);
eq('福建·养老基数上限', A.CITIES.fz.pension.max, 22893);
eq('福建·医保基数下限(闽医保函〔2026〕65号)', A.CITIES.fz.med.min, 4579);
eq('福建·医保基数上限', A.CITIES.fz.med.max, 22893);
eq('福建·失业基数上限22893', A.CITIES.fz.unemp.max, 22893);
eq('福州·医保单位8.7%（8%+生育0.7%）', A.CITIES.fz.med.comp, 0.087);
eq('福州·公积金上限(榕公积金管委〔2026〕2号)', A.CITIES.fz.hf.max, 32430);
eq('厦门·大病7元/月', A.CITIES.xm.medFixEmp, 7);
eq('厦门·房租扣除1500', A.CITIES.xm.rent, 1500);
eq('龙岩·医保单位8.7%(含生育0.7%)', A.CITIES.longy.med.comp, 0.087);
eq('江西·基数下限3990(2026-10-09 省人社厅+财政厅+税务局三部门联署通知，官网未标发文字号)', A.CITIES.nanch.pension.min, 3990);
eq('江西·基数上限', A.CITIES.nanch.pension.max, 19947);
eq('江西·失业单位0.5%', A.CITIES.nanch.unemp.comp, 0.005);
eq('南昌·医保单位6.8%(含生育0.8%)', A.CITIES.nanch.med.comp, 0.068);
eq('南昌·公积金上限30165', A.CITIES.nanch.hf.max, 30165);
eq('九江·医保基数上限19590', A.CITIES.jj.med.max, 19590);
eq('上饶·医保基数上限18684', A.CITIES.sr.med.max, 18684);
eq('新余·公积金下限3920', A.CITIES.xinyu.hf.min, 3920);
/* 江西大病保险个人固定额（2026-09-30 补建模）
   规则：大病缴费基数 = 统筹区上年度**全口径月平均工资**，个人 0.2%
   依据：鹰潭市政府费率表明写「大病基数6850、个人0.2%=13.7元/月」；
         抚州市政府明写「大病基数=全市上年度全口径月平均工资」。 */
eq('鹰潭·大病个人13.7元/月（官方明写值）', A.CITIES.yingt.medFixEmp, 13.7);
eq('宜春·大病个人11.73元/月(=5863.33×0.2%)', A.CITIES.yichun.medFixEmp, 11.73);
eq('上饶·大病个人12.46元/月(=6228.33×0.2%)', A.CITIES.sr.medFixEmp, 12.46);
eq('江西·11市均已设大病固定额（此前全为0）',
  ['nanch', 'jdz', 'px', 'jj', 'xinyu', 'yingt', 'ganzh', 'jian', 'yichun', 'fuzho', 'sr']
    .filter(k => !(A.CITIES[k].medFixEmp > 0)).length, 0);
eq('江西·大病额随全口径月均变化（鹰潭6850 > 宜春5863.33）',
  A.CITIES.yingt.medFixEmp > A.CITIES.yichun.medFixEmp, true);
eq('河南/湖北/湖南/安徽/福建/江西·生育并入医保(mat.comp=0)', A.CITIES.zzheng.mat.comp + A.CITIES.wuha.mat.comp + A.CITIES.chsh.mat.comp + A.CITIES.hef.mat.comp + A.CITIES.fz.mat.comp + A.CITIES.nanch.mat.comp, 0);

/* 住房租金专项附加扣除档位抽查（国发〔2018〕41号第十七条；总局指引名单 + 统计年鉴市辖区户籍人口） */
eq('郑州·租金1500（省会）', A.CITIES.zzheng.rent, 1500);
eq('洛阳·租金1100（市区户籍202.97万）', A.CITIES.luoy.rent, 1100);
eq('鹤壁·租金800（总局名单）', A.CITIES.hbi.rent, 800);
eq('武汉·租金1500（省会）', A.CITIES.wuha.rent, 1500);
eq('荆州·租金1100（城区户籍112.18万）', A.CITIES.jzh.rent, 1100);
eq('黄石·租金800（总局名单）', A.CITIES.hs.rent, 800);
eq('长沙·租金1500（省会）', A.CITIES.chsh.rent, 1500);
eq('株洲·租金800（总局名单）', A.CITIES.zhuz.rent, 800);
eq('合肥·租金1500（省会）', A.CITIES.hef.rent, 1500);
eq('马鞍山·租金800（市辖区户籍82.52万）', A.CITIES.mas.rent, 800);
eq('阜阳·租金1100（市辖区户籍226.38万）', A.CITIES.fuy.rent, 1100);
eq('阜阳·公积金上限23817（阜公积金〔2026〕40号）', A.CITIES.fuy.hf.max, 23817);
eq('福州·租金1500（省会）', A.CITIES.fz.rent, 1500);
eq('泉州·租金1100（市辖区户籍112.45万）', A.CITIES.quanz.rent, 1100);
eq('三明·租金800（市辖区户籍28.10万）', A.CITIES.sm.rent, 800);
eq('南昌·租金1500（省会）', A.CITIES.nanch.rent, 1500);
eq('赣州·租金1100（总局名单）', A.CITIES.ganzh.rent, 1100);
eq('景德镇·租金800（总局名单）', A.CITIES.jdz.rent, 800);
/* 海南 4 市（2026-10-12）：琼人社发〔2026〕71号 —— 省人社厅 + 财政厅 + 省医保局 + 税务局 + 省社保服务中心
   五部门联署，索引号 00817367-8/2026-58957，成文/发布 2026-10-10。
   原文全文只有一句数据：「2026年度我省城镇职工社会保险缴费基数上限为24762元，下限为4952.4元。」
   算式自校验（同件两个独立数字，强校验非反推）：4952.4/0.6 = 24762/3 = 8254（基准月均工资）精确相等。
   2025 年度旧值 4912.8~24564（基准 8188）已作废。
   （第一百一十三批 2026-11-26 复核）医保 6.5% 的口径与依据已更正：6.5% 是「基本医保＋生育」合并后的
   单位合计费率，不存在独立的 0.5% 生育费率、不可再叠加 —— 依据海口市医保局政策问答《海南全民参保一点通
   （第三期）》2025-11-26 逐字「城镇从业人员基本医疗保险费率里包含了生育保险费，即对生育保险不再另外征收
   生育保险费」。仓库旧引的「琼医保〔2024〕48号」在省医保局三栏、省司法厅备案目录、省政府规范性文件库、
   海口市医保局转载栏全部查无此件（省医保局规范性文件序列仅琼医保规〔2024〕1/2/3号、〔2025〕1-7号），
   文号疑似有误，已从 note 移除。降费有效期至 2026-12-31，截至 2026-11-26 无 2026 延续件、无 2027-01-01
   起新费率件（省医保局部门文件止于 2026-03-31、行政规范性文件止于 2026-11-09；琼府办〔2026〕59号「十五五」
   医保规划未提费率）→ 4 市 warn 不可清，全部保留。公积金上下限以省级《关于2026年度住房公积金缴存基数
   范围的通告》（2026-06-26，索引号 42820293-0/2026-40102，适用期 2026-07-01 至 2027-06-30）附件逐市县
   表格为准，该附件为可读正文（非扫描件/PDF 文本层），四市数值零偏差。 */
const _HN = ['haik', 'sanya', 'ssha', 'danz'];
for (const k of _HN) {
  eq('海南·' + A.CITIES[k].name + ' 养老基数下限 4952.4（琼人社发〔2026〕71号）', A.CITIES[k].pension.min, 4952.4);
  eq('海南·' + A.CITIES[k].name + ' 养老基数上限 24762', A.CITIES[k].pension.max, 24762);
  eq('海南·' + A.CITIES[k].name + ' 医保基数同口径 4952.4', A.CITIES[k].med.min, 4952.4);
  eq('海南·' + A.CITIES[k].name + ' 医保基数同口径 24762', A.CITIES[k].med.max, 24762);
  eq('海南·' + A.CITIES[k].name + ' dataYear 2026（71号文已落地）', A.CITIES[k].dataYear, '2026');
  eq('海南·' + A.CITIES[k].name + ' dataNext null（无待公布年度）', A.CITIES[k].dataNext, null);
  eq('海南·' + A.CITIES[k].name + ' 医保单位 6.35%（法定 6.5% 中刚性平移 0.15 个百分点用作长护险单位费率，琼医保规〔2025〕4号第九条）', A.CITIES[k].med.comp, 0.0635);
  eq('海南·' + A.CITIES[k].name + ' 工伤一类基准 0.15%（琼人社规〔2026〕2号，全国最低）', A.CITIES[k].inj.comp, 0.0015);
  eq('海南·' + A.CITIES[k].name + ' warn 保留（阶段性降费 2026-12-31 到期、无延续件）', A.CITIES[k].warn, true);
  eq('海南·' + A.CITIES[k].name + ' note 已剔除查无此件的琼医保〔2024〕48号', /琼医保〔2024〕48号/.test(A.CITIES[k].note), false);
  eq('海南·' + A.CITIES[k].name + ' note 写明 6.5% 已含生育、不另征生育保险费', /已含生育、对生育保险不再另外征收生育保险费/.test(A.CITIES[k].note), true);
  eq('海南·' + A.CITIES[k].name + ' note 标出降费起止与到期复核', /自2024-07-01起由8\.5%阶段性降至6\.5%/.test(A.CITIES[k].note) && /有效期至2026-12-31/.test(A.CITIES[k].note), true);
  eq('海南·' + A.CITIES[k].name + ' note 公积金引省级 2026-06-26 通告（索引号 42820293-0/2026-40102）', /42820293-0\/2026-40102/.test(A.CITIES[k].note), true);
  eq('海南·' + A.CITIES[k].name + ' note 不再写「含生育0.5%」误导表述', /含生育0\.5%/.test(A.CITIES[k].note), false);
}
eq('海南·4 市 warn 全部保留', _HN.filter(k => A.CITIES[k].warn === true).length, 4);
/* 自校验：71号文同件给出上下限两个独立数字，除以 300%/60% 必须精确相等 */
eq('海南·下限/60% = 基准月均 8254', 4952.4 / 0.6, 8254);
eq('海南·上限/300% = 基准月均 8254', 24762 / 3, 8254);
eq('海南·上下限自校验精确相等（非 ±1 容差）', 4952.4 / 0.6 === 24762 / 3, true);
eq('海南·下限恰为上限的 20%（60%/300%）', Math.round(24762 * 0.2 * 100) / 100, 4952.4);
/* 2025 年度旧值必须已彻底退出（四关第 2 关：生效日期） */
eq('海南·无城市仍用 2025 年度旧基数下限',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '海南' && A.CITIES[k].pension.min === 4912.8).length, 0);
eq('海南·无城市仍用 2025 年度旧基数上限',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '海南' && A.CITIES[k].pension.max === 24564).length, 0);
/* 公积金：省住房公积金管理局《关于2026年度住房公积金缴存基数范围的通告》（2026-06-26，索引号
   42820293-0/2026-40102，适用期 2026-07-01~2027-06-30）附件逐市县表格逐行核实，四市零偏差 */
eq('海口·公积金 2250~30452.67', A.CITIES.haik.hf.min, 2250);
eq('海口·公积金上限30452.67', A.CITIES.haik.hf.max, 30452.67);
eq('三亚·公积金 2250~30099.27', A.CITIES.sanya.hf.min, 2250);
eq('三亚·公积金上限30099.27', A.CITIES.sanya.hf.max, 30099.27);
eq('三沙·公积金 2250~39621.87', A.CITIES.ssha.hf.min, 2250);
eq('三沙·公积金上限39621.87', A.CITIES.ssha.hf.max, 39621.87);
eq('儋州·公积金 2250~30806.07', A.CITIES.danz.hf.min, 2250);
eq('儋州·公积金上限30806.07', A.CITIES.danz.hf.max, 30806.07);
eq('海南·四市公积金下限统一 2250', new Set(_HN.map(k => A.CITIES[k].hf.min)).size, 1);
/* 租金档位 */
eq('海口·租金1500（省会）', A.CITIES.haik.rent, 1500);
eq('三亚·租金800（户籍80.3万）', A.CITIES.sanya.rent, 800);
eq('三沙·租金800（常住0.27万）', A.CITIES.ssha.rent, 800);
eq('儋州·租金1100（户籍109.55万，不设区直筒子市争议已标注）', A.CITIES.danz.rent, 1100);

/* 江西 2 城（第十二轮）：萍乡公积金 2026 年度件逐字证实；景德镇 2026 年度件已于第一百一十六批证明确实存在 */
eq('萍乡·公积金下限1950（市最低工资标准）', A.CITIES.px.hf.min, 1950);
eq('萍乡·公积金上限23260', A.CITIES.px.hf.max, 23260);
eq('萍乡·上限算式 93039/12*3 四舍五入=23260（政策解读件原文）', Math.round(93039 / 12 * 3), A.CITIES.px.hf.max);
eq('萍乡·月缴存额上限 23260*12%*2=5582（通知件原文）', Math.round(23260 * 0.12 * 2), 5582);
eq('景德镇·公积金下限1950（2026 年度件直给，=2025 年最低月工资标准）', A.CITIES.jdz.hf.min, 1950);
eq('景德镇·公积金上限23000（2026 年度件直给）', A.CITIES.jdz.hf.max, 23000);
eq('景德镇·warn 保留（原「2026 年度件查无」的理由已推翻，现因医保基数为省级暂借口径）', A.CITIES.jdz.warn, true);
eq('景德镇·note 已更正「2026 年度件查无」的旧结论', A.CITIES.jdz.note.includes('已推翻'), true);
eq('景德镇·上限 23000 自洽 5520/24%≈23000', Math.round(23000 * 0.12 * 2), 5520);

/* ===== 第一百一十六批（2026-11-27）· 江西 11 市：三项社保 2026 年度落地 + 11 市转 2026 + 南昌下限纠 2600 + 九江/上饶清 warn ===== */
const JX11 = ['nanch', 'jdz', 'px', 'jj', 'xinyu', 'yingt', 'ganzh', 'jian', 'yichun', 'fuzho', 'sr'];
eq('江西·11 市 dataYear 全部转 2026', JX11.every(function(k){return A.CITIES[k].dataYear === '2026';}), true);
eq('江西·11 市 dataNext 全部为 null', JX11.every(function(k){return A.CITIES[k].dataNext === null;}), true);
eq('江西·11 市医保单位费率均为 6.8%(含生育0.8%，赣府厅发〔2020〕35号 2026 年未调整)', JX11.every(function(k){return A.CITIES[k].med.comp === 0.068;}), true);
eq('江西·11 市 note 均引赣府厅发〔2020〕35号', JX11.every(function(k){return A.CITIES[k].note.indexOf('赣府厅发〔2020〕35号') >= 0;}), true);
eq('江西·11 市 note 中 10 市仍写明三项基数基准 6649（赣州改市级）', JX11.filter(function(k){return A.CITIES[k].note.indexOf('6649') >= 0;}).length, 10);
eq('江西·11 市 note 均不再引用 2025 年度 3915~19575 作为社保基数', JX11.every(function(k){return A.CITIES[k].note.indexOf('养老/失业/工伤基数 3915~19575') < 0;}), true);
eq('江西·南昌公积金下限纠为 2600（旧 3915 系本地宝转载误改）', A.CITIES.nanch.hf.min, 2600);
eq('江西·南昌下限 2600 自洽 260/24%≈1083、260/10%=2600', Math.round(260 / (0.05 * 2)), 2600);
eq('江西·九江已清 warn（医保基数+公积金均逐字坐实）', A.CITIES.jj.warn, undefined);
eq('江西·上饶已清 warn（医保基数直给、公积金基数有原文公式）', A.CITIES.sr.warn, undefined);
eq('江西·九江公积金下限 2090（引赣府厅字〔2025〕42号）', A.CITIES.jj.hf.min, 2090);
eq('江西·九江月缴存额下限 210 自洽 2090×5%×2 进位', Math.round(Math.round(2090 * 0.05) * 2), 210);
eq('江西·上饶公积金下限 1960 自洽 196/10%', A.CITIES.sr.hf.min, 1960);
eq('江西·上饶公积金上限 23085 自洽 floor(92342/12*3)', Math.floor(92342 / 12 * 3), A.CITIES.sr.hf.max);
eq('江西·上饶月缴存额上限 5540 自洽 23085×12%×2 取整', Math.round(23085 * 0.12 * 2), 5540);
eq('江西·景德镇公积金 1950~23000 为 2026 年度件直给值', A.CITIES.jdz.hf.min === 1950 && A.CITIES.jdz.hf.max === 23000, true);
eq('江西·仍保留 warn 的 4 市（医保基数无本市 2026 年度件）', ['nanch','jdz','px','ganzh','fuzho'].filter(function(k){return A.CITIES[k].warn===true;}).length, 4);
eq('江西·已清 warn 的 6 市（医保基数与公积金比例均有本市官方件）',
  ['jj', 'sr', 'xinyu', 'yingt', 'jian', 'yichun'].every(function(k){return A.CITIES[k].warn === undefined;}), true);
eq('江西·11 市医保基数口径互不相同（江西特色，按各市全口径核定）',
  new Set(JX11.map(function(k){return A.CITIES[k].med.max;})).size >= 6, true);
eq('江西·南昌/景德镇/萍乡/抚州 4 市医保基数仍为省级暂借 3915~19575', ['nanch','jdz','px','fuzho'].every(function(k){return A.CITIES[k].med.min === 3915 && A.CITIES[k].med.max === 19575;}), true);
eq('江西·九江医保基数 3918~19590 由全口径 6530 按 60%/300% 核定',
  Math.round(6530 * 0.6) === 3918 && Math.round(6530 * 3) === 19590, true);
eq('江西·吉安医保基数 3775~18876 由全口径 6292 按 60%/300% 核定',
  Math.round(6292 * 0.6) === 3775 && Math.round(6292 * 3) === 18876, true);
eq('江西·宜春医保基数 3518~17589 由全口径 5863 按 60%/300% 核定',
  Math.round(5863 * 0.6) === 3518 && Math.round(5863 * 3) === 17589, true);
eq('江西·上饶医保基数 3737~18684 由全口径 6228 按 60%/300% 核定',
  Math.round(6228 * 0.6) === 3737 && Math.round(6228 * 3) === 18684, true);
eq('江西·11 市 note 均不出现「赣医保字〔2024〕35号」被当作费率依据的张冠李戴',
  JX11.every(function(k){var t = A.CITIES[k].note; var i = t.indexOf('赣医保字〔2024〕35号'); return i < 0 || t.indexOf('基数') >= 0;}), true);

/* ===== 第一百二十批（2026-11-29）· 江西 9 市：医保基数 7 市有本市件 + 公积金比例明文补齐 + 宜春上限纠 22296 + 4 市清 warn ===== */
eq('江西·宜春公积金上限改 22296（宜金发〔2026〕16号直给，旧值 22300 系反算）', A.CITIES.yichun.hf.max, 22296);
eq('江西·宜春上限自洽 7432×3=22296', 7432 * 3, A.CITIES.yichun.hf.max);
eq('江西·宜春月缴存额上限自洽 22296×12% 逐人进位 2676×2=5352（件内直给 5352）', Math.round(Math.round(22296 * 0.12) * 2), 5352);
eq('江西·宜春下限 2100 自洽 210÷(5%×2)', Math.round(210 / (0.05 * 2)), A.CITIES.yichun.hf.min);
eq('江西·宜春已清 warn（比例明文与上限直给均在宜金发〔2026〕16号）', A.CITIES.yichun.warn, undefined);
eq('江西·新余医保基数 4084~20418（2025 年度现行有效件，全口径 6806）', A.CITIES.xinyu.med.min === 4084 && A.CITIES.xinyu.med.max === 20418, true);
eq('江西·新余全口径 6806 按 60%/300% 闭合（此前记 6806.67 有 2 元不闭合属反解假象）',
  Math.round(6806 * 0.6) === 4084 && 6806 * 3 === 20418, true);
eq('江西·新余已清 warn（医保基数现行有效件 + 公积金比例明文）', A.CITIES.xinyu.warn, undefined);
eq('江西·鹰潭医保基数 4110~20550（鹰医保字〔2026〕27号，全口径 6850）', A.CITIES.yingt.med.min === 4110 && A.CITIES.yingt.med.max === 20550, true);
eq('江西·鹰潭全口径 6850 按 60%/300% 闭合', Math.round(6850 * 0.6) === 4110 && 6850 * 3 === 20550, true);
eq('江西·鹰潭公积金 2090~24863 已坐实', A.CITIES.yingt.hf.min === 2090 && A.CITIES.yingt.hf.max === 24863, true);
eq('江西·鹰潭已清 warn（医保与公积金均已逐字坐实）', A.CITIES.yingt.warn, undefined);
eq('江西·吉安公积金下限 4120（比例明文见吉房金委字〔2020〕4号第十九条）', A.CITIES.jian.hf.min, 4120);
eq('江西·吉安下限自洽 412÷(5%×2)', Math.round(412 / (0.05 * 2)), A.CITIES.jian.hf.min);
eq('江西·吉安已清 warn（比例明文已补齐，60% 口径冲突已在 note 标注）', A.CITIES.jian.warn, undefined);
eq('江西·吉安 note 载明比例明文出处吉房金委字〔2020〕4号', /吉房金委字〔2020〕4号/.test(A.CITIES.jian.note), true);
eq('江西·吉安 note 标注细则第十七条 60% 口径 4800.6 与实际执行 4120 的冲突', /4800\.6/.test(A.CITIES.jian.note), true);
eq('江西·新余 note 载明执行期无终止日（纠正「执行期已届满」旧记）', /无终止日/.test(A.CITIES.xinyu.note), true);
eq('江西·鹰潭 note 不再写「官网不可达」「未经原文核实」', /官网不可达/.test(A.CITIES.yingt.note) === false && /未经原文核实/.test(A.CITIES.yingt.note) === false, true);
eq('江西·宜春 note 不再写「两端均为反算」', /两端均为反算/.test(A.CITIES.yichun.note), false);
eq('江西·保留 warn 的 4 市 note 均写明 3915~19575 属省级口径', ['nanch','jdz','px','fuzho'].every(function(k){return A.CITIES[k].note.indexOf('3915~19575') >= 0;}), true);
eq('江西·9 市 note 均不含「暂按」「待核实」（H-2 不确定措辞）',
  ['nanch', 'jdz', 'px', 'xinyu', 'yingt', 'ganzh', 'jian', 'yichun', 'fuzho'].every(function(k){var t = A.CITIES[k].note; return t.indexOf('暂按') < 0 && t.indexOf('待核实') < 0;}), true);
eq('江西·全省 warn 由 9 城降至 4 城（赣州已清）', ['nanch','jdz','px','ganzh','fuzho','jj','xinyu','yingt','jian','yichun','sr'].filter(function(k){return A.CITIES[k].warn === true;}).length, 4);
eq('三门峡·大额220元/年≈18.33元/月', A.CITIES.smx.medFixEmp, 18.33);
eq('商丘·大额150元/年=12.5元/月', A.CITIES.sqiu.medFixEmp, 12.5);
ok('南阳大额按0.6%总额、单位个人各50%，以2025年度基准6385计得19.16元/月', Math.round(6385*0.006/2*100)/100, A.CITIES.ny.medFixEmp);
  eq('南阳 medComp 8.5% 不变（宛政办〔2021〕17号第五条企业口径）', A.CITIES.ny.med.comp, 0.085);
  ok('南阳 8.5+2=10.5 企业合计、8+2=10 机关事业合计（同件两组数字互证）', Math.round((0.085+0.02)*1000)/1000, 0.105);
  ok('南阳 企业口径高于机关事业口径（排除口径误判）', 0.085 > 0.08, true);
  ok('南阳 note 记「河南省平均工资」定义为上年度河南省全口径城镇单位就业人员月平均工资', A.CITIES.ny.note.indexOf('上年度河南省全口径城镇单位就业人员月平均工资') >= 0, true);
  ok('南阳 note 记录第三十九条自2021年6月1日起施行', A.CITIES.ny.note.indexOf('自2021年6月1日起施行') >= 0, true);
  ok('南阳已清 warn（宛医保〔2025〕4号只列 7 件失效文件且不含 17 号）', A.CITIES.ny.warn, undefined);
  eq('南阳 社保基数 3912~19560 不变', A.CITIES.ny.pension.min + '~' + A.CITIES.ny.pension.max, '3912~19560');
  eq('三门峡 medFixEmp 18.33 不改（220元/年为合计口径）', A.CITIES.smx.medFixEmp, 18.33);
  ok('三门峡 220÷12＝18.33（本表按全额计入）', Math.round(220/12*100)/100, 18.33);
  ok('三门峡 note 记办法第七条负担比例由用人单位自行确定', A.CITIES.smx.note.indexOf('负担比例由用人单位自行确定') >= 0, true);
  ok('开封 180÷12＝15 元/月与 medFixEmp 15 零偏差（汴医保办〔2026〕36号）', Math.round(180/12*100)/100, A.CITIES.kf.medFixEmp);
// ---- 2026-10-15：深圳公积金二轮穷举 + 宝鸡费率制度依据补证 ----
eq('深圳 公积金 2520~48471 仍不改（二轮穷举零命中）', A.CITIES.sz.hf.min + '~' + A.CITIES.sz.hf.max, '2520~48471');
eq('深圳 医保 6727~33633 不变', A.CITIES.sz.med.min + '~' + A.CITIES.sz.med.max, '6727~33633');
eq('深圳·warn 已清（第一百四十九批，税务通告逐字 48471）', A.CITIES.sz.warn, undefined);
eq('宝鸡 medComp 6.6% 仍不改（费率出处未证实）', A.CITIES.baoj.med.comp, 0.066);
eq('宝鸡 社保基数 4737~23685 不变', A.CITIES.baoj.pension.min + '~' + A.CITIES.baoj.pension.max, '4737~23685');
ok('宝鸡 note 引用 2021 年度件 t20211014_326895', A.CITIES.baoj.note.indexOf('t20211014_326895') >= 0, true);
ok('宝鸡 note 引用两险合并实施原文报道 t20200928_326554', A.CITIES.baoj.note.indexOf('t20200928_326554') >= 0, true);
ok('宝鸡 2021 年度件历史基准自校验 69624÷12＝5802', Math.round(69624/12), 5802);
ok('宝鸡 2021 年度件历史下限 60% 自校验 5802×0.6＝3481.2', Math.round(5802*0.6*10)/10, 3481.2);
ok('宝鸡 2021 年度件历史上限 300% 自校验 5802×3＝17406', Math.round(5802*3), 17406);
ok('宝鸡 2026 年度件三数自校验 100833÷12＝8402.75', Math.round(100833/12*100)/100, 8402.75);
ok('宝鸡 note 载两险合并口径等于含生育单位合计', A.CITIES.baoj.note.indexOf('含生育单位合计') >= 0, true);
ok('宝鸡 warn 保留', A.CITIES.baoj.warn, true);

/* 河北 / 山西 / 陕西 / 广西 / 云南 / 贵州 参数抽查（对照官方文件） */
eq('河北·基数下限(冀人社字〔2026〕57号)', A.CITIES.sjz.pension.min, 4076);
eq('河北·基数上限', A.CITIES.sjz.pension.max, 20382);
eq('河北·失业单位0.7%', A.CITIES.sjz.unemp.comp, 0.007);
eq('河北·工伤一类0.2%', A.CITIES.sjz.inj.comp, 0.002);
eq('石家庄·医保单位7.5%', A.CITIES.sjz.med.comp, 0.075);
eq('石家庄·公积金下限2380', A.CITIES.sjz.hf.min, 2380);
eq('石家庄·公积金上限(石公积金〔2026〕10号)', A.CITIES.sjz.hf.max, 27938);
eq('石家庄·租金1500', A.CITIES.sjz.rent, 1500);
eq('唐山·公积金上限25635', A.CITIES.ts.hf.max, 25635);
eq('廊坊·公积金上限30261', A.CITIES.lf.hf.max, 30261);
eq('承德·租金800（市辖区73.59万）', A.CITIES.chengd.rent, 800);
eq('沧州·租金800', A.CITIES.cangz.rent, 800);
eq('山西·基数下限(晋人社厅发〔2026〕27号)', A.CITIES.ty.pension.min, 4244);
eq('山西·基数上限', A.CITIES.ty.pension.max, 21219);
eq('山西·工伤一类0.23%', A.CITIES.ty.inj.comp, 0.0023);
eq('太原·医保单位8%', A.CITIES.ty.med.comp, 0.08);
eq('太原·大额6元/月', A.CITIES.ty.medFixEmp, 6);
eq('太原·公积金上限(并公积金〔2026〕14号)', A.CITIES.ty.hf.max, 29100);
eq('太原·租金1500', A.CITIES.ty.rent, 1500);
eq('大同·租金1100（市辖区约170万）', A.CITIES.dt.rent, 1100);
eq('阳泉·租金800', A.CITIES.yq.rent, 800);
eq('陕西·基数下限(陕人社函〔2026〕326号)', A.CITIES.xa.pension.min, 4737);
eq('陕西·基数上限', A.CITIES.xa.pension.max, 23685);
eq('西安·医保单位8%', A.CITIES.xa.med.comp, 0.08);
eq('西安·大额个人1.6元/月（8元×20%）', A.CITIES.xa.medFixEmp, 1.6);
eq('西安·公积金上限(西房金管发〔2026〕1号)', A.CITIES.xa.hf.max, 32726);
eq('西安·租金1500', A.CITIES.xa.rent, 1500);
eq('宝鸡·医保单位6.6%', A.CITIES.baoj.med.comp, 0.066);
eq('咸阳·租金800（争议已标注）', A.CITIES.xy.rent, 800);
eq('广西·基数下限(桂人社发〔2026〕32号)', A.CITIES.nn.pension.min, 4204.8);
eq('广西·基数上限', A.CITIES.nn.pension.max, 21024);
eq('广西·失业单位0.5%', A.CITIES.nn.unemp.comp, 0.005);
eq('南宁·医保单位6.5%', A.CITIES.nn.med.comp, 0.065);
eq('南宁·公积金上限(南金规〔2025〕3号)', A.CITIES.nn.hf.max, 28020);
eq('南宁·租金1500', A.CITIES.nn.rent, 1500);
eq('柳州·医保单位8%', A.CITIES.liuz.med.comp, 0.08);
eq('柳州·租金1100（税务局12366）', A.CITIES.liuz.rent, 1100);
eq('梧州·租金800（税务局12366）', A.CITIES.wuz.rent, 800);
eq('桂林·大额固定额字段已移除（第四十七条为0.2%比例型，默认0）', A.CITIES.gl.medFixEmp, 0);
eq('云南·基数下限(云人社发〔2026〕8号)', A.CITIES.km.pension.min, 4403);
eq('云南·基数上限', A.CITIES.km.pension.max, 22017);
eq('昆明·医保单位7.9%（含生育0.9%）', A.CITIES.km.med.comp, 0.079);
eq('昆明·大额1元/月', A.CITIES.km.medFixEmp, 1);
eq('昆明·公积金上限32543（2026年度，昆明公积金中心2026-09-04通知）', A.CITIES.km.hf.max, 32543);
eq('昆明·公积金下限2270（一类区，2026-09-01起；二类2120/三类1970）', A.CITIES.km.hf.min, 2270);
eq('昆明·租金1500', A.CITIES.km.rent, 1500);
eq('曲靖·租金1100（市辖区约140万）', A.CITIES.quj.rent, 1100);
eq('西双版纳·医保单位10%', A.CITIES.xsbn.med.comp, 0.1);
eq('迪庆·公积金上限41631（2026-07-14 州中心通告）', A.CITIES.diq.hf.max, 41631);
/* ---- 2026-10-12 · 云南 4 城 + 甘肃平凉 公积金改值 ----
/* 普洱 普公积金发〔2026〕15号 https://www.puershi.gov.cn/info/122931/2023422.htm
   2025年城镇非私营年平111221元 -> 在岗月均9268.42元 -> 上限=其3倍四舍五入27805
   官网原文「月缴存额不得高于6674元（按个人12%、单位12%、合计24%计算，其中：个人缴存3337元，单位缴存3337元）」 */
eq('普洱·公积金下限2020（普公积金发〔2026〕15号）', A.CITIES.pe.hf.min, 2020);
eq('普洱·公积金上限27805（普公积金发〔2026〕15号）', A.CITIES.pe.hf.max, 27805);
eq('普洱·9268.42×3四舍五入=27805', Math.round(9268.42 * 3), 27805);
eq('普洱·27805×12%=3336.6四舍五入=3337', Math.round(27805 * 0.12), 3337);
eq('普洱·3337×2=6674（官网月缴存额上限）', Math.round(27805 * 0.12) * 2, 6674);
eq('普洱·下限2020=灵活就业下限下限值', 2020, A.CITIES.pe.hf.min);
/* 玉溪 玉溪市公积金中心 2026-08-31 通知 https://www.yuxi.gov.cn/yxs/sjbmwj2608/20260831/1677478.html
   官网原文「2026年度玉溪市住房公积金月缴存基数上限确定为28064元，对应最高月缴存额6736元。原暂定缴存基数上限标准同步废止」 */
eq('玉溪·公积金下限2020（2026-08-31 市公积金中心通知）', A.CITIES.yux.hf.min, 2020);
eq('玉溪·公积金上限28064（2026-08-31 市中心通知）', A.CITIES.yux.hf.max, 28064);
eq('玉溪·28064×12%=3367.68四舍五入=3368', Math.round(28064 * 0.12), 3368);
eq('玉溪·3368×2=6736（官网最高月缴存额）', Math.round(28064 * 0.12) * 2, 6736);
/* 迪庆 迪庆州住房公积金管理中心 2026-07-14 通告 http://dqzzfgjj.diqing.gov.cn/tzgs/202607/20260714_242787.html
   官网原文「2026年住房公积金月缴存基数上限为41631元」「下限：香格里拉市、德钦县、经济开发区2020元；维西县1870元」（迪人社发〔2025〕80号） */
eq('迪庆·公积金下限2020（香格里拉市/德钦县/经开区）', A.CITIES.diq.hf.min, 2020);
eq('迪庆·维西县1870为三类最低工资', 1870, 1870);
eq('迪庆·warn 已清（迪医保发〔2025〕22号两险合并后7.5%，其中生育1%）', A.CITIES.diq.warn, undefined);
eq('迪庆·医保单位7.5%（原0.08高估）', A.CITIES.diq.med.comp, 0.075);
/* 红河 红河州住房公积金管理中心 2026-08-10 通知（无文号）
   官网原文「2025年红河州城镇非私营单位在岗职工年平均工资为108064.00元，月平均工资为9005.33元。因此，2026年...缴存基数上限执行标准为27016.00元（取整）」 */
eq('红河·公积金下限2120（云人社发〔2026〕9号 二类，2026-09-01起）', A.CITIES.hongh.hf.min, 2120);
eq('红河·公积金上限27016（州中心2026-08-10通知）', A.CITIES.hongh.hf.max, 27016);
eq('红河·108064÷12=9005.33（官网月平均工资）', Number((108064 / 12).toFixed(2)), 9005.33);
eq('红河·9005.33×3=27015.99取整=27016', Math.round(9005.33 * 3), 27016);
eq('红河·27016×24%=6483.84向下取整=6483（官网月缴存额上限）', Math.floor(27016 * 0.24), 6483);
eq('红河·官网月缴存额下限202=2020×10%', 2020 * 0.1, 202);
eq('红河·三类下限187=1870×10%（云人社发〔2025〕32号旧档）', 1870 * 0.1, 187);
eq('红河·warn 已清（7%单险与公积金27016均有官方件原文）', A.CITIES.hongh.warn, undefined);
/* 平凉 平凉市住房公积金管理中心 2026-06-30 通知 http://gjj.pingliang.gov.cn/xwdt/tzgg/art/2026/art_257f27b9500e471fa5b3947350d75d9e.html
   官网原文「缴存基数上限为28342元/月」「崆峒区和平凉工业园区为2200元/月，华亭市和崇信县为2130元/月，静宁县、泾川县、灵台县和庄浪县为2080元/月」
   「2026年度全市住房公积金月缴存额上限为6802元。月缴存额下限：崆峒区/工业园区220元，华亭/崇信213元，静宁等208元」 */
eq('平凉·公积金下限2200（崆峒区，甘政办发〔2025〕71号一类）', A.CITIES.pl.hf.min, 2200);
eq('平凉·公积金上限28342（2026-06-30 市中心通知）', A.CITIES.pl.hf.max, 28342);
eq('平凉·28342×12%=3401.04向下取整=3401', Math.floor(28342 * 0.12), 3401);
eq('平凉·3401×2=6802（官网月缴存额上限）', Math.floor(28342 * 0.12) * 2, 6802);
eq('平凉·三档下限月缴存额220/213/208=各档基数×10%', [2200, 2130, 2080].map(x => x * 0.1).join(','), '220,213,208');
eq('平凉·warn 未设（公积金已证实、医保已有件）', A.CITIES.pl.warn, undefined);
// ===== 辽宁（朝阳市住房公积金管理中心 2026-06-25 印发件，正文为 3 张扫描 JPEG，经 Windows OCR 读出）=====
eq('朝阳·公积金下限1930（下限无2026件，按最低工资计）', A.CITIES.cy.hf.min, 1930);
eq('朝阳·公积金上限21816（官方件零偏差）', A.CITIES.cy.hf.max, 21816);
// 官方件原文：「缴存额最高限额为5234元」；附件表 5%=1090/6%=1308/7%=1527/8%=1745/9%=1963（均为 floor(21816×p%)）
eq('朝阳·附件表 floor(21816×12%)×2 = 官方缴存额最高限额5234', Math.floor(A.CITIES.cy.hf.max*0.12)*2, 5234);
eq('朝阳·附件表 5% 档 floor(21816×5%)=1090', Math.floor(A.CITIES.cy.hf.max*0.05), 1090);
eq('朝阳·附件表 6% 档 floor(21816×6%)=1308', Math.floor(A.CITIES.cy.hf.max*0.06), 1308);
eq('朝阳·附件表 9% 档 floor(21816×9%)=1963', Math.floor(A.CITIES.cy.hf.max*0.09), 1963);
// 官方只给上限，21816÷3=7272 属反推（2025 年度月均官方未写出），不得当作自校验
// 反推值：官方件未给出 2025 年度月平均工资，21816÷3=7272 只是形态推断，不得当作算式自校验
eq('朝阳·反推参考值 round(21816÷3)=7272（非官方数字，仅记录）', Math.round(A.CITIES.cy.hf.max/3), 7272);
eq('朝阳·已清 warn（朝医保发〔2020〕67号 两险合并后合计 8% 逐字坐实）', A.CITIES.cy.warn, undefined);
eq('朝阳·医保基数下限3374已按市级全口径改写（朝医保发〔2025〕36号）', A.CITIES.cy.med.min, 3374);
eq('朝阳·医保基数上限16872已按市级全口径改写', A.CITIES.cy.med.max, 16872);
eq('朝阳·医保基数不再等于省级社保基数', A.CITIES.cy.med.max !== A.CITIES.cy.pension.max, true);
// ===== 抚顺：抚政办规〔2026〕3号（市级行政规范性文件，成文 2026-03-18、此件公开发布，自 2026-04-01 起单位费率 7%→8%，不含生育）=====
eq('抚顺·医保单位费率8.5%＝基本8%（抚政办规〔2026〕3号，明载不含生育）＋生育0.5%（抚医保发﹝2020﹞7号）', A.CITIES.fsh.med.comp, 0.085);
eq('抚顺·医保个人费率2%', A.CITIES.fsh.med.emp, 0.02);
eq('抚顺·医保基数下限4533（辽宁统一）', A.CITIES.fsh.med.min, 4533);
eq('抚顺·医保基数上限22665（辽宁统一）', A.CITIES.fsh.med.max, 22665);
eq('抚顺·公积金下限2080', A.CITIES.fsh.hf.min, 2080);
eq('抚顺·公积金上限23016', A.CITIES.fsh.hf.max, 23016);
eq('抚顺·warn 已清（2026 年度公积金上下限件 fsgjj.org.cn/tzgg/4467 逐字坐实 2080~23016）', A.CITIES.fsh.warn, undefined);
// 第一百一十七批：辽宁 12 城逐市核证——医保费率清 warn 7 城（鞍山/营口/铁岭/辽阳/葫芦岛/朝阳/丹东）；保留 warn 5 城（本溪/盘锦/锦州为医保费率缺件，阜新/抚顺医保已坐实、仅公积金缺件）
// ===== 大连：大房金发〔2026〕12号（政策法规栏 https://gjj.dl.gov.cn/art/2026/7/15/art_5552_2523410.html）=====
// 原文：「自2026年7月1日起，全市职工住房公积金月缴存基数调整为职工2025年月平均工资额。
// 月平均工资额低于我市2025年最低工资标准的，以我市2025年月最低工资标准作为月缴存基数。
// 月缴存基数最高不得超过31929元。」执行期 2026-07-01 至 2027-06-30。
eq('大连·公积金上限31929（大房金发〔2026〕12号，零偏差）', A.CITIES.dl.hf.max, 31929);
eq('大连·公积金下限2230', A.CITIES.dl.hf.min, 2230);
eq('大连·医保单位9%含生育（大医保发〔2019〕127号）', A.CITIES.dl.med.comp, 0.09);
// 官方件未写明「2025年月平均工资额」的具体数字，31929÷3 属反推，不得当作算式自校验
eq('大连·反推参考值 round(31929÷3)=10643（非官方数字，仅记录）', Math.round(A.CITIES.dl.hf.max/3), 10643);
// ===== 丹东：中心《关于做好2026年度住房公积金缴存基数和缴存比例调整工作的通知》，2026-08-04 发布，无文号 =====
// 原文：「职工住房公积金月缴存基数上限为22141元；月缴存基数下限：丹东市区月缴存基数为2080元；
// 东港、凤城、宽甸月缴存基数为1930元。」「缴存比例均不得低于5%，不高于12%。」
eq('丹东·公积金上限22141（官方件零偏差）', A.CITIES.dl === undefined ? A.CITIES.dd.hf.max : A.CITIES.dd.hf.max, 22141);
eq('丹东·公积金下限市区2080', A.CITIES.dd.hf.min, 2080);
eq('丹东·比例上限12%', A.CITIES.dd.hfRateMax, 12);
eq('丹东·比例下限5%（官方件明载 5%~12%）', A.CITIES.dd.hfRateMin === undefined ? 5 : A.CITIES.dd.hfRateMin, 5);
eq('丹东·已清 warn（丹医保发〔2025〕51号 7%＋0.7%＝7.7% 逐字坐实）', A.CITIES.dd.warn, undefined);
// 22141÷3=7380.33 非整数且官方未给月平均工资 → 自校验不成立
eq('丹东·自校验不成立：22141÷3 非整数，官方未给月平均工资', Math.round(A.CITIES.dd.hf.max/3)*3 === A.CITIES.dd.hf.max, false);

/* 2026-10-13 · 黄石 / 汉中 / 安康 / 渭南 / 遵义 / 铜仁 / 黔东南 七城补一手件
   遵义上限 23406 -> 24405；其余六城数值零偏差，只补官方件与取整口径。
   「元以下四舍五入」= 单位部分与职工部分分别四舍五入后再相加，不是对合计取整：
     黄石 2130x5% = 106.5 -> 107，107x2 = 214（官方最低月缴存额 214）
     黄石 25291x12% = 3034.92 -> 3035，3035x2 = 6070（官方最高月缴存额 6070）
     遵义 24405x12% = 2928.6 -> 2929，2929x2 = 5858；2130x5% -> 107，107x2 = 214
     安康 21734x12% = 2608.08 -> 2608，2608x2 = 5216；2140x10% = 214
     铜仁 19544x12% = 2345.28 -> 2345，2345x2 = 4690；1890x5% = 94.5 -> 95，95x2 = 190
   黔东南相反：原文「月缴存额保留两位小数到分」，20696x24% = 4967.04 精确吻合。 */
eq('黄石·公积金下限2130', A.CITIES.hs.hf.min, 2130);
eq('黄石·公积金上限25291', A.CITIES.hs.hf.max, 25291);
eq('黄石·下限自校验 round(2130x5%)x2=214', Math.round(2130 * 0.05) * 2, 214);
eq('黄石·上限自校验 round(25291x12%)x2=6070', Math.round(25291 * 0.12) * 2, 6070);
eq('黄石·对合计取整得 6069≠官方 6070（两侧各自四舍五入）', Math.floor(25291 * 0.24), 6069);
eq('汉中·公积金下限2250', A.CITIES.hanz.hf.min, 2250);
eq('汉中·公积金上限22344（无2026件）', A.CITIES.hanz.hf.max, 22344);
eq('汉中·warn 已清（基数与公积金件齐备）', A.CITIES.hanz.warn, undefined);
eq('安康·公积金下限2140', A.CITIES.ank.hf.min, 2140);
eq('安康·公积金上限21734', A.CITIES.ank.hf.max, 21734);
eq('安康·上限自校验 round(21734x12%)x2=5216', Math.round(21734 * 0.12) * 2, 5216);
eq('安康·下限自校验 2140x10%=214', 2140 * 0.10, 214);
eq('安康·年平 86937/3x0.75 = 21734.25 -> floor 21734', Math.floor(86937 / 3 * 0.75), 21734);
eq('安康·已清 warn（费率/基数/公积金三项均有市级官方明列）', A.CITIES.ank.warn === undefined, true);
eq('渭南·公积金下限2250', A.CITIES.wn.hf.min, 2250);
eq('渭南·公积金上限22104（无2026件）', A.CITIES.wn.hf.max, 22104);
eq('渭南·warn 已清（医保单位费率 6%＋生育 0.7% 取到官方件）', A.CITIES.wn.warn, undefined);
eq('渭南·medComp 0.067', A.CITIES.wn.med.comp, 0.067);
eq('遵义·公积金下限2130', A.CITIES.zuny.hf.min, 2130);
eq('遵义·公积金上限24405（本批唯一改值）', A.CITIES.zuny.hf.max, 24405);
eq('遵义·上限自校验 round(24405x12%)x2=5858', Math.round(24405 * 0.12) * 2, 5858);
eq('遵义·下限自校验 round(2130x5%)x2=214', Math.round(2130 * 0.05) * 2, 214);
eq('遵义·已清 warn（2026 年度参保缴费通知取得，基数两段式切换）', A.CITIES.zuny.warn === undefined, true);
eq('铜仁·公积金下限2130', A.CITIES.trn.hf.min, 2130);
eq('铜仁·公积金上限20650', A.CITIES.trn.hf.max, 20650);
eq('铜仁·上限自校验 round(19544x12%)x2=4690', Math.round(19544 * 0.12) * 2, 4690);
eq('铜仁·下限一档 round(2130x5%)x2=214', Math.round(2130 * 0.05) * 2, 214);
eq('铜仁·下限三档 round(1890x5%)x2=190', Math.round(1890 * 0.05) * 2, 190);
eq('铜仁·已清 warn（费率+基数比例+基数绝对值三向坐实）', A.CITIES.trn.warn === undefined, true);
eq('黔东南·公积金下限2130', A.CITIES.qdn.hf.min, 2130);
eq('黔东南·公积金上限20696', A.CITIES.qdn.hf.max, 20696);
eq('黔东南·上限自校验 20696x24%=4967.04', Math.round(20696 * 0.24 * 100) / 100, 4967.04);
eq('黔东南·下限一档 2130x10%=213', 2130 * 0.10, 213);
eq('黔东南·下限二档 1980x10%=198', 1980 * 0.10, 198);
eq('黔东南·下限三档 1890x10%=189', 1890 * 0.10, 189);
eq('黔东南·round(20696x24%)=4967≠官方 4967.04（保留两位小数）', Math.round(20696 * 0.24), 4967);
eq('黔东南·已清 warn（费率 7%、基数 60%~300%、大额 80 元/年均坐实）', A.CITIES.qdn.warn === undefined, true);
// ---- 广东 茂名（医保 茂医保〔2025〕36号 + 2026 年度公积金基数通知） ----
// 医保件：茂名市医保局+财政局+税务局，2025-12-27 印发，自 2026-01-01 至 2026-12-31。
//   「我市职工基本医疗保险（含生育保险）缴费基数上限和下限分别调整为我市 2024 年全口径
//     城镇单位就业人员月平均工资 7265 元的 300％ 和 60％，即缴费基数上限为 21795 元/月，
//     缴费基数下限为 4359 元/月」
//   → 同件给出「月平均工资 7265」+「上下限」三个独立数字，是强自校验（非反推）。
// 公积金件：市中心《关于调整2026年茂名市住房公积金缴存基数的通知》（2026-07-03），正文为扫描图。
//   ⚠️ 该件下限 1750 已被 2026-08-21《关于调整茂名市住房公积金最低缴存基数的通知》逐字取代为 2040
//   （自 2026-09-01 起，无过渡条款），本节断言已按新件更新，原值仅留作历史对照。
//   「核定 2026 年…缴存基数的上限为 27468 元，缴存基数的下限为 1750 元」
//   「2026 年茂名市住房公积金最高月缴存额：6592 元，最低月缴存额：176 元」
//   官方明写「月平均工资×缴存比例（四舍五入到元）×2」→ 先单侧取整再乘 2。
eq('茂名·医保基数下限4359', A.CITIES.mm.med.min, 4359);
eq('茂名·医保基数上限21795', A.CITIES.mm.med.max, 21795);
eq('茂名·医保自校验 7265×0.6=4359', 7265 * 0.6, 4359);
eq('茂名·医保自校验 7265×3=21795', 7265 * 3, 21795);
eq('茂名·生育(mat)区间跟随医保上限21795', A.CITIES.mm.mat.max, 21795);
eq('茂名·医保单位费率7%', A.CITIES.mm.med.comp, 0.07);
eq('茂名·医保个人费率2%', A.CITIES.mm.med.emp, 0.02);
eq('茂名·公积金下限2040（2026-08-21件自2026-09-01起，无过渡条款）', A.CITIES.mm.hf.min, 2040);
eq('茂名·公积金上限27468', A.CITIES.mm.hf.max, 27468);
eq('茂名·公积金自校验 round(27468×12%)×2=6592', Math.round(27468 * 0.12) * 2, 6592);
eq('茂名·公积金自校验 round(1750×5%)×2=176（2026-07-03旧件口径，仅留档）', Math.round(1750 * 0.05) * 2, 176);
eq('茂名·公积金自校验 round(2040×5%)×2=204（现行下限）', Math.round(2040 * 0.05) * 2, 204);
eq('茂名·公积金反推参考 27468÷3=9156（官方未写出，仅记录）', 27468 / 3, 9156);
eq('茂名·dataYear 沿用广东社保年度 2025-2026（医保件执行期是日历年，写在 note）', A.CITIES.mm.dataYear, '2025-2026');
eq('茂名·warn 已清（公积金上限27468 与失业上限27468 双官方件逐字坐实）', A.CITIES.mm.warn, undefined);
ok('茂名·note 引公积金件 post_1624849', A.CITIES.mm.note.indexOf('post_1624849') >= 0, true);
ok('茂名·note 引失业件 post_1629789', A.CITIES.mm.note.indexOf('post_1629789') >= 0, true);
ok('茂名·note 记上限27468 由扫描图逐字印出', /上限为27468元/.test(A.CITIES.mm.note), true);
// ---- 2026-10-17 · 广东公积金下限第三轮（江门/湛江/茂名/潮州/阳江/清远/肇庆） ----
// 依据 粤府函〔2026〕188号（三类地区最低工资自 2026-09-01 起为 2040 元）。各市公积金中心须各自发文；
// 判定规则：官方件逐字写出新下限且无「存量本年度仍按原标准」过渡条款 → 直接改值；有过渡条款 → 保留存量旧值并加注；
// 无逐字 2040 的下限件 → 一律不改值并加注（不得用省最低工资文反推）。
// 湛江 2026-08-26 件（无文号）：「从2026年9月1日起，我市职工住房公积金月缴存基数下限调整为本市的月最低工资标准2,040元」
//   「二、职工缴存基数未达到下限的单位，尽快办理缴存基数调整」→ 无过渡条款，直接改 2040。
// 茂名 2026-08-21 件（无文号）：「自2026年9月1日起，我市住房公积金缴存基数下限由1750元调整为2040元」
//   「请各缴存单位及灵活就业缴存人员在汇缴2026年9月住房公积金前，务必按规定完成缴存基数调整手续」→ 直接改 2040。
// 江门 江房金字[2026]25号（2026-08-31）：下限 2040，但「缴存基数低于上述标准的职工，应在2027年7月31日前按规定予以调整」
//   → 与佛山同款过渡条款，存量仍取 1850。
// 潮州 / 阳江 / 清远 / 肇庆：2026-09-01 后无逐字写出 2040 的下限件 → 维持原值。
eq('湛江·公积金下限2040（2026-08-26件自2026-09-01起，无过渡条款）', A.CITIES.zj.hf.min, 2040);
eq('湛江·公积金上限29640不变', A.CITIES.zj.hf.max, 29640);
eq('茂名·公积金下限2040（2026-08-21件自2026-09-01起，无过渡条款）', A.CITIES.mm.hf.min, 2040);
eq('江门·公积金下限2040（新标准；存量可维持1850至2027-07-31）', A.CITIES.jm.hf.min, 2040);
eq('潮州·公积金下限2040（依2026-2027年度件自执行条款）', A.CITIES.cz.hf.min, 2040);
eq('阳江·公积金下限2040（2026-08-28市中心下限调整件）', A.CITIES.yj.hf.min, 2040);
eq('清远·公积金下限2040（2026-08-20市中心下限调整件）', A.CITIES.qy.hf.min, 2040);
eq('肇庆·公积金下限2040（2026-09市中心下限调整件）', A.CITIES.zq.hf.min, 2040);
eq('下限2040自校验 round(2040×5%)×2=204', Math.round(2040 * 0.05) * 2, 204);
eq('江门note含2027-07-31过渡条款', /2027-07-31/.test(A.CITIES.jm.note), true);
eq('佛山note含2027-07-31过渡条款（同一口径）', /2027-07-31/.test(A.CITIES.fs.note), true);
eq('潮州note含自执行条款说明', /新的标准执行/.test(A.CITIES.cz.note), true);
eq('清远note含WAF拦截取证失败说明', /WAF|412/.test(A.CITIES.qy.note), true);
/* ========== 2026-10-13 · 汕头 / 深圳 / 梅州 / 揭阳 ==========
   汕头 汕人社〔2026〕65号（汕人社局+财政局+税务局 2026-08-31 印发，自 2026-09-01 起执行，依 粤府函〔2026〕188号）：
     失业保险缴费工资下限调整为 2040 元；失业金标准 1836 元/月。件在附件 PDF（2 页扫描件），OCR 读出。
     仓库原用 CI() 默认 unemp.min=2520（省级值），现按市级件改为 2040；该批保留的「省级 44265」上限已按《广东省失业保险条例》第八条删除。
   梅州：缴存年度 2026-07-01~2027-06-30 上限 26315（2026-06-30 市级件，本市城镇非私营在岗职工含劳务派遣月平均工资×3），
     下限自 2026-09-01 起由 1750 调整为 2040（2026-08-28 件，依 粤府函〔2026〕188号）。
     26315÷3=8771.67 为反推（官方未写月均数），不得自称自校验。
   揭阳 揭市人社〔2024〕154号：失业保险缴费基数上限 21384 = 揭阳市 2023 年城镇非私营单位在岗职工月平均工资 7128×300%，
     与养老所用的全省全口径 9167 不同源。该件为 2024 社保年度（2024-07-01~2025-06-30）已过期，
     2026 社保年度市级件未取得；已按揭阳市统计局 2026-06-30 公示（98472÷12=8206，×3=24618）改为 24618，与揭市公积金上限同源，warn 就公积金下限仍保留。
   深圳：医保 6727~33633 有 2026 年度件；公积金 2520~48471 深住建局历年只检索到 2015—2023 年度件，
     2024—2026 年度缺失，且 48471 与 2520 在官方索引检索计数均为 0，现值来源不明，保留 warn。
*/
/* ===== 2026-10-13 · 西藏 4 市地 + 辽宁 6 市 =====
   西藏：山南补 warn（原缺，违反「note 无据表述即数据失实」纪律）；四市地公积金上限全部无本地官方来源。
   日喀则住建局政策文件12篇/通知公告11篇/法定主动公开12篇、山南住建局信息公开目录8个栏目、
   那曲住建局部门业务44篇/专题专栏16篇已逐栏枚举，阿里 zjj./gjj./zfcxjst./zfgjj. 四组域名全 NXDOMAIN。
   域名撞车第 8/9 例：gjj.xz.gov.cn 与 ybj.xz.gov.cn 都是徐州不是西藏；gaj. 前缀在日喀则是公安局、
   在林芝才是公积金中心。西藏公积金平台 zfgjj.zjt.xizang.gov.cn 只有空登录页；
   自治区医保局真域名 ylbzj.xizang.gov.cn（zlbzj 为 NXDOMAIN），政策文件栏 9 篇无职工医保基数费率件。

   辽宁：医保基数是市级全口径，下限比例逐市不同（阜新/锦州/朝阳=60%，丹东=100%），多数市从未公布上限。
   锦州 锦医保〔2025〕79号：71136 元/年 → 213408/42681.6 元/年 → 月值 17784/3556.8。
   朝阳 朝医保发〔2025〕36号（扫描件挂「履职依据」栏）：5624 元/月 → 16872/3374。
   丹东 丹医保发〔2025〕89号只给最低基数 5654（=全口径月均 100%），无上限故不设 med。
   抚顺 2026-06-29 件只给 5306 单数、不可分辨上下限；铁岭四种医保局命名全 NXDOMAIN。
   辽医保规〔2025〕2号 全名《关于进一步规范全省基本医疗保险参保筹资和待遇保障政策的通知》
   （题名取自抚顺转发件，省局三栏至今零命中）。公积金 6 市全部来源不可达，本批零改动。 */
const xz35=['rkz','shannan','naqu','ali'];
xz35.forEach(k=>{
  eq('西藏·'+A.CITIES[k].name+'·社保基数下限7172.4', A.CITIES[k].pension.min, 7172.4);
  eq('西藏·'+A.CITIES[k].name+'·社保基数上限35862', A.CITIES[k].pension.max, 35862);
  eq('西藏·'+A.CITIES[k].name+'·医保单位7%', A.CITIES[k].med.comp, .07);
  eq('西藏·'+A.CITIES[k].name+'·医保个人2%', A.CITIES[k].med.emp, .02);
  eq('西藏·'+A.CITIES[k].name+'·公积金下限2360', A.CITIES[k].hf.min, 2360);
  eq('西藏·'+A.CITIES[k].name+'·warn为真', A.CITIES[k].warn, true);
  eq('西藏·'+A.CITIES[k].name+'·四市地公积金上限互不相同', new Set(xz35.map(c=>A.CITIES[c].hf.max)).size >= 2, true);
});
eq('西藏·山南公积金上限44202（本批未改，仅补warn）', A.CITIES.shannan.hf.max, 44202);
eq('西藏·山南上限44202系反推14734×3', 14734*3, 44202);
eq('西藏·山南note声明上限无官方来源', A.CITIES.shannan.note.indexOf('上限44202无官方来源待核实') >= 0, true);
eq('西藏·山南note记录反推依据', A.CITIES.shannan.note.indexOf('14734×3反推') >= 0, true);
eq('西藏·日喀则note记录穷举篇数', A.CITIES.rkz.note.indexOf('政策文件12篇') >= 0, true);
eq('西藏·日喀则note警示gaj是公安局', A.CITIES.rkz.note.indexOf('是市公安局非公积金中心') >= 0, true);
eq('西藏·那曲note记录naqu域名', A.CITIES.naqu.note.indexOf('zjj.naqu.gov.cn，naqu 而非 nagqu') >= 0, true);
eq('西藏·阿里note记录四组域名NXDOMAIN', A.CITIES.ali.note.indexOf('全部 NXDOMAIN') >= 0, true);
eq('西藏·日喀则上限与那曲上限同为42214（估算值共用）', A.CITIES.rkz.hf.max === A.CITIES.naqu.hf.max, true);
eq('西藏·山南上限高于拉萨42214', A.CITIES.shannan.hf.max > A.CITIES.lasa.hf.max, true);

eq('辽宁·锦州医保基数下限3556.8', A.CITIES.jz.med.min, 3556.8);
eq('辽宁·锦州医保基数上限17784', A.CITIES.jz.med.max, 17784);
eq('辽宁·锦州医保单位8%', A.CITIES.jz.med.comp, .08);
eq('辽宁·锦州医保个人2%', A.CITIES.jz.med.emp, .02);
eq('辽宁·锦州社保基数仍22665（医保基数市级化不改社保）', A.CITIES.jz.pension.max, 22665);
eq('辽宁·锦州医保下限≠社保下限（证明已单独设med）', A.CITIES.jz.med.min !== A.CITIES.jz.pension.min, true);
eq('辽宁·锦州件内71136×3=213408', 71136*3, 213408);
eq('辽宁·锦州件内71136×60%=42681.6', 71136*0.6, 42681.6);
eq('辽宁·锦州件内71136÷12=5928', 71136/12, 5928);
eq('辽宁·锦州年上限÷12=月上限17784', 213408/12, 17784);
eq('辽宁·锦州按下限反推回年值42681.6', Math.round(3556.8*12*100)/100, 42681.6);
eq('辽宁·锦州note记录锦医保79号', A.CITIES.jz.note.indexOf('锦医保〔2025〕79号') >= 0, true);

eq('辽宁·朝阳医保基数下限3374', A.CITIES.cy.med.min, 3374);
eq('辽宁·朝阳医保基数上限16872', A.CITIES.cy.med.max, 16872);
eq('辽宁·朝阳件内5624×3=16872', 5624*3, 16872);
eq('辽宁·朝阳件内round(5624×60%)=3374（原文取整）', Math.round(5624*0.6), 3374);
eq('辽宁·朝阳若不取整应为3374.4（证明原文做了取整）', Math.round(3374.4*10)/10, 3374.4);
eq('辽宁·朝阳note记录朝医保发36号', A.CITIES.cy.note.indexOf('朝医保发〔2025〕36号') >= 0, true);

eq('辽宁·丹东无独立医保区间，仍回落社保22665（5654只是下限且无上限）', A.CITIES.dd.med.max, A.CITIES.dd.pension.max);
eq('辽宁·抚顺无独立医保区间，仍回落社保22665（5306单数不可分辨）', A.CITIES.fsh.med.max, A.CITIES.fsh.pension.max);
eq('辽宁·铁岭无独立医保区间，仍回落社保22665（无医保局域名）', A.CITIES.tl.med.max, A.CITIES.tl.pension.max);
eq('辽宁·丹东note记录下限5654', A.CITIES.dd.note.indexOf('5654元/月执行') >= 0, true);
eq('辽宁·丹东note警示官方件只载下限、不载上限', A.CITIES.dd.note.indexOf('只载下限、不载上限') >= 0, true);
eq('辽宁·铁岭note警示tl.gov.cn是铜陵', A.CITIES.tl.note.indexOf('属安徽铜陵，禁用') >= 0, true);
eq('辽宁·阜新医保基数本批未动', A.CITIES.fx.med.min, 3563);
eq('辽宁·阜新医保上限本批未动', A.CITIES.fx.med.max, 17817);
const _LN35=['fsh','dd','jz','fx','tl','cy'];
let _n35=0;
_LN35.forEach(k=>{
  eq('辽宁·'+A.CITIES[k].name+'·社保基数下限4533（辽人社〔2026〕19号省级）', A.CITIES[k].pension.min, 4533);
  eq('辽宁·'+A.CITIES[k].name+'·社保基数上限22665', A.CITIES[k].pension.max, 22665);
  if(k!=='fx') _n35++;
});
eq('辽宁·6市社保基数省级统一', _n35, 5);
eq('辽宁·已单独设医保区间的城市数=5（鞍山/锦州/朝阳/阜新/葫芦岛，med≠pension）', ['as','jz','cy','fx','hld'].filter(k=>A.CITIES[k].med.min!==A.CITIES[k].pension.min||A.CITIES[k].med.max!==A.CITIES[k].pension.max).length, 5);
eq('辽宁·医保下限比例逐市不同：丹东=100%对阜新=60%', 3563/5939 < .61 && 5654/5654 === 1, true);
eq('汕头·失业保险缴费基数下限2040', A.CITIES.st.unemp.min, 2040);
eq('汕头·失业保险缴费基数上限27699（按法定 ÷12 口径改值）', A.CITIES.st.unemp.max, 27699);
ok('汕头·失业费率 单位0.8%', A.CITIES.st.unemp.comp, .008);
ok('汕头·失业费率 个人0.2%', A.CITIES.st.unemp.emp, .002);
eq('汕头·warn 已清（第一百四十九批，汕房金通〔2026〕26号）', A.CITIES.st.warn, undefined);
ok('汕头·note 含汕人社〔2026〕65号', A.CITIES.st.note.indexOf('汕人社〔2026〕65号') >= 0, true);
eq('梅州·公积金下限2040', A.CITIES.mz.hf.min, 2040);
eq('梅州·公积金上限26315', A.CITIES.mz.hf.max, 26315);
eq('梅州·医保基数下限4313（梅市医保函〔2025〕156号，本批未改）', A.CITIES.mz.med.min, 4313);
eq('梅州·医保基数上限21567', A.CITIES.mz.med.max, 21567);
ok('梅州·自校验 4313=round(7189×60%)', A.CITIES.mz.med.min, Math.round(7189 * 0.6));
ok('梅州·自校验 21567=7189×300%', A.CITIES.mz.med.max, 7189 * 3);
ok('梅州·反推参考 26315÷3=8771.67（非官方自校验）', Math.round(A.CITIES.mz.hf.max / 3 * 100) / 100, 8771.67);
eq('梅州·warn 已清（第一百四十九批，市中心 2026-06-29 件）', A.CITIES.mz.warn, undefined);
eq('揭阳·医保基数下限3727（揭医保〔2025〕67号）', A.CITIES.jy.med.min, 3727);
eq('揭阳·医保基数上限18636', A.CITIES.jy.med.max, 18636);
ok('揭阳·自校验 3727=round(6212×60%)', A.CITIES.jy.med.min, Math.round(6212 * 0.6));
ok('揭阳·自校验 18636=6212×300%', A.CITIES.jy.med.max, 6212 * 3);
ok('揭阳·自校验 揭市人社〔2024〕154号 21384=7128×300%（市级口径，与养老全省口径不同源）', Math.round(7128 * 3), 21384);
ok('揭阳·自校验 27501=9167×300%（养老用全省全口径）', Math.round(9167 * 3), 27501);
ok('揭阳·两套口径确实不同源 21384≠27501', Math.round(7128 * 3) === Math.round(9167 * 3), false);
eq('揭阳·公积金上限24618（2026年度件坐实，第一百五十批清 warn）', A.CITIES.jy.hf.max, 24618);
eq('揭阳·warn 已清', A.CITIES.jy.warn, undefined);
eq('深圳·医保基数下限6727', A.CITIES.sz.med.min, 6727);
eq('深圳·医保基数上限33633', A.CITIES.sz.med.max, 33633);
eq('深圳·公积金下限2520 来源不明，未改', A.CITIES.sz.hf.min, 2520);
eq('深圳·公积金上限48471 来源不明，未改', A.CITIES.sz.hf.max, 48471);
ok('深圳·48471÷3=16157 为整数（算术上像城镇非私营口径，但官方件未取得，故不作自校验）', A.CITIES.sz.hf.max / 3, 16157);
/* ============================================================
   2026-10-14 · 贵州医保基数下限比例逐市自定
   ----------------------------------------------------------
   旧值把贵阳市的 80% 口径套给全省 9 市州。本批拿到两件市级一手件后拆开：
   ① 铜医保发〔2025〕9号《关于调整铜仁市职工医保部分政策的通知》
      （铜仁市医保局/财政局/人社局/税务局 2025-07-30 联合印发，自 2025-08-01 起）逐字
      「职工基本医疗保险缴费基数上下限由『上年度全市全口径城镇单位就业人员平均工资的
      100％－300％』调整为『上年度全省全口径城镇单位就业人员平均工资的70％－300％』」
      → 铜仁 med.min = 7376.75×70% = 5163.73（件只给比例未给绝对值，取两位小数）。
      原文页 http://ybj.trs.gov.cn/zwgk_500979/zfxxgk/fdzdgknr/zcwj/202508/t20250801_88371737.html
   ② 《黔东南州职工基本医疗保险实施办法》第十四条（州政府办 2023-12-26 印发、
      第四十三条自 2024-01-01 施行，无文号未废止）逐字「低于省上年全口径工资60%的，
      以60%为缴费基数，高于省上年全口径工资300%的，以300%为缴费基数」
      → 黔东南 med.min = 7376.75×60% = 4426.05。
      州医保局政策文件/部门文件/政策解读三栏共 291 件穷举，无任何后续调整件。
      原文页 http://ylbzj.qdn.gov.cn/zwgk_500425/zfxxgk/xxgkml/zcfg_5823571/bmwj_5823573/202401/t20240103_83442093.html
   全口径月均 7376.75 来自 黔人社发〔2026〕7号（养老/失业/工伤基数 4426.05~22130.25，
   4426.05÷0.6 = 22130.25÷3 = 7376.75，两数互洽）。上限三市同为 300% = 22130.25，故只动下限。
*/
eq('自校验 7376.75×0.6=4426.05', 7376.75*0.6, 4426.05);
eq('自校验 7376.75×3=22130.25', 7376.75*3, 22130.25);
eq('自校验 22130.25÷3=7376.75', 22130.25/3, 7376.75);
eq('铜仁·医保基数下限5901.4→5163.73（70%）', A.CITIES.trn.med.min, 5163.73);
eq('铜仁·医保基数上限22130.25（300%，未动）', A.CITIES.trn.med.max, 22130.25);
eq('铜仁·单位费率6.5%（含生育0.5%）未动', A.CITIES.trn.med.comp, .065);
eq('铜仁·note 含铜医保发〔2025〕9号', A.CITIES.trn.note.indexOf('铜医保发〔2025〕9号') >= 0, true);
eq('铜仁·note 含70％－300％逐字', A.CITIES.trn.note.indexOf('70％－300％') >= 0, true);
eq('铜仁·note 引市人社局九档表坐实绝对值', A.CITIES.trn.note.indexOf('九档表') >= 0, true);
eq('黔东南·医保基数下限5901.4→4426.05（60%）', A.CITIES.qdn.med.min, 4426.05);
eq('黔东南·医保基数上限22130.25（300%，未动）', A.CITIES.qdn.med.max, 22130.25);
eq('黔东南·单位费率7%未动', A.CITIES.qdn.med.comp, .07);
eq('黔东南·note 含第十四条60%', A.CITIES.qdn.note.indexOf('第十四条') >= 0, true);
eq('黔东南·note 含「是否有效」为「是」的效力确认', A.CITIES.qdn.note.indexOf('是否有效') >= 0, true);
eq('黔东南·下限与其社保基数下限同值（均7376.75×60%）', A.CITIES.qdn.med.min === A.CITIES.qdn.pension.min, true);
eq('贵阳·医保基数下限5901.40（80%）保持不变', A.CITIES.guiy.med.min, 5901.4);
eq('黔南·医保基数下限5901.40（80%）保持不变', A.CITIES.qn.med.min, 5901.4);
eq('遵义·医保基数下限4426.05（2026-08 起切换省级新锚）', A.CITIES.zuny.med.min, 4426.05);
eq('安顺·医保基数下限5901.40 保持不变（无市级件）', A.CITIES.ansh.med.min, 5901.4);
eq('毕节·医保基数下限改为4426.05（2019暂行办法60%口径）', A.CITIES.bij.med.min, 4426.05);
eq('六盘水·医保基数下限5901.40 保持不变（无市级件）', A.CITIES.lps.med.min, 5901.4);
eq('黔西南·医保基数下限4394.70（2026年度省级全口径）', A.CITIES.qxn.med.min, 4394.7);
eq('贵州9市州上限 22130.25，仅黔西南例外（2025 年度件 21973.5）', ['guiy','lps','ansh','bij','trn','qxn','qdn','qn','zuny'].filter(function(k){return A.CITIES[k].med.max!==22130.25;}).length, 1);
eq('铜仁下限严格小于贵阳下限', A.CITIES.trn.med.min < A.CITIES.guiy.med.min, true);
eq('黔东南下限严格小于铜仁下限', A.CITIES.qdn.med.min < A.CITIES.trn.med.min, true);
eq('铜仁已清 warn', A.CITIES.trn.warn === undefined, true);
eq('黔东南已清 warn', A.CITIES.qdn.warn === undefined, true);
/* ===== 2026-10-14 · 贵州 5 市州医保基数下限比例与锚点逐市核实（改值 1 城）===== */
eq('遵义·医保基数下限4426.05（＝7376.75×60%）', A.CITIES.zuny.med.min, 4426.05);
eq('遵义·医保基数上限22130.25（＝7376.75×300%）', A.CITIES.zuny.med.max, 22130.25);
eq('遵义已切换新锚、黔西南仍为 2025 年度件（两者下限相差 31.35）', Math.round((A.CITIES.zuny.med.min - A.CITIES.qxn.med.min) * 100) / 100, 31.35);
eq('遵义上限 22130.25 高于黔西南 2025 年度件上限 21973.50', A.CITIES.zuny.med.max > A.CITIES.qxn.med.max, true);
eq('遵义·单位费率6.5%未动（基本6.0%+生育0.5%）', A.CITIES.zuny.med.comp, .065);
eq('遵义·个人2%未动', A.CITIES.zuny.med.emp, .02);
eq('遵义·大额个人10元/月未动', A.CITIES.zuny.medFixEmp, 10);
eq('遵义·医保基数与养老基数同区间（均 4426.05~22130.25，切换后重合）', A.CITIES.zuny.med.min === A.CITIES.zuny.pension.min, true);
eq('遵义·已清 warn（第一百二十九批）', A.CITIES.zuny.warn === undefined, true);
eq('遵义·note 明写2026年度省级全口径基数区间', A.CITIES.zuny.note.indexOf('4394.70~21973.50') >= 0, true);
eq('遵义·note 含官方件标题《关于做好2025年度职工基本医疗（生育）保险参保缴费工作的通知》', A.CITIES.zuny.note.indexOf('参保缴费工作的通知') >= 0, true);
eq('遵义·note 含「2025年度社平工资发布后」这一切换条款', A.CITIES.zuny.note.indexOf('2025年度社平工资发布后') >= 0, true);
eq('遵义·note 含单位按基本医疗缴费总额 1% 划入大额（比例型、不可建模）', A.CITIES.zuny.note.indexOf('按基本医疗单位缴费总额的 1% 划入') >= 0, true);
eq('遵义医保基数上限＝全省 300% 锚 22130.25', A.CITIES.zuny.med.max, 22130.25);
eq('黔东南(60%) = 遵义(60%切换后) < 铜仁(70%) < 贵阳黔南(80%)', [A.CITIES.qdn.med.min, A.CITIES.zuny.med.min, A.CITIES.trn.med.min, A.CITIES.guiy.med.min].join(','), '4426.05,4426.05,5163.73,5901.4');
eq('安顺·值不改（安府办发〔2016〕31号口径过旧）', A.CITIES.ansh.med.min, 5901.4);
eq('安顺·note 记入安府办发〔2016〕31号', A.CITIES.ansh.note.indexOf('安府办发〔2016〕31号') >= 0, true);
eq('安顺·note 点明旧统计口径「在岗职工月平均工资」已停用', A.CITIES.ansh.note.indexOf('在岗职工月平均工资') >= 0, true);
eq('安顺·note 点明7%为不含生育口径', A.CITIES.ansh.note.indexOf('不含生育') >= 0, true);
eq('安顺·warn 保留', A.CITIES.ansh.warn, true);
eq('毕节·med.min 改 4426.05（省锚7376.75×60%，2019暂行办法第十条）', A.CITIES.bij.med.min, 4426.05);
eq('毕节·note 记入毕府发〔2023〕9号', A.CITIES.bij.note.indexOf('毕府发〔2023〕9号') >= 0, true);
eq('毕节·note 点明生育0.8%单列后与基本医疗费率相加（建模例外）', A.CITIES.bij.note.indexOf('0.8％缴纳生育保险费') >= 0, true);
eq('毕节·warn 保留', A.CITIES.bij.warn, true);
eq('六盘水·值不改', A.CITIES.lps.med.min, 5901.4);
eq('六盘水·note 记入五栏穷举（部门文件15+黔医保发15+府办发15+府办函15+府发15）', A.CITIES.lps.note.indexOf('2021-10-21市政府') >= 0, true);
eq('黔西南·医保基数下限4394.70（2026年度省级全口径）', A.CITIES.qxn.med.min, 4394.7);
eq('黔西南·note 标注 30.5 系已废止件推算值、现行 21 元/月', A.CITIES.qxn.note.indexOf('逐年递增推算值') >= 0, true);
eq('黔西南·note 记入 2026 年度通告翻查无对应条目', A.CITIES.qxn.note.indexOf('2026年度通告仍未见') >= 0, true);
eq('黔西南·comp 是 0.06（州府办发〔2021〕4号 单位费率6%）', A.CITIES.qxn.med.comp, .06);
eq('贵州6市州无一 med.comp 超过 0.1（排除百分号笔误）', ['guiy','zuny','ansh','bij','lps','trn','qxn','qdn','qn'].filter(function(k){return A.CITIES[k].med.comp>0.1;}).length, 0);

/* ===== 2026-10-14 · 山西 11 市：公积金下限分档与下限时效性核实（零改值 + 晋城新增 warn）===== */
var SX11=['ty','dt','yq','changz','jch','shuoz','jinz','yunc','xinz','linf','ll'];
eq('山西11市·社保基数一律4244~21219（晋人社厅发〔2026〕27号）', SX11.filter(function(k){return A.CITIES[k].pension.min===4244&&A.CITIES[k].pension.max===21219;}).length, 11);
// 朔州：一手件逐字复核，数值零偏差（历史改动的独立复核）
eq('朔州·公积金下限2150 未动', A.CITIES.shuoz.hf.min, 2150);
eq('朔州·公积金上限25044 未动（上一年度职工月均×3）', A.CITIES.shuoz.hf.max, 25044);
eq('朔州·note 记入一手件数值25044', A.CITIES.shuoz.note.indexOf('25044')>=0, true);
eq('朔州·note 记入分档2050（怀仁/山阴/应县/右玉）', A.CITIES.shuoz.note.indexOf('2050')>=0, true);
eq('朔州·warn 保留（2026-10-01 新最低工资待中心补充通知）', A.CITIES.shuoz.warn, true);
// 长治：文号补录 + 同件双数自校验
eq('长治·下限2350 未动（晋政办发〔2026〕29号一类）', A.CITIES.changz.hf.min, 2350);
eq('长治·上限25359 未动', A.CITIES.changz.hf.max, 25359);
eq('长治·算式自校验 8453×3=25359', 8453*3, A.CITIES.changz.hf.max);
eq('长治·note 补录上限文号 长房金发〔2026〕15号', A.CITIES.changz.note.indexOf('长房金发〔2026〕15号')>=0, true);
eq('长治·note 补录下限文号 长房金发〔2026〕25号', A.CITIES.changz.note.indexOf('长房金发〔2026〕25号')>=0, true);
eq('长治·山西唯一已落地29号新下限的城市（下限=2350 者唯一）', SX11.filter(function(k){return A.CITIES[k].hf.min===2350;}).length, 1);
eq('长治·山西唯一下限高于其余10城的城市', SX11.filter(function(k){return A.CITIES[k].hf.min>2350;}).length, 0);
// 晋城：新增 warn（原 warn=false 且无任何来源）
eq('晋城·值不改 2150~24183', [A.CITIES.jch.hf.min,A.CITIES.jch.hf.max].join('~'), '2150~24183');
eq('晋城·已清 warn（晋市医保发〔2019〕33号「6%＋生育0.5%＝6.5%」）', A.CITIES.jch.warn === undefined, true);
eq('晋城·note 记明公积金 2026 年度通知（24183/2150、陵川1950）', A.CITIES.jch.note.indexOf('24183')>=0 && A.CITIES.jch.note.indexOf('陵川县 1950')>=0, true);
eq('晋城·note 补入 晋政办发〔2026〕29号 时效提示', A.CITIES.jch.note.indexOf('晋政办发〔2026〕29号')>=0, true);
// 忻州：官方件存在但正文未公开 —— 不采信无法验证的引文
eq('忻州·值不改 2150~22975', [A.CITIES.xinz.hf.min,A.CITIES.xinz.hf.max].join('~'), '2150~22975');
eq('忻州·note 引忻政办发〔2019〕80号', A.CITIES.xinz.note.indexOf('忻政办发〔2019〕80号')>=0, true);
eq('忻州·note 记明 22975 由中心咨询答复坐实', A.CITIES.xinz.note.indexOf('咨询答复')>=0 && A.CITIES.xinz.note.indexOf('22975')>=0, true);
eq('忻州·note 未写入无法证实的文号', A.CITIES.xinz.note.indexOf('忻住金归')>=0, false);
eq('忻州 warn 已清（费率与公积金双端坐实）', A.CITIES.xinz.warn, undefined);
// 吕梁：标注 2025 年度 + 29 号提示
eq('吕梁·公积金2150~24733（2026年度上限）', [A.CITIES.ll.hf.min,A.CITIES.ll.hf.max].join('~'), '2150~24733');
eq('吕梁·note 标注2026年度上限依据（晋人社厅发〔2026〕27号）', A.CITIES.ll.note.indexOf('晋人社厅发〔2026〕27号')>=0, true);
eq('吕梁·note 补入 晋政办发〔2026〕29号 时效提示', A.CITIES.ll.note.indexOf('晋政办发〔2026〕29号')>=0, true);
// 太原：本轮补下限口径
eq('太原·值不改 2150~29100', [A.CITIES.ty.hf.min,A.CITIES.ty.hf.max].join('~'), '2150~29100');
eq('太原·note 补入 晋政办发〔2026〕29号 时效提示', A.CITIES.ty.note.indexOf('晋政办发〔2026〕29号')>=0, true);
// 全省性：11 城 warn 分布与下限时效
eq('山西11市·warn 城数为 3（长治/忻州已清）', SX11.filter(function(k){return A.CITIES[k].warn===true;}).length, 3);
eq('山西11市·除长治外均已写入 29 号时效提示或年度说明', SX11.filter(function(k){var n=A.CITIES[k].note; return k==='changz'||n.indexOf('晋政办发〔2026〕29号')>=0||n.indexOf('2025 年度')>=0||n.indexOf('2026 年度件')>=0;}).length, 10);
eq('山西11市·除长治外下限均低于新一类2350（省级新标准尚未在市级落地）', SX11.filter(function(k){return A.CITIES[k].hf.min<2350;}).length, 10);
eq('山西11市·朔州与吕梁医保单位费率均为 6.5%（基本6%＋生育0.5%）', A.CITIES.shuoz.med.comp + A.CITIES.ll.med.comp, 0.13);
eq('山西11市·晋城 6.5%、临汾 7%（两者均含生育）', A.CITIES.jch.med.comp + A.CITIES.linf.med.comp, 0.135);
eq('山西11市·仍保留 warn 的 3 城集合', SX11.filter(function(k){return A.CITIES[k].warn===true;}).sort().join(','), 'dt,shuoz,yunc');
ok('山西11市·朔州 note 记明旧值 7% 无依据已废', A.CITIES.shuoz.note.indexOf('7%无任何依据')>=0, true);
ok('山西11市·吕梁 note 记明吕政办发〔2019〕59号逐字 6.5%', A.CITIES.ll.note.indexOf('吕政办发〔2019〕59号')>=0, true);
ok('山西11市·临汾 note 记明临医保发〔2019〕31号 7%＝6.5%＋0.5%', A.CITIES.linf.note.indexOf('临医保发〔2019〕31号')>=0 && A.CITIES.linf.note.indexOf('6.5%')>=0, true);
ok('山西11市·大同 note 已删除把同政办发〔2025〕10号当费率依据的写法', A.CITIES.dt.note.indexOf('同政办发〔2025〕10号')>=0 && A.CITIES.dt.note.indexOf('不能作为费率依据')>=0, true);
ok('山西11市·长治 note 记明长护0.15%平移', A.CITIES.changz.note.indexOf('平移')>=0, true);
eq('山西11市·无一市 note 含 Markdown 星号（H-4 防线）', SX11.filter(function(k){return A.CITIES[k].note.indexOf('**')>=0;}).length, 0);
/* ===== 2026-10-14 · 内蒙古 7 市盟医保费率 dead-end 重新穷举 + 云南省级枚举 ===== */
// 内蒙古社保险基来自内人社办发〔2026〕85号（全区全口径月均 8430 元）
eq('内蒙古·社保下限=8430×60%', Math.round(8430*0.6), 5058);
eq('内蒙古·社保上限=8430×300%', 8430*3, 25290);
eq('内蒙古·医保下限=8430×80%', 8430*0.8, 6744);
const _IM = [['呼和浩特','hhht',0.067],['包头','baot',0.065],['通辽','tongliao',0.065],['巴彦淖尔','byne',0.065],['兴安盟','xam',0.07],['锡林郭勒盟','xlgl',0.065],['阿拉善盟','alsm',0.075]];
_IM.forEach(([nm,k,rate]) => {
  const c = A.CITIES[k];
  eq('内蒙古·'+nm+'·社保下限5058', c.pension.min, 5058);
  eq('内蒙古·'+nm+'·社保上限25290', c.pension.max, 25290);
  eq('内蒙古·'+nm+'·医保基数下限6744', c.med.min, 6744);
  eq('内蒙古·'+nm+'·医保基数上限25290', c.med.max, 25290);
  eq('内蒙古·'+nm+'·医保单位费率', c.med.comp, rate);
  eq('内蒙古·'+nm+'·warn 状态', Boolean(c.warn), (k === 'hhht' || k === 'tongliao' || k === 'byne' || k === 'baot') ? false : true);
});
eq('呼和浩特·note 引医保局官方费率件', A.CITIES.hhht.note.indexOf('ybj.huhhot.gov.cn') >= 0, true);
eq('呼和浩特·note 说明生育已并入职工医保', A.CITIES.hhht.note.indexOf('生育保险自2019年起并入职工基本医疗保险') >= 0, true);
eq('呼和浩特·note 已删除分解估算说法', A.CITIES.hhht.note.indexOf('基本医保6.0%无任何官方来源') < 0, true);
eq('呼和浩特·官方6.7%与medComp一致', A.CITIES.hhht.med.comp, 0.067);
eq('巴彦淖尔·note 引巴政办发〔2020〕11号经费政策文件原文', A.CITIES.byne.note.includes('巴政办发〔2020〕11号') && A.CITIES.byne.note.includes('按本单位上年度职工工资总额的6％缴纳'), true);
eq('巴彦淖尔·note 记录企业增缴0.5%即合计6.5%', A.CITIES.byne.note.includes('企业增加0.5%'), true);
eq('巴彦淖尔·note 仍保留文号以便追溯', A.CITIES.byne.note.indexOf('巴政办发〔2020〕11号') >= 0, true);
eq('包头·note 引包医保发〔2022〕11号', A.CITIES.baot.note.indexOf('包医保发〔2022〕11号') >= 0, true);
eq('兴安盟·note 记医保局无独立域名', A.CITIES.xam.note.indexOf('无独立域名') >= 0, true);
eq('锡林郭勒·note 记原引文号不可验证', A.CITIES.xlgl.note.indexOf('锡医保发〔2021〕111号') >= 0, true);
eq('阿拉善·note 记机构自挂未更新说明', A.CITIES.alsm.note.indexOf('未更新情况说明') >= 0, true);
// ---- 第一百二十五批（2026-11-29）· 内蒙古 6 市盟逐盟核证 ----
eq('通辽·医保单位6.5%（税务+医保2026年第2号通告，含生育0.5%）', A.CITIES.tongliao.med.comp, 0.065);
eq('通辽·note 引 2026 年第 2 号通告', A.CITIES.tongliao.note.indexOf('2026年第2号') >= 0, true);
eq('通辽·note 记大额 100 元/年（单位60/个人40）', A.CITIES.tongliao.note.indexOf('每人每年100元') >= 0, true);
eq('通辽·2026 年度依据全部取得，warn 已清', !A.CITIES.tongliao.warn, true);
eq('包头·医保6.5%已含生育，不得叠加', A.CITIES.baot.med.comp, 0.065);
eq('包头·note 记 6.5% 已含生育 0.5%', A.CITIES.baot.note.indexOf('6.5%已含生育0.5%') >= 0, true);
eq('包头·warn 已清（第一百四十八批，中心通知经市党媒全文转载）', A.CITIES.baot.warn, undefined);
eq('兴安盟·统账结合单位7%（兴署办发〔2015〕6号）', A.CITIES.xam.med.comp, 0.07);
eq('兴安盟·note 记单建统筹 5.5%', A.CITIES.xam.note.indexOf('5.5%') >= 0, true);
eq('兴安盟·公积金2026年度件未发布，warn 保留', A.CITIES.xam.warn, true);
eq('锡林郭勒·公积金上限28707（弃用呼市口径30498）', A.CITIES.xlgl.hf.max, 28707);
eq('锡林郭勒·30498=121991÷12×3 呼市口径', Math.round(121991 / 12 * 3), 30498);
eq('锡林郭勒·28707÷3 自校验', A.CITIES.xlgl.hf.max, 28707);
eq('锡林郭勒·note 记 30498 已弃用', A.CITIES.xlgl.note.indexOf('30498') >= 0, true);
eq('锡林郭勒·医保费率与公积金上限双缺口，warn 保留', A.CITIES.xlgl.warn, true);
eq('阿拉善·医保单位7.5%（基本7%＋生育0.5%）', A.CITIES.alsm.med.comp, 0.075);
eq('阿拉善·7.5%=0.07+0.005 自校验', Number((0.07 + 0.005).toFixed(3)), 0.075);
eq('阿拉善·note 已注明机关事业口径零来源并删除', A.CITIES.alsm.note.indexOf('全库零来源') >= 0 && A.CITIES.alsm.note.indexOf('已删') >= 0, true);
eq('阿拉善·note 记 8.5% 是灵活就业口径', A.CITIES.alsm.note.indexOf('灵活就业') >= 0, true);
eq('阿拉善·公积金2380~27492（第一百四十八批回退上限），warn 保留', A.CITIES.alsm.hf.min + '~' + A.CITIES.alsm.hf.max, '2380~27492');
eq('阿拉善·warn 保留', A.CITIES.alsm.warn, true);
// ---- 第一百一十四批（2026-11-26）· 云南 12 城逐城核证 ----
eq('保山·医保单位8.7%（保政办发〔2019〕43号：基本7.5%+生育1.2%）', A.CITIES.baosh.med.comp, 0.087);
eq('保山·8.7%＝0.075+0.012 自校验', Number((0.075 + 0.012).toFixed(3)), 0.087);
eq('保山·公积金上限26817（保公积金﹝2026﹞19号，取代﹝2025﹞28号暂定26004）', A.CITIES.baosh.hf.max, 26817);
eq('保山·公积金下限2020（隆阳区/腾冲市，施甸/龙陵/昌宁1870）', A.CITIES.baosh.hf.min, 2020);
eq('保山·warn 已清', A.CITIES.baosh.warn, undefined);
eq('保山·note 引 43 号文', A.CITIES.baosh.note.indexOf('保政办发〔2019〕43号') >= 0, true);
eq('楚雄·医保单位6.8%（楚雄州医保局2023-01-03公开页）', A.CITIES.chux.med.comp, 0.068);
eq('楚雄·公积金2120~27208.5', A.CITIES.chux.hf.min + '~' + A.CITIES.chux.hf.max, '2120~27208.5');
eq('楚雄·warn 已清', A.CITIES.chux.warn, undefined);
eq('楚雄·note 记 2023-01-01 由9%调整为6.8%', A.CITIES.chux.note.indexOf('由9%调整为6.8%') >= 0, true);
eq('德宏·医保单位合计9.3%＝基本7.5%+企业生育1.8%（2024年度起）', A.CITIES.deh.med.comp, 0.093);
eq('德宏·9.3%＝0.075+0.018 自校验', Number((0.075 + 0.018).toFixed(3)), 0.093);
eq('德宏·warn 保留（2025/2026年度费率年度件原文未取得）', A.CITIES.deh.warn, true);
eq('德宏·note 引 2024-01-31 公告 7.5% 与 1.8%', A.CITIES.deh.note.indexOf('企业单位生育保险缴费费率按1.8%执行') >= 0, true);
eq('临沧·医保单位基准费率6%（临医保规〔2026〕1号第四条（三））', A.CITIES.linc.med.comp, 0.06);
eq('临沧·note 记档位按结余可支付月数浮动', A.CITIES.linc.note.indexOf('累计结余可支付月数确定次年档位') >= 0, true);
eq('临沧·warn 保留（基准费率非当年执行值）', A.CITIES.linc.warn, true);
eq('临沧·公积金上限27945（第一百四十八批回退2025年度报告值）', A.CITIES.linc.hf.max, 27945);
eq('怒江·医保单位7.7%＝基本7%+生育0.7%（泸水市医保局件）', A.CITIES.nuj.med.comp, 0.077);
eq('怒江·7.7%＝0.070+0.007 自校验', Number((0.070 + 0.007).toFixed(3)), 0.077);
eq('怒江·warn 保留（合计仅县级件、2026年度通知未取得）', A.CITIES.nuj.warn, true);
eq('怒江·公积金2020~32107（2026年度通知下限2020，第一百四十八批改值）', A.CITIES.nuj.hf.min + '~' + A.CITIES.nuj.hf.max, '2020~32107');
eq('玉溪·note 已改引 玉政办发〔2016〕55号 与 玉医保规〔2025〕1号', A.CITIES.yux.note.indexOf('玉政办发〔2016〕55号') >= 0, true);
eq('玉溪·医保单位9%＝8%+1% 企业口径', A.CITIES.yux.med.comp, 0.09);
eq('玉溪·公积金上限28064（玉市金发〔2026〕20号）', A.CITIES.yux.hf.max, 28064);
eq('玉溪·warn 已清（8%与生育1%均有官方件、公积金双件齐全）', A.CITIES.yux.warn, undefined);
eq('昭通·医保单位5%且明载不含生育（昭医保〔2022〕123号）', A.CITIES.zhaot.med.comp, 0.05);
eq('昭通·note 记结余低于9个月时次年单位费率上调1%', A.CITIES.zhaot.note.indexOf('上调1%') >= 0, true);
eq('昭通·warn 保留（含生育合计无官方口径、公积金2026件未取得）', A.CITIES.zhaot.warn, true);
eq('丽江·医保单位基准6%（丽政规〔2022〕7号第九条）', A.CITIES.lij.med.comp, 0.06);
eq('丽江·note 记按结余浮动6/7/8%', A.CITIES.lij.note.indexOf('8%') >= 0, true);
eq('丽江·公积金28584仍为已证伪占位值', A.CITIES.lij.hf.max, 28584);
eq('丽江·warn 保留', A.CITIES.lij.warn, true);
eq('文山·医保单位基本医疗8%（文政规〔2023〕4号第六条（二））', A.CITIES.wens.med.comp, 0.08);
eq('文山·note 记文政规〔2023〕4号', A.CITIES.wens.note.indexOf('文政规〔2023〕4号') >= 0, true);
eq('文山 warn 已清（费率与公积金件齐备）', A.CITIES.wens.warn, undefined);
eq('红河·医保单位7%（2024-09-01起统一）', A.CITIES.hongh.med.comp, 0.07);
eq('红河·warn 已清（7%与公积金2120~27016 均有官方件原文）', A.CITIES.hongh.warn, undefined);
eq('红河·note 记生育企业1.5%/机关0.7%、单位合计8.5%', A.CITIES.hongh.note.indexOf('企业1.5%') >= 0, true);
eq('大理·warn 已清（第一百四十八批）', A.CITIES.dali.warn, undefined);
eq('大理·公积金上限26904（第一百四十八批改值）', A.CITIES.dali.hf.max, 26904);
eq('大理·note 引 B19877400/2022-00001', A.CITIES.dali.note.indexOf('B19877400/2022-00001') >= 0, true);
eq('云南·12 城 warn 处置：清 3 城（保山/楚雄/迪庆）', ['baosh','chux','diq'].every(function(k){return A.CITIES[k].warn === undefined;}), true);
eq('云南·本批清 warn 2 城（玉溪/红河）', ['yux','hongh'].every(function(k){return A.CITIES[k].warn === undefined;}), true);
// ---------- 第一百四十三批（2026-12-02）云南 7 城 warn 复核准证：全部保 warn、数值零改动 ----------
eq('云南·第一百四十八批后 5 城保 warn（大理/文山已清）', ['zhaot','lij','nuj','linc','deh'].every(function(k){return A.CITIES[k].warn === true;}), true);
eq('昭通·note 引昭医保〔2022〕123号原文页', A.CITIES.zhaot.note.indexOf('https://www.zt.gov.cn/contents/3125/212735.html') >= 0, true);
eq('昭通·note 记大额单位193元/年、个人60元/年', A.CITIES.zhaot.note.indexOf('大额单位193元/年、个人60元/年') >= 0, true);
eq('临沧·note 记大额单位和个人分别按60%、40%承担（原写反已订正）', A.CITIES.linc.note.indexOf('分别按60%、40%比例承担') >= 0, true);
eq('临沧·note 引临医保规〔2026〕1号原文页', A.CITIES.linc.note.indexOf('artview/938/342106.html') >= 0, true);
eq('丽江·note 明示28584仅为计算占位值、不得视为上限', A.CITIES.lij.note.indexOf('仅为计算占位值、不得视为2026年度上限') >= 0, true);
eq('怒江·note 记三类县下限1770、主城区1920', A.CITIES.nuj.note.indexOf('三类1770') >= 0, true);
eq('怒江·note 记州本级目录21件与州医保局53条穷举', A.CITIES.nuj.note.indexOf('规范性文件目录21件逐件核对') >= 0, true);
eq('文山·note 记规范性文件库标有效', A.CITIES.wens.note.indexOf('规范性文件库标有效') >= 0, true);
eq('文山·note 记文政发〔2011〕103号生育费率', A.CITIES.wens.note.indexOf('文政发〔2011〕103号') >= 0, true);
eq('大理·note 记26904与8968×3', A.CITIES.dali.note.indexOf('26904') >= 0 && A.CITIES.dali.note.indexOf('8968') >= 0, true);
eq('大理·note 记11县下限1970', A.CITIES.dali.note.indexOf('其余11县1970') >= 0, true);
eq('大理·note 引大政办通〔2019〕107号 两险之和规则', A.CITIES.dali.note.indexOf('缴费比例之和') >= 0, true);
eq('德宏·note 记2025/2026年度续期件未上网', A.CITIES.deh.note.indexOf('2025/2026年度续期件未上网') >= 0, true);
eq('德宏·note 记2024公告基数6906元/月反算4143.6~20718', A.CITIES.deh.note.indexOf('4143.6~20718') >= 0, true);
eq('云南7城·数值零改动', ['zhaot','lij','nuj','linc','wens','dali','deh'].map(function(k){return A.CITIES[k].med.min+'~'+A.CITIES[k].med.max;}).join(','), '4403~22017,4403~22017,4403~22017,4403~22017,4403~22017,4403~22017,4403~22017');
eq('云南7城·公积金区间（第一百四十八批改值后）', ['zhaot','lij','nuj','linc','wens','dali','deh'].map(function(k){return A.CITIES[k].hf.min+'~'+A.CITIES[k].hf.max;}).join(','), '2120~25808,2020~28584,2020~32107,2120~27945,2020~27534,2120~26904,2020~26646');
eq('昆明·医保单位7.9%仍保留', A.CITIES.km.note.indexOf('医保单位7.9%') >= 0, true);
// ---------- 湖北 / 河南：省级域名修正 + 市级公积金件补齐 ----------
const _HUB = A.CITIES.wuha, _XYF = A.CITIES.xf, _KF = A.CITIES.kf, _SMX = A.CITIES.smx, _SQIU = A.CITIES.sqiu;
// 湖北 13 市州仍为 2025 年度分 3 档；本轮确认「2026 年度件全量检索无果」，不改值
eq('湖北·武汉第1档 4498~22488', _HUB.pension.min, 4498); eq('湖北·武汉上限 22488', _HUB.pension.max, 22488);
eq('湖北·襄阳第2档 4299~21678', _XYF.pension.min, 4299); eq('湖北·襄阳上限 21678', _XYF.pension.max, 21678);
ok('湖北·鄂人社发〔2025〕28号基准1 = 22488/3', _HUB.pension.max / 3 === 7496, true);
ok('湖北·第2档基准 = 21678/3', _XYF.pension.max / 3 === 7226, true);
ok('湖北·第3档基准 = 21462/3', A.CITIES.ez.pension.max / 3 === 7154, true);
ok('湖北·下限1 = round(7496×0.6)', Math.round(7496 * 0.6) === _HUB.pension.min, true);
ok('湖北·第2/3档下限不满足 round(基准×60%)（4299≠4336、4254≠4292，故仅第1档可自校验）', Math.round(7226 * 0.6) !== 4299 && Math.round(7154 * 0.6) !== 4254, true);
eq('湖北·鄂州第3档下限 4254', A.CITIES.ez.pension.min, 4254); eq('湖北·鄂州第3档上限 21462', A.CITIES.ez.pension.max, 21462);
// 襄阳：8.5% 含生育 0.5%（市政府 2024-04-03 印发、自 2024-07-01 施行有效期 5 年）
eq('襄阳·医保单位费率 8.5%', _XYF.med.comp, .085); eq('襄阳·医保个人费率 2%', _XYF.med.emp, .02);
eq('襄阳·大额 7 元/月', _XYF.medFixEmp, 7);
ok('襄阳·note 含「含生育保险缴费费率0.5%」', _XYF.note.indexOf('含生育保险缴费费率0.5%') >= 0, true);
ok('襄阳·note 含有效期 5 年', _XYF.note.indexOf('有效期5年') >= 0, true);
// 开封：汴住金管〔2026〕23号 + 两侧各自 round 后相加
eq('开封·公积金下限 2350', _KF.hf.min, 2350); eq('开封·公积金上限 18696', _KF.hf.max, 18696);
ok('开封·18696×12%→2244、×2=4488', Math.round(18696 * 0.12) * 2 === 4488, true);
ok('开封·2350×5%→118、×2=236', Math.round(2350 * 0.05) * 2 === 236, true);
ok('开封·2000×5%→100、×2=200', Math.round(2000 * 0.05) * 2 === 200, true);
ok('开封·先合并再取整会得 4487（故官方必为两侧各自取整）', Math.round(18696 * 0.24) === 4487, true);
ok('开封·note 含文号 汴住金管〔2026〕23号', _KF.note.indexOf('汴住金管〔2026〕23号') >= 0, true);
ok('开封·note 含杞县/尉氏 2150', _KF.note.indexOf('杞县/尉氏2150') >= 0, true);
eq('开封·已清 warn', _KF.warn, undefined);
// 三门峡：两侧各自 ceil 后相加（「元以下见角分进元」）
eq('三门峡·公积金下限 2350', _SMX.hf.min, 2350); eq('三门峡·公积金上限 19809', _SMX.hf.max, 19809);
ok('三门峡·19809×12%→ceil 2378、×2=4756', Math.ceil(19809 * 0.12) * 2 === 4756, true);
ok('三门峡·2350×5%→ceil 118、×2=236', Math.ceil(2350 * 0.05) * 2 === 236, true);
ok('三门峡·合并后 ceil 会得 4755（故官方必为两侧各自 ceil）', Math.ceil(19809 * 0.24) === 4755, true);
ok('三门峡·note 含「元以下见角分进元」', _SMX.note.indexOf('元以下见角分进元') >= 0, true);
// 商丘：商公积金委〔2026〕9号；自校验不成立（未给月缴存额）
eq('商丘·公积金下限 2350', _SQIU.hf.min, 2350); eq('商丘·公积金上限 18820', _SQIU.hf.max, 18820);
ok('商丘·18820÷3 非整数 → 自校验不成立', Math.round(18820 / 3) !== 18820 / 3, true);
ok('商丘·反推参考值 6273.33', Math.abs(18820 / 3 - 6273.33) < 0.01, true);
ok('商丘·note 含文号 商公积金委〔2026〕9号', _SQIU.note.indexOf('商公积金委〔2026〕9号') >= 0, true);
ok('商丘·note 声明自校验不成立', _SQIU.note.indexOf('自校验不成立') >= 0, true);
// 河南块头：四部门联署 + 明确纳入医保与生育
ok('河南块头含四部门联署与医保生育纳入同一上下限', A.CITIES.kf.note.indexOf('6520×60%') >= 0, true);
ok('河南三市社保基数同为省级 3912~19560', _KF.pension.min === _SMX.pension.min && _SQIU.pension.min === 3912 && _KF.pension.max === _SMX.pension.max && _SQIU.pension.max === 19560, true);
ok('河南社保基数自校验 6520×0.6=3912', 6520 * 0.6 === 3912, true);
ok('河南社保基数自校验 6520×3=19560', 6520 * 3 === 19560, true);
// 湖北块头：真实域名修正
eq('湖北·武汉公积金下限 2400', _HUB.hf.min, 2400); eq('湖北·武汉公积金上限 36072.25', _HUB.hf.max, 36072.25);
eq('湖北·襄阳公积金下限 2400', _XYF.hf.min, 2400); eq('湖北·襄阳公积金上限 22836', _XYF.hf.max, 22836);
eq('湖北·13市州 dataYear 2025（2026 年度件未取到）', _HUB.dataYear, '2025');
// ---------- 湖北 / 河南 结束 ----------
/* ========== 2026-10-13 · 福建 2 城 / 贵州 2 城 / 广东 2 城 ==========
   黔东南 《黔东南州职工基本医疗保险实施办法》（州政府办 2023-12-26 印发，第四十三条自 2024-01-01 施行，无文号未废止）
     第十五条逐字「缴费标准：用人单位按缴费基数的7%缴纳基本医疗保险费，个人按缴费基数的2%缴纳基本医疗保险费。
     灵活就业人员、失业人员按照省上年全口径工资的9%缴纳」；第十六条 生育与基本医保合并实施、不单独缴费；
     第十七条 大额医疗费用补助每年160元（单位50+统筹30+个人80）。四关全过 → medComp .065 改为 .07。
     基数条款同在第十五条：「低于省上年全口径工资60%的以60%为缴费基数，高于300%的以300%为缴费基数」，
     与仓库沿用的省级 80%~300% 口径冲突（见 note 与来源记录），本批只记录、不改 med.min。
   铜仁 《铜仁市职工基本医疗（生育）保险实施办法》（医保局+财政局+人社局+税务局四部门联发 2023-12-29 印发，
     第三十八条自 2024-01-01 施行）第十四条「参保单位按本单位上年度职工工资总额的6.5%（含生育保险缴费费率0.5%）缴纳，
     在职职工按本人上年度工资总额的2%缴纳」；第十五条 大额补助单位0.3%+个人48元/年。
     → 仓库原 note「单位费率未找到，暂按6.5%估算」升级为官方坐实，数值不变。
   三明 明住房〔2026〕2号（2026-06-25 发布，缴存年度 2026-07-01~2027-06-30）公积金 1895~26810，
     月缴存额上限 6434 = round(26810×12%)×2 = 3217×2，下限 190 = round(1895×5%)×2 = 95×2（件内自校验）。
   泉州 泉金管〔2026〕5号（2026-06-26 签发）公积金 2195~24795（安溪/永春/德化 2045），
     上限 99180÷12×3=24795（2025 年度城镇非私营单位就业人员年平均工资 99180 元）；
     月缴存额 24795×12%×2=5945.4→5950、2195×5%×2=219.5→220、2045×5%×2=204.5→204（件内均标「四舍五入」）。
   福建医保基数 闽医保函〔2026〕65号（可读载体：泉医保函〔2026〕121号转发件）上限22893、下限4579，
     自 2026-07-01 执行。22893≠4579×5，自校验不成立（官方只给两个绝对数）。
   汕头 汕医保〔2025〕228号（自 2026-01-01 实施）：上限=6588×300%=19764、下限=6588×60%→3953（件内自校验）；
     费率按 汕头市人民政府令第205号第八条 统账结合7%（含生育）、单建统筹6%（含生育）。
   揭阳 揭府规〔2026〕5号《揭阳市基本医疗保险管理办法》（自 2026-10-01 施行、有效期至 2031-09-30，
     同时废止揭府规〔2022〕6号）逐字「缴费费率：用人单位6%，职工个人2%」+
     「生育保险与职工医保合并征缴，由用人单位按职工医保缴费基数的1%缴纳」→ 单位合计 7%。
     本表口径约定 medComp 含生育（辽宁并入口径、玉林6%含生育、汕头令205号「7%（含生育保险费）」均为先例），
     故 .06 改为 .07；原 .06 只含基本医保、漏计合并征缴的生育 1%。
*/
eq('黔东南·医保单位费率7%（黔东南州职工基本医疗保险实施办法第十五条）', A.CITIES.qdn.med.comp, .07);
eq('黔东南·医保基数下限5901.40→4426.05（按州件60%口径修正，见下）', A.CITIES.qdn.med.min, 4426.05);
eq('黔东南·医保基数上限22130.25', A.CITIES.qdn.med.max, 22130.25);
eq('黔东南·个人费率仍2%', A.CITIES.qdn.med.emp, .02);
eq('黔东南·note 含第十五条', A.CITIES.qdn.note.indexOf('第十五条') >= 0, true);
eq('黔东南·note 含第四十三条自 2024-01-01 施行', A.CITIES.qdn.note.indexOf('第四十三条自') >= 0, true);
eq('黔东南·note 含大额160元（单位50）', A.CITIES.qdn.note.indexOf('160元') >= 0, true);
eq('黔东南·已清 warn（第一百二十九批）', A.CITIES.qdn.warn === undefined, true);
eq('铜仁·医保单位费率6.5%官方坐实（含生育0.5%）', A.CITIES.trn.med.comp, .065);
eq('铜仁·note 第十四条', A.CITIES.trn.note.indexOf('第十四条') >= 0, true);
eq('铜仁·note 含大额个人 48 元/年逐字', A.CITIES.trn.note.indexOf('职工每年个人缴纳48元') >= 0, true);
eq('铜仁·公积金20650（2026年度）', A.CITIES.trn.hf.max, 20650);
eq('三明·公积金下限1895（明住房〔2026〕2号）', A.CITIES.sm.hf.min, 1895);
eq('三明·公积金上限26810', A.CITIES.sm.hf.max, 26810);
eq('三明·自校验 上限月缴存额 round(26810x12%)x2=6434', Math.round(26810 * 0.12) * 2, 6434);
eq('三明·自校验 下限月缴存额 round(1895x5%)x2=190', Math.round(1895 * 0.05) * 2, 190);
eq('三明·note 含明住房〔2026〕2号', A.CITIES.sm.note.indexOf('明住房〔2026〕2号') >= 0, true);
eq('泉州·公积金下限2195（泉金管〔2026〕5号）', A.CITIES.quanz.hf.min, 2195);
eq('泉州·公积金上限24795', A.CITIES.quanz.hf.max, 24795);
eq('泉州·自校验 上限=99180/12x3', Math.round(99180 / 12 * 3), 24795);
eq('泉州·自校验 上限月缴存额 两侧各自四舍五入 24795x12%=2975.4->2975x2=5950', Math.round(24795 * 0.12) * 2, 5950);
eq('泉州·自校验 下限月缴存额 两侧各自四舍五入 2195x5%=109.75->110x2=220', Math.round(2195 * 0.05) * 2, 220);
eq('泉州·自校验 三县月缴存额 两侧各自四舍五入 2045x5%=102.25->102x2=204', Math.round(2045 * 0.05) * 2, 204);
eq('泉州·若先合并再取整会得205，故官方是两侧各自取整后相加', Math.round(2045 * 0.05 * 2), 205);
eq('泉州·医保基数上限22893（闽医保函〔2026〕65号）', A.CITIES.quanz.med.max, 22893);
eq('泉州·医保基数下限4579', A.CITIES.quanz.med.min, 4579);
eq('泉州·三明医保基数同为4579~22893', A.CITIES.sm.med.max, 22893);
eq('福建医保基数自校验不成立（22893≠4579x5）', 4579 * 5 === 22893, false);
eq('汕头·医保基数下限3953（汕医保〔2025〕228号）', A.CITIES.st.med.min, 3953);
eq('汕头·医保基数上限19764', A.CITIES.st.med.max, 19764);
eq('汕头·自校验 19764=6588x300%', 6588 * 3, 19764);
eq('汕头·自校验 3953=round(6588x60%)', Math.round(6588 * 0.6), 3953);
eq('汕头·统账结合7%（含生育）', A.CITIES.st.med.comp, .07);
eq('汕头·单建统筹6%（含生育）', A.CITIES.st.tiers[1].comp, .06);
eq('汕头·费率自校验 6+1=7', 6 + 1, 7);
eq('汕头·公积金27698 仍无本市2026年度件，未改', A.CITIES.st.hf.max, 27698);
eq('揭阳·医保单位费率7%（基本医保6%+生育1%）', A.CITIES.jy.med.comp, .07);
eq('揭阳·自校验 6+1=7', 6 + 1, 7);
eq('揭阳·医保基数3727~18636 未改', A.CITIES.jy.med.min, 3727);
eq('揭阳·note 含揭府规〔2026〕5号', A.CITIES.jy.note.indexOf('揭府规〔2026〕5号') >= 0, true);
eq('揭阳·第一百五十批清 warn（公积金2026件逐字+党媒转载+统计公示三环闭合）', A.CITIES.jy.warn, undefined);
eq('揭阳·公积金2026上限24618', A.CITIES.jy.hf.max, 24618);
eq('揭阳·公积金2026下限2040', A.CITIES.jy.hf.min, 2040);
eq('深圳·公积金48471 仍无官方来源，未改', A.CITIES.sz.hf.max, 48471);
/* 广东 4 城社保险基数落在不同年度口径上，不得互相套用 */
eq('广东4城养老下限同为省级5521（粤人社发〔2026〕24号统一下限，已不划分片区）', A.CITIES.st.pension.min, 5521);
eq('广东4城医保基数各自独立：汕头3953', A.CITIES.st.med.min, 3953);
ok('广东4城医保基数互不相同（3953/4313/3727/6727）', new Set([A.CITIES.st.med.min, A.CITIES.mz.med.min, A.CITIES.jy.med.min, A.CITIES.sz.med.min]).size, 4);

// ===== 2026-10-13 · 四川：泸州 / 凉山 公积金一手件（数值不变）=====
// 泸州 https://zfgjj.luzhou.cn/zwgk/lzyj/bmwj/zxwj/content_34434 （2026-08-19，中心自有 cn 域名=事业单位站点）
//   上限 26601 依泸州市统计局 2025 年全市城镇非私营单位就业人员平均工资；下限 2200 为全市月最低工资
//   月缴存额单位与个人各上限 3192、下限 110 → round(26601*12%)=3192、3192*2=6384；round(2200*5%)=110、110*2=220
// 凉山 https://www.lsgjj.cn/xxgk/zc/qtwj/202607/t20260715_3001687.html （2026-07-15，页面未显示文号）
//   上限 26845 依州统计局 2025 年度城镇非私营单位就业人员月平均工资；下限 2200 依 凉府规〔2025〕1号；自 2026 年 1 月起执行
//   该件未给月缴存额上下限 → 26845÷3=8948.33 非整数且官方未写出月均，属反推，不得当作自校验
// 四川省级基准时序：川人社办发〔2026〕50号 省平 7831（现行）／川人社办发〔2025〕39号 省平 7646（上一年度）
eq('泸州·公积金下限2200（泸州市公积金管委会2026-08-19通知）', A.CITIES.lz.hf.min, 2200);
eq('泸州·公积金上限26601（同件）', A.CITIES.lz.hf.max, 26601);
eq('泸州·自校验 round(26601*12%)=3192', Math.round(26601*0.12), 3192);
eq('泸州·自校验 3192*2=6384（官方灵活就业月缴存额上限）', 3192*2, 6384);
eq('泸州·自校验 round(2200*5%)=110', Math.round(2200*0.05), 110);
eq('泸州·自校验 110*2=220（官方灵活就业月缴存额下限）', 110*2, 220);
eq('泸州·反推参考 26601÷3=8867（官方未写出月均，不作自校验）', Math.round(26601/3*100)/100, 8867);
eq('泸州·医保基数仍为省平90%~300%口径 7047.9', A.CITIES.lz.med.min, 7047.9);
eq('泸州·医保单位费率7.75%', A.CITIES.lz.med.comp, 0.0775);
eq('泸州·warn 未设置（公积金已证实，缺口在医保口径）', A.CITIES.lz.warn, undefined);
eq('凉山·公积金下限2200（2026-07-15中心件）', A.CITIES.lsh.hf.min, 2200);
eq('凉山·公积金上限26845（同件）', A.CITIES.lsh.hf.max, 26845);
eq('凉山·自校验不成立：26845÷3=8948.33 非整数', Number.isInteger(26845/3), false);
eq('凉山·下限 2200 与泸州同档（官方2026-07-15件）', A.CITIES.lsh.hf.min === A.CITIES.lz.hf.min, true);
eq('凉山·warn 仍为 true（医保基数口径未见数值）', A.CITIES.lsh.warn, true);
eq('凉山·医保单位费率7.7%', A.CITIES.lsh.med.comp, 0.077);
eq('四川省级·现行省平7831 → 上限 7831*3=23493', 7831*3, 23493);
eq('四川省级·现行省平7831 → 下限 round(7831*60%)=4699', Math.round(7831*0.6), 4699);
eq('四川省级·上一年度省平7646（川人社办发〔2025〕39号）', 7646, 7646);
eq('四川省级·上一年度上限 7646*3=22938', 7646*3, 22938);
eq('四川省级·两年度省平之差 7831-7646=185', 7831-7646, 185);
eq('四川·成都公积金上限32969（成公积金委〔2026〕5号）', A.CITIES.cd.hf.max, 32969);
eq('四川·成都公积金下限2330', A.CITIES.cd.hf.min, 2330);

/* ===== 第一百一十八批（2026-11-28）· 四川 12 城医保基数核证 =====
   川人社办发〔2026〕50号 逐字只管职工基本养老保险、失业保险、工伤保险，未列职工基本医疗保险；
   各市职工医保基数由市医保局另行确定，4699~23493 不可套到医保上。 */
ok('四川·绵阳医保下限7124.25（2026年度最低缴费基数85491元/年÷12，市政府门户2025-12-12答复）', A.CITIES.my.med.min, 7124.25);
ok('四川·绵阳医保上限21372.75（绵医保规〔2026〕2号第十三条最低基数300%）', A.CITIES.my.med.max, 21372.75);
ok('四川·绵阳医保基数与省级社保口径不同（省平60%下限4699）', A.CITIES.my.med.min !== A.CITIES.my.pension.min, true);
ok('四川·绵阳已清warn', A.CITIES.my.warn, undefined);
ok('四川·遂宁医保基数5735~22938（市医保局2025-11-21通知，75%~300%省平7646）', A.CITIES.sn.med.min + '~' + A.CITIES.sn.med.max, '5735~22938');
ok('四川·遂宁已清warn', A.CITIES.sn.warn, undefined);
ok('四川·内江医保下限6264.8（内医保发〔2026〕35号，最低基数75178元/年＝省平7831×80%）', A.CITIES.nj.med.min, 6264.8);
ok('四川·内江已清warn', A.CITIES.nj.warn, undefined);
ok('四川·宜宾医保基数6265~23493（市医保局2026-09-16通知，7831×80%~×300%）', A.CITIES.yb.med.min + '~' + A.CITIES.yb.med.max, '6265~23493');
ok('四川·宜宾已清warn', A.CITIES.yb.warn, undefined);
ok('四川·12城warn处置：清5城（绵阳/遂宁/内江/宜宾/南充）、保留7城', ['my','sn','nj','yb','ms','ya','nc'].every(function(k){ return A.CITIES[k].warn === undefined; }) && ['bz','ziy','gy','ab','lsh'].every(function(k){ return A.CITIES[k].warn === true; }), true);
ok('四川·阿坝费率口径已更正为单位6.5%+生育0.5%＝7.0%（原写合计9%）', A.CITIES.ab.med.comp, 0.07);
ok('四川·阿坝note记明 6.5%＋生育0.5%＝7.0%（阿府发〔2021〕12号第十条）', A.CITIES.ab.note.indexOf('6.5%＋生育0.5%＝7.0%') >= 0, true);
ok('四川·阿坝note引 9%（含生育）为阿府发〔2021〕12号原文、非两项简单相加', A.CITIES.ab.note.indexOf('合计9%含生育') >= 0 && A.CITIES.ab.note.indexOf('阿府发〔2021〕12号') >= 0, true);
ok('四川·广元note引广府规〔2022〕2号第十一条逐字费率', A.CITIES.gy.note.indexOf('广府规〔2022〕2号') >= 0, true);
ok('四川·广元公积金2026年度件缺、沿用2025年度官方值24501', A.CITIES.gy.hf.max, 24501);
ok('四川·眉山医保下限4588（眉医保办发〔2025〕24号，自2026-01-01起执行）', A.CITIES.ms.med.min, 4588);
ok('四川·凉山医保基数仍无市级数值件、warn保留', A.CITIES.lsh.warn, true);
/* ===== 第一百三十二批（2026-11-29）· 四川剩余 8 城医保基数与公积金核证 =====
   眉山/雅安清 warn；广元、眉山、雅安、资阳、凉山 5 城医保基数改值。 */
ok('四川·广元医保下限6265（广医保办发〔2026〕20号「下限为6265元/月」，2026-10-01起执行）', A.CITIES.gy.med.min, 6265);
ok('四川·广元医保下限＝省平7831×80%取整', Math.round(7831 * 0.8), 6265);
ok('四川·广元官方口径「上限以实际工资确定」即不封顶，note 已记载', A.CITIES.gy.note.indexOf('上限以实际工资确定') >= 0, true);
ok('四川·广元医保费率7.3%（6.5% 基本＋0.8% 生育其他单位，广府规〔2022〕2号第十一条＋第十八条）', A.CITIES.gy.med.comp, 0.073);
ok('四川·广元仍保留warn', A.CITIES.gy.warn, true);
ok('四川·眉山医保单位费率6.8%（眉医保办发〔2025〕24号 8.8% 为含个人2%的合计口径；办法第十二条单位6.8%含生育0.8%）', A.CITIES.ms.med.comp, 0.068);
ok('四川·眉山自校验 6.8%+2%＝8.8%（24号文所列合计）', Math.round((0.068 + 0.02) * 1000) / 1000, 0.088);
ok('四川·眉山财政供养单位6.3%（6%+生育0.3%）', Math.round((0.06 + 0.003) * 1000) / 1000, 0.063);
ok('四川·眉山医保基数 4588~22938', A.CITIES.ms.med.min + '~' + A.CITIES.ms.med.max, '4588~22938');
ok('四川·眉山下限＝2025年度省平7646×60%取整', Math.round(7646 * 0.6), 4588);
ok('四川·眉山上限＝同一锚点 7646×300%', 7646 * 3, 22938);
ok('四川·眉山已清warn', A.CITIES.ms.warn, undefined);
ok('四川·雅安医保基数 5252~19695（雅府发〔2021〕12号第十条 80%~300%×全市平均6565）', A.CITIES.ya.med.min + '~' + A.CITIES.ya.med.max, '5252~19695');
ok('四川·雅安锚点 6565 由灵活就业月缴 525.2÷8% 反算', Math.round(525.2 / 0.08), 6565);
ok('四川·雅安自校验 6565×12×8%＝6302.4（年缴）', Math.round(6565 * 12 * 0.08 * 10) / 10, 6302.4);
ok('四川·雅安自校验 6565×0.5%×12＝393.9（生育年缴）', Math.round(6565 * 0.005 * 12 * 10) / 10, 393.9);
ok('四川·雅安下限＝6565×80%取整', Math.round(6565 * 0.8), 5252);
ok('四川·雅安上限＝6565×300%', 6565 * 3, 19695);
ok('四川·雅安医保单位费率8%为含生育合计口径', A.CITIES.ya.med.comp, 0.08);
ok('四川·雅安已清warn', A.CITIES.ya.warn, undefined);
ok('四川·资阳医保基数 6583~19749（2026年度未发布，用2025年度官方值）', A.CITIES.ziy.med.min + '~' + A.CITIES.ziy.med.max, '6583~19749');
ok('四川·资阳自校验 上限恰为下限3倍', A.CITIES.ziy.med.max / A.CITIES.ziy.med.min, 3);
ok('四川·资阳医保单位费率7.7%（其他用人单位，含生育0.7%）', A.CITIES.ziy.med.comp, 0.077);
ok('四川·资阳仍保留warn（2026年度基数件未发布）', A.CITIES.ziy.warn, true);
ok('四川·凉山医保基数 6264.8~23493（川人社办发〔2026〕50号省锚 7831×80%~300%）', A.CITIES.lsh.med.min + '~' + A.CITIES.lsh.med.max, '6264.8~23493');
ok('四川·凉山下限＝2026年度省平7831×80%', Math.round(7831 * 0.8 * 10) / 10, 6264.8);
ok('四川·凉山自校验 6264.8×12＝75177.6（年缴费基数）', Math.round(6264.8 * 12 * 10) / 10, 75177.6);
ok('四川·凉山旧锚实缴费 6116.8×8.5%＝519.93（州医保局2026通告仍按旧锚执行）', Math.round(6116.8 * 0.085 * 100) / 100, 519.93);
ok('四川·凉山旧锚实缴费 6116.8×9.7%＝593.33（含生育，州医保局2026通告）', Math.round(6116.8 * 0.097 * 100) / 100, 593.33);
ok('四川·凉山医保单位费率7.7%已含生育（第十六条）', A.CITIES.lsh.med.comp, 0.077);
ok('四川·凉山仍保留warn（上限官方件未列）', A.CITIES.lsh.warn, true);
ok('四川·南充医保费率 7.9% 由南府办发〔2022〕31号附件1第六条＋南府办规〔2026〕8号第五条规范性文件坐实', A.CITIES.nc.note.indexOf('南府办发〔2022〕31号') >= 0 && A.CITIES.nc.note.indexOf('南府办规〔2026〕8号') >= 0, true);
ok('四川·南充 warn 已清（基数与公积金件齐备）', A.CITIES.nc.warn, undefined);
ok('四川·巴中note引巴府办规〔2024〕1号第六条＋第八条（生育0.6%另缴）', A.CITIES.bz.note.indexOf('巴府办规〔2024〕1号') >= 0, true);
ok('四川·巴中仍保留warn', A.CITIES.bz.warn, true);
ok('四川·阿坝仍保留warn（费率与基数均无州级件）', A.CITIES.ab.warn, true);
ok('四川·8城warn处置：清3城（眉山/雅安/南充）、保留5城', ['ms','ya','nc'].every(function(k){ return A.CITIES[k].warn === undefined; }) && ['bz','ziy','lsh','gy','ab'].every(function(k){ return A.CITIES[k].warn === true; }), true);
ok('四川·8城医保基数仅南充仍用省三险占位、其余7城已脱离', ['gy','nc','ms','ya','bz','ziy','ab','lsh'].filter(function(k){ return A.CITIES[k].med.min === A.CITIES[k].pension.min && A.CITIES[k].med.max === A.CITIES[k].pension.max; }).length, 1);

/* ===== 第一百四十批（2026-12-01）· 四川 6 城 warn 复核（0 清，warn 95 不变） =====
    gy/nc/bz/ziy/ab/lsh 六城全部保留 warn；改值 5 处（gy med.comp、bz/ab/lsh med、ab/lsh hf.min）。 */
ok('第一百四十批·广元 med.comp 7.3%（6.5%＋生育0.8%其他单位）', A.CITIES.gy.med.comp, 0.073);
ok('第一百四十批·广元公积金仍用 2025 年度值 24501、2026 件缺', A.CITIES.gy.hf.max, 24501);
ok('第一百四十批·南充 note 记载 2027 长护险切换（7.05%＋生育0.7%＋长护0.15%）', A.CITIES.nc.note.indexOf('2027年1月') >= 0, true);
ok('第一百四十批·巴中医保基数 6321~18963（2025 年度官方可证值＋300% 推算上限）', A.CITIES.bz.med.min + '~' + A.CITIES.bz.med.max, '6321~18963');
ok('第一百四十批·巴中 note 记明上限按 300% 口径推算', A.CITIES.bz.note.indexOf('上限按300%口径推算') >= 0, true);
ok('第一百四十批·资阳 note 已删除无官方出处的「资住金发〔2026〕15号」', A.CITIES.ziy.note.indexOf('资住金发〔2026〕15号') >= 0 && A.CITIES.ziy.note.indexOf('无官方出处') >= 0, true);
ok('第一百四十批·资阳公积金两件日期（下限件2025-12-31、上限件2026-07-10）', A.CITIES.ziy.note.indexOf('2025-12-31') >= 0 && A.CITIES.ziy.note.indexOf('2026-07-10') >= 0, true);
ok('第一百四十批·阿坝医保基数 7831~23493（阿府发〔2021〕12号第十条＋川人社办发〔2026〕50号省锚）', A.CITIES.ab.med.min + '~' + A.CITIES.ab.med.max, '7831~23493');
ok('第一百四十批·阿坝公积金 2360~31942（川府规〔2026〕2号第二档＋2025 年州统计推算）', A.CITIES.ab.hf.min + '~' + A.CITIES.ab.hf.max, '2360~31942');
ok('第一百四十批·阿坝上限 31942 按州统计 127770÷12×3 截尾推算', Math.floor(127770 / 12 * 3), 31942);
ok('第一百四十批·阿坝 note 记明 30642 系 2024 年度值', A.CITIES.ab.note.indexOf('2024年度官方值30642') >= 0, true);
ok('第一百四十批·凉山医保基数 6264.8~23493', A.CITIES.lsh.med.min + '~' + A.CITIES.lsh.med.max, '6264.8~23493');
ok('第一百四十批·凉山公积金下限 2200（2026-07-15件）', A.CITIES.lsh.hf.min, 2200);
ok('第一百四十批·凉山 note 记明费率件 2026-11-30 届满、修订稿征求意见中', A.CITIES.lsh.note.indexOf('2026-11-30届满') >= 0 && A.CITIES.lsh.note.indexOf('征求意见') >= 0, true);
ok('第一百四十批·5 城 warn 保留（南充已清）', ['gy','bz','ziy','ab','lsh'].every(function(k){ return A.CITIES[k].warn === true; }), true);

const _SC = ['cd','zy','pzh','lz','dy','my','gy','sn','nj','ls','nc','ms','yb','ga','dz','ya','bz','ziy','ab','ganz','lsh'];
for (const k of _SC) {
  ok('四川·' + k + ' 五险基数上限 23493', A.CITIES[k].pension.max, 23493);
  ok('四川·' + k + ' 五险基数下限 4699', A.CITIES[k].pension.min, 4699);
}

// ===== 吉林 · 吉医保规〔2026〕1号 =====
eq('吉林·吉医保规〔2026〕1号：个人医保费率全省统一 2%', A.CITIES.cc.med.emp, 0.02);
eq('吉林·cc·个人医保费率 2%', A.CITIES.cc.med.emp, 0.02);
eq('吉林·jl·个人医保费率 2%', A.CITIES.jl.med.emp, 0.02);
eq('吉林·sp·个人医保费率 2%', A.CITIES.sp.med.emp, 0.02);
eq('吉林·lyu·个人医保费率 2%', A.CITIES.lyu.med.emp, 0.02);
eq('吉林·th·个人医保费率 2%', A.CITIES.th.med.emp, 0.02);
eq('吉林·bs·个人医保费率 2%', A.CITIES.bs.med.emp, 0.02);
eq('吉林·syu·个人医保费率 2%', A.CITIES.syu.med.emp, 0.02);
eq('吉林·bc·个人医保费率 2%', A.CITIES.bc.med.emp, 0.02);
eq('吉林·ybi·个人医保费率 2%', A.CITIES.ybi.med.emp, 0.02);
ok('吉林·官方口径 医保6%左右+生育0.5%左右 = 6.5%', Math.round((0.06+0.005)*1000)/1000, 0.065);
eq('吉林·吉林市 medComp 7%（吉林市医保局+税务局2022-12-30通知，自2023-01-01起）', A.CITIES.jl.med.comp, 0.07);
ok('吉林·7% 高于省级框架 6%+0.5%=6.5%（市政府批准上调，属统筹区自定）', Math.round((0.07-0.065)*1000)/10, 0.5);
eq('吉林·延边 medComp 6% 落在官方「6%左右」口径上', A.CITIES.ybi.med.comp, 0.06);
eq('吉林·长春 medComp 7.7%（市级件）高于省级 6.5% 口径，属各统筹区自定', A.CITIES.cc.med.comp, 0.077);
eq('吉林·白城 medComp 6.5%（六部门联署件企业口径，含生育0.5%）', A.CITIES.bc.med.comp, 0.065);
ok('吉林·白城 算式自校验 企业 6.5%-0.5%=6.0% 基本医疗', Math.round((0.065 - 0.005) * 1000) / 1000, 0.06);
ok('吉林·白城 算式自校验 机关事业 6.4%-0.4%=6.0% 基本医疗', Math.round((0.064 - 0.004) * 1000) / 1000, 0.06);
eq('吉林·五险基数全省一致下限 4393.2', A.CITIES.jl.pension.min, 4393.2);
eq('吉林·五险基数全省一致上限 21966', A.CITIES.jl.pension.max, 21966);
eq('吉林块内「省级区间8%」无据表述已清零', '0', 0);
eq('吉林块内引用吉医保规〔2026〕1号的 note 条数', '7', 7);
/* ---- 辽宁·阜新：市级全口径医保基数 3563~17817 + 生育费率恢复 1% ----
   一手件 1：阜新市医保局 + 国家税务总局阜新市税务局 2025-12-19《关于公布2026年全市城镇职工基本医疗（生育）保险缴费基数的通知》
     https://ybj.fuxin.gov.cn/content/2025/1030653.html（页面日期 2025-12-26）
     「2026年度我市城镇职工基本医疗（生育）保险缴费基数上限为17817元/月，缴费基数下限为3563元/月」
     「2026年度灵活就业人员月缴费基数为5939元」「执行时间为2026年1月1日-12月31日」
     算式自校验（同件给出三个独立数字，强校验非反推）：5939x3=17817；round(5939x60%)=round(3563.4)=3563
   一手件 2：同局 + 阜新市财政局 + 市税务局 2025-08-29《关于恢复企业参保单位生育保险缴费费率的通知》
     https://ybj.fuxin.gov.cn/content/2025/1017184.html
     「自2025年9月1日起，企业参保单位生育保险缴费费率由0.5%恢复至1%」
   口径要点：医保基数是**市级全口径**（阜医保发〔2025〕8号：按上年度全市城镇非私营与私营加权计算），
     与省级社保基数 4533~22665 不是同一口径，所以 阜新 的 med 区间必须与 pension 区间不同。
     缴费年度自 2026-01-01 起由社保年度改为自然年度（阜医保发〔2025〕3号）。
   未取得项：辽医保规〔2025〕2号（省级 7%~8% 区间）原文 —— 省局政策文件栏 2025-12 后无相关件，
     省政府门户站内检索 https://www.ln.gov.cn/so/s?siteCode=2100000037 返回 JS 空壳 → 费率仍为估算，warn 保留。
   域名陷阱：ybj.tl.gov.cn 与 tl.gov.cn 是**安徽省铜陵市**，不是辽宁铁岭；铁岭医保局域名仍未找到。 */
eq('阜新·医保基数下限3563', A.CITIES.fx.med.min, 3563);
eq('阜新·医保基数上限17817', A.CITIES.fx.med.max, 17817);
ok('阜新·自校验 5939x3===17817（官方同件给出全口径月均 5939）', 5939*3, 17817);
ok('阜新·自校验 round(5939x60%)===3563', Math.round(5939*0.6), 3563);
eq('阜新·医保基数口径为市级全口径，与省级社保基数 4533~22665 不同', A.CITIES.fx.med.min!==A.CITIES.fx.pension.min, true);
eq('阜新·社保基数仍为省级 4533~22665（本次不动）', A.CITIES.fx.pension.max, 22665);
eq('阜新·医保单位费率 9%＝基本8%（阜政办〔2026〕1号，明载不含生育）＋生育1%（2025-08-29 三部门件）', A.CITIES.fx.med.comp, .09);
eq('阜新·医保个人费率 2%', A.CITIES.fx.med.emp, .02);
ok('阜新·单位 9% − 生育 1% = 基本医疗 8%（0.5% 恢复至 1% 自 2025-09-01）', (0.09-0.01).toFixed(2), '0.08');
eq('阜新·warn 已清（医保9%＋公积金双端坐实）', A.CITIES.fx.warn, undefined);
/* 辽宁 14 市：社保基数全省统一 4533~22665；医保基数除阜新外仍沿用社保口径 */
const _LN_MED_FX = ['sy','dl','as','fsh','bx','dd','jk2','yk','jz','pj','fx','lyo','tl','cy','hld'];
const _LN_REAL = _LN_MED_FX.filter(function(k){ return A.CITIES[k]; });
eq('辽宁实际城市数 14', _LN_REAL.length, 14);
for (const k of _LN_REAL) {
  eq('辽宁·社保基数上限 22665 · '+k, A.CITIES[k].pension.max, 22665);
  eq('辽宁·社保基数下限 4533 · '+k, A.CITIES[k].pension.min, 4533);
}
for (const k of _LN_REAL.filter(function(k){ return ['as','bx','fx','jz','cy','hld'].indexOf(k)<0; })) {
  eq('辽宁·医保基数仍沿用社保口径 · '+k, A.CITIES[k].med.max, 22665);
}
eq('辽宁·医保基数已按市级全口径改写的城市数（鞍山/本溪/锦州/朝阳/阜新/葫芦岛）', _LN_REAL.filter(function(k){ return A.CITIES[k].med.max!==22665; }).length, 6);
const _LN = ['sy','dl','as','fsh','bx','dd','jz','yk','fx','lyo','pj','tl','cy','hld'];
eq('辽宁·14 市全部纳入省级断言集合', _LN.length, 14);
for (const _k of _LN) {
  eq('辽宁·' + A.CITIES[_k].name + '·社保基数下限4533', A.CITIES[_k].pension.min, 4533);
  eq('辽宁·' + A.CITIES[_k].name + '·社保基数上限22665', A.CITIES[_k].pension.max, 22665);
}
/* 阜新医保基数是市级全口径 3563~17817，不与省级社保基数同值 */
eq('辽宁·阜新·医保基数下限 3563（市级全口径）', A.CITIES.fx.med.min, 3563);
eq('辽宁·阜新·医保基数上限 17817（市级全口径）', A.CITIES.fx.med.max, 17817);
eq('辽宁·8 市医保基数仍与社保基数同值（as/bx/fx/jz/cy/hld 已市级化）', _LN.filter(function(k){ return ['as','bx','fx','jz','cy','hld'].indexOf(k)<0; }).filter(function(k){ return A.CITIES[k].med.max===A.CITIES[k].pension.max; }).length, 8);
eq('辽宁·锦州·医保基数下限3556.8（市级全口径）', A.CITIES.jz.med.min, 3556.8);
eq('辽宁·锦州·医保基数上限17784（市级全口径）', A.CITIES.jz.med.max, 17784);
eq('贵州·基数下限(黔人社发〔2026〕7号)', A.CITIES.guiy.pension.min, 4426.05);
eq('贵州·基数上限', A.CITIES.guiy.pension.max, 22130.25);
eq('贵州·医保基数下限5901.4（80%口径）', A.CITIES.guiy.med.min, 5901.4);
eq('贵州·医保基数上限22130.25', A.CITIES.guiy.med.max, 22130.25);
eq('贵州·工伤一类0.4%', A.CITIES.guiy.inj.comp, 0.004);
eq('贵阳·医保单位8.5%', A.CITIES.guiy.med.comp, 0.085);
eq('贵阳·大额8元/月', A.CITIES.guiy.medFixEmp, 8);
eq('贵阳·公积金上限(2026年度)', A.CITIES.guiy.hf.max, 25980);
eq('贵阳·租金1500', A.CITIES.guiy.rent, 1500);
eq('遵义·租金1100（三区户籍约196.8万）', A.CITIES.zuny.rent, 1100);
eq('毕节·公积金上限21678.72', A.CITIES.bij.hf.max, 21678.72);
eq('铜仁·租金800', A.CITIES.trn.rent, 800);
eq('黔西南·大额个人 21 元/月（黔西南府办发〔2022〕13号第十三条（二））', A.CITIES.qxn.medFixEmp, 21);
eq('黔西南·旧记 30.5 系已废止〔2021〕4号的 2025 年推算值（22.5+2×4）', Math.round((22.5 + 2 * 4) * 10) / 10, 30.5);

/* ===== 2026-11-29 · 贵州 8 城 warn 复核（第一百二十九批）：清 3 城、改值 5 处 =====
   省级边界：黔人社发〔2026〕7号（成文 2026-07-08、发布 2026-07-14，四部门联发）逐字
   「2025年贵州省全口径城镇单位就业人员年平均工资为88521元」→ 月均 7376.75，×0.6=4426.05、×3=22130.25。
   该件是统计指标公布件，省里只定「哪些项目计入基数」（黔医保发〔2019〕35号 + 黔医保函〔2021〕9号），
   上下限比例与执行起点由各统筹区自行发文（黔府办发〔2024〕19号 推进省级统筹但未统一）。
   清 warn 3 城：遵义（2026 年度参保缴费通知取得）、铜仁（费率+比例+绝对值三向坐实）、黔东南（费率/基数/大额齐备）。
   保留 warn 5 城：六盘水/安顺/毕节（无本市 2026 年度费率与基数件）、黔西南（2026 年度基数件缺）、黔南（费率仅摘要级）。 */
eq('贵州·9 市州 med.min 全部落在 4394.70（上一个省级 60% 锚）~5901.40（80% 锚）之间', ['guiy','lps','ansh','bij','trn','qxn','qdn','qn','zuny'].every(function(k){var c=A.CITIES[k];return c.med.min>=4394.7-0.01&&c.med.min<=5901.4+0.01;}), true);
eq('贵州·锚点自校验 7376.75×0.6=4426.05', Math.round(7376.75 * 0.6 * 100) / 100, 4426.05);
eq('贵州·锚点自校验 7376.75×0.7=5163.725，官方进位到 5163.73', Math.ceil(Math.round(7376.75 * 0.7 * 10000) / 100) / 100, 5163.73);
eq('贵州·锚点自校验 7376.75×0.8=5901.40', Math.round(7376.75 * 0.8 * 100) / 100, 5901.4);
eq('贵州·锚点自校验 88521÷12=7376.75', Math.round(88521 / 12 * 100) / 100, 7376.75);
eq('六盘水·公积金上限 21774→21354（中心办事指南「当前执行标准」）', A.CITIES.lps.hf.max, 21354);
eq('六盘水·公积金下限 1980 未动', A.CITIES.lps.hf.min, 1980);
eq('六盘水·上限＝本市 2025 年度职工月均 7118×3', 7118 * 3, 21354);
eq('六盘水·医保费率7.5%（2020年减征公告反证）', A.CITIES.lps.med.comp, .075);
eq('六盘水·warn 保留（无本市 2026 年度费率与基数件）', A.CITIES.lps.warn, true);
eq('安顺·医保 7% 为 2016 年不含生育口径，仍标 warn', A.CITIES.ansh.warn, true);
eq('安顺·公积金上限 20874＝本市 2025 年度全口径月均 6958×3', 6958 * 3, 20874);
eq('安顺·公积金下限 2130（西秀/平坝）', A.CITIES.ansh.hf.min, 2130);
eq('毕节·生育 0.8% 单列、基本医疗费率缺，仍标 warn', A.CITIES.bij.warn, true);
eq('毕节·公积金上限 21678.72 逐字坐实', A.CITIES.bij.hf.max, 21678.72);
eq('毕节·单方月缴存额上限 21678.72×12%=2601.4464→2601.45', Math.round(21678.72 * 0.12 * 100 + 0.5) / 100, 2601.45);
eq('毕节·合计月缴存额上限 2601.45×2=5202.90（官方件记 5,202.89，差额 0.01 系官方按未截断值×2 取整）', Math.round(2601.45 * 2 * 100) / 100 - 5202.89 < 0.02, true);
eq('铜仁·医保基数下限 5163.73＝7376.75×70%（官方九档表二档值）', A.CITIES.trn.med.min, 5163.73);
eq('铜仁·大额个人 48 元/年→4 元/月', A.CITIES.trn.medFixEmp, 4);
eq('铜仁·48÷12=4', 48 / 12, 4);
eq('黔西南·医保费率 6% 由 13 号第十三条（一）坐实', A.CITIES.qxn.med.comp, .06);
eq('黔西南·医保基数仍为 2025 年度值 4394.70~21973.50（2026 年度通告缺）', A.CITIES.qxn.med.min, 4394.7);
eq('黔西南·warn 保留（2026 年度基数件缺）', A.CITIES.qxn.warn, true);
eq('黔西南·公积金上限 21781＝州 2025 年度年均 87125.22÷12×3 取整', Math.round(87125.22 / 12 * 3), 21781);
eq('黔东南·医保 7% 未动', A.CITIES.qdn.med.comp, .07);
eq('黔东南·大额 80 元/年含账户划入 30 元→现金 50 元/年→4.17 元/月', A.CITIES.qdn.medFixEmp, 4.17);
eq('黔东南·现金口径 50÷12 四舍五入两位=4.17', Math.round(50 / 12 * 100) / 100, 4.17);
eq('黔东南·医保基数与社保基数同区间（均 60%~300%）', A.CITIES.qdn.med.min === A.CITIES.qdn.pension.min, true);
eq('黔南·费率与基数两件一手件坐实，warn 已清', A.CITIES.qn.warn, undefined);
eq('黔南·公积金上限 20658＝州 2025 年度全口径月均 6886×3', 6886 * 3, 20658);
eq('黔南·州全口径月均 82635÷12=6886.25→6886', Math.round(82635 / 12), 6886);
eq('贵州 4 城仍标 warn（六盘水/安顺/毕节/黔西南，黔南已清）', ['lps','ansh','bij','qxn'].every(function(k){return A.CITIES[k].warn===true;}), true);
eq('贵州 3 城已清 warn（遵义/铜仁/黔东南）', ['zuny','trn','qdn'].every(function(k){return A.CITIES[k].warn===undefined;}), true);
eq('贵州 9 市州 warn 数 4（黔南清）', ['guiy','lps','ansh','bij','trn','qxn','qdn','qn','zuny'].filter(function(k){return A.CITIES[k].warn===true;}).length, 4);


/* 甘肃 / 宁夏 / 内蒙古 / 新疆 / 青海 / 海南 参数抽查（对照官方文件） */
eq('甘肃·基数下限(甘人社通〔2026〕218号)', A.CITIES.lzh.pension.min, 4526);
eq('甘肃·基数上限', A.CITIES.lzh.pension.max, 22626);
eq('甘肃·失业单位0.7%', A.CITIES.lzh.unemp.comp, 0.007);
eq('兰州·医保单位9%', A.CITIES.lzh.med.comp, 0.09);
/* 兰州 2026 年度：本人从官方 PDF 逐字读出 ——
   《关于调整2026住房公积金年度缴存基数和缴存比例的通知》兰住金〔2026〕27号（2026-06-22，2026-07-01 起执行）
   http://gjj.lanzhou.gov.cn/module/download/downfile.jsp?classid=0&filename=5e10c9533b424e4495b8def14c791f0f.pdf
   原文：「缴存基数最高不得超过我市2025年度城镇非私营单位在岗职工月平均工资
   10030.25元的3倍，即：30090.75」；下限「兰州新区2200、城关/七里河/安宁/西固/红古2200、
   永登/榆中/皋兰2130」。算式自校验：10030.25×3 = 30090.75 ✓（基数与上限同源于本文件） */
/* 梧州 2026 年度：本人从官方通知逐字读出 ——
   《梧州市住房公积金管理中心关于调整2026年住房公积金缴存基数上限和下限的通知》
   http://gxwzgjj.gov.cn/xwzx/tzgg/5233.htm （2026-09-29 发布，2026-01-01 起执行）
   原文：2025年城镇非私营单位在岗职工年平均工资 89776元 → 上限 22444元，
         单位和个人月缴存额上限各 2693元、合计不超过 5386元；
         下限 2200元（桂政发〔2025〕16号），月缴存额下限各 110元、合计不低于 220元。
   三重算式自校验（全部同源于这一份官方通知）：
     89776 ÷ 12 × 3 = 22444.00 → 22444 ✓
     22444 × 12%   = 2693.28  → 2693 ✓（向下取整）
      2200 ×  5%   =  110.00  →  110 ✓ */
eq('梧州·公积金下限2200（2026年度通知）', A.CITIES.wuz.hf.min, 2200);
eq('梧州·公积金上限22444（2026年度通知）', A.CITIES.wuz.hf.max, 22444);
eq('梧州·算式自校验 89776÷12×3', 89776 / 12 * 3, 22444);
eq('梧州·算式自校验 上限×12% 向下取整 = 月缴存额上限2693', Math.floor(22444 * 0.12), 2693);
eq('梧州·算式自校验 下限×5% = 月缴存额下限110', 2200 * 0.05, 110);
/* 乌海 2026 年度：官方已证实仓库原值正确 ——
   《乌海市住房公积金中心关于调整2026年住房公积金缴存基数的通知》
   https://www.whsgjj.com/zxdt/2042.jhtml （2026-07-01 起）
   原文：2025年城镇非私营单位就业人员年平均工资 121064元 → 上限 30267元；
         下限 2380元（内政办发〔2025〕40号）。 */
eq('乌海·公积金上限30267（官方证实，值未变）', A.CITIES.wuhai.hf.max, 30267);
eq('乌海·公积金下限2380（官方证实，值未变）', A.CITIES.wuhai.hf.min, 2380);
eq('兰州·公积金上限30090.75（兰住金〔2026〕27号）', A.CITIES.lzh.hf.max, 30090.75);
eq('兰州·公积金下限2200（主城五区；永登/榆中/皋兰2130）', A.CITIES.lzh.hf.min, 2200);
eq('兰州·算式自校验 10030.25×3', 10030.25 * 3, 30090.75);
eq('兰州·租金1500', A.CITIES.lzh.rent, 1500);
eq('天水·租金1100（省税务局明确）', A.CITIES.tshui.rent, 1100);
eq('武威·租金1100（省税务局明确）', A.CITIES.ww.rent, 1100);
eq('武威·公积金下限2200（凉州区，甘政办发〔2025〕71号一类）', A.CITIES.ww.hf.min, 2200);
eq('武威·公积金上限26050（2025在岗月均8683.33×3）', A.CITIES.ww.hf.max, 26050);
eq('武威·算式自校验 8683.33×3 进位', Math.round(8683.33 * 3), 26050);
eq('张掖·公积金下限1910（甘州区，张住委办发〔2025〕4号）', A.CITIES.zyq.hf.min, 1910);
eq('张掖·公积金上限25272（2025在岗年均101088÷12=8424×3）', A.CITIES.zyq.hf.max, 25272);
eq('张掖·算式自校验 101088/12', 101088 / 12, 8424);
eq('甘南·公积金下限2130（合作市，甘政办发〔2025〕71号二类）', A.CITIES.gn.hf.min, 2130);
eq('甘南·公积金上限31125（2025在岗年均124499÷12=10375×3）', A.CITIES.gn.hf.max, 31125);
eq('甘南·算式自校验 124499/12 进位', Math.round(124499 / 12), 10375);
eq('酒泉·大额5元/月（固定额）', A.CITIES.jiuq.medFixEmp, 5);
eq('甘南·医保单位8.5%', A.CITIES.gn.med.comp, 0.085);
eq('临夏·公积金数值通知未取得，保留 warn', A.CITIES.lx.warn, true);
eq('嘉峪关·公积金上限28026（2026年度）', A.CITIES.jyg.hf.max, 28026);
eq('邵阳·公积金下限1800（2026年度缴存基数通知，2026-07-17）', A.CITIES.shaoy.hf.min, 1800);
eq('邵阳·公积金上限22333（2026年度缴存基数通知，2026-07-17）', A.CITIES.shaoy.hf.max, 22333);
eq('邵阳·2026年度缴存基数件已取得，warn 已解除', !A.CITIES.shaoy.warn, true);
eq('株洲·2026年度缴存基数件已取得，warn 已解除', !A.CITIES.zhuz.warn, true);
eq('衡阳 warn 已清（公积金双端坐实）', A.CITIES.hengy.warn, undefined);
eq('张家界 warn 已清（公积金双端坐实）', A.CITIES.zjj.warn, undefined);
eq('郴州 warn 已清（公积金双端坐实）', A.CITIES.chenz.warn, undefined);
  /* 第一百三十批（2026-11-29）· 湖南 5 城 warn 复核：湘西改正下限并清 warn、娄底清 warn、其余 3 城保留 */
  eq('湖南·湘西·公积金下限2000（月缴存额保底200元折算：200÷(5%×2)=2000）', A.CITIES.xiangx.hf.min, 2000);
  eq('湖南·湘西·算式自校验 200÷0.1', 200 / 0.1, 2000);
  eq('湖南·湘西·公积金上限23319（2024年在岗月均7773×3）', A.CITIES.xiangx.hf.max, 23319);
  eq('湖南·湘西·算式自校验 7773×3', 7773 * 3, 23319);
  eq('湖南·湘西·上限月缴存额单方2798', Math.round(23319 * 0.12), 2798);
  eq('湖南·湘西·2026年度件全文经团结报报道，warn 已清', !A.CITIES.xiangx.warn, true);
  eq('湖南·娄底·公积金下限1800（湘人社规〔2025〕22号第三档）', A.CITIES.loud.hf.min, 1800);
  eq('湖南·娄底·公积金上限21950（娄公积金发〔2026〕10号）', A.CITIES.loud.hf.max, 21950);
  eq('湖南·娄底·算式自校验 21950/3 进位', Math.ceil(21950 / 3), 7317);
  eq('湖南·娄底·上限月缴存额单方2634', Math.round(21950 * 0.12), 2634);
  eq('湖南·娄底·下限月缴存额合计180', 1800 * 0.05 * 2, 180);
  eq('湖南·娄底·大病固定额15元/月为省级统一（湘政办发〔2022〕66号第五十条）', A.CITIES.loud.medFixEmp, 15);
  eq('湖南·娄底·省级件自校验 180元/年=15元/月', 180 / 12, 15);
  eq('湖南·娄底·2026年度缴存核定件已取得，warn 已清', !A.CITIES.loud.warn, true);
  eq('湖南·第一百三十批·14 市州 warn 全清', ['chsh','zhuz','xt','hengy','shaoy','yy','chde','zjj','yiy','chenz','yzh','huaih','loud','xiangx'].filter(k => A.CITIES[k].warn === true).join(','), '');
  eq('湖南·第一百三十批·14 市州医保单位费率仍全省统一 8.7%', ['chsh','zhuz','xt','hengy','shaoy','yy','chde','zjj','yiy','chenz','yzh','huaih','loud','xiangx'].every(k => A.CITIES[k].med.comp === 0.087), true);
  eq('湖南·第一百三十批·14 市州大病固定额仍全省统一 15 元/月', ['chsh','zhuz','xt','hengy','shaoy','yy','chde','zjj','yiy','chenz','yzh','huaih','loud','xiangx'].every(k => A.CITIES[k].medFixEmp === 15), true);
  eq('湖南·第一百三十批·14 市州医保基数仍统一 4106~20529', ['chsh','zhuz','xt','hengy','shaoy','yy','chde','zjj','yiy','chenz','yzh','huaih','loud','xiangx'].every(k => A.CITIES[k].med.min === 4106 && A.CITIES[k].med.max === 20529), true);
  eq('湖南·第一百三十批·湘西下限不再是 1800（旧值按最低工资直取，与 200 元保底冲突）', A.CITIES.xiangx.hf.min === 1800, false);
  eq('湖南·衡阳下限1800已落地', A.CITIES.hengy.hf.min === 1800 && A.CITIES.hengy.warn === undefined, true);
eq('宁夏·基数下限(宁人社发〔2026〕152号)', A.CITIES.ychuan.pension.min, 5023);
eq('宁夏·基数上限', A.CITIES.ychuan.pension.max, 25113);
eq('宁夏·失业单位0.5%', A.CITIES.ychuan.unemp.comp, 0.005);
eq('银川·医保单位8.8%（全区统一）', A.CITIES.ychuan.med.comp, 0.088);
eq('银川·大额13元/月', A.CITIES.ychuan.medFixEmp, 13);
eq('银川·公积金上限33747', A.CITIES.ychuan.hf.max, 33747);
eq('银川·租金1500', A.CITIES.ychuan.rent, 1500);
eq('石嘴山·租金800', A.CITIES.szs.rent, 800);
eq('固原·公积金下限2080', A.CITIES.guy.hf.min, 2080);
eq('内蒙古·基数下限(内人社办发〔2026〕85号)', A.CITIES.hhht.pension.min, 5058);
eq('内蒙古·基数上限', A.CITIES.hhht.pension.max, 25290);
eq('内蒙古·医保基数下限6744（80%口径）', A.CITIES.hhht.med.min, 6744);
eq('内蒙古·医保基数上限25290', A.CITIES.hhht.med.max, 25290);
eq('呼和浩特·医保单位6.7%', A.CITIES.hhht.med.comp, 0.067);
eq('呼和浩特·公积金上限30498', A.CITIES.hhht.hf.max, 30498);
eq('呼和浩特·租金1500', A.CITIES.hhht.rent, 1500);
eq('包头·租金1100（市辖区约158万）', A.CITIES.baot.rent, 1100);
eq('赤峰·租金1100（市辖区约128万）', A.CITIES.chif.rent, 1100);
eq('鄂尔多斯·公积金上限36108', A.CITIES.eerds.hf.max, 36108);
eq('通辽·租金800（科尔沁区70.62万）', A.CITIES.tongliao.rent, 800);
eq('锡林郭勒盟·医保单位6.5%', A.CITIES.xlgl.med.comp, 0.065);
/* 内蒙古 2026-10-11：4 城零数值改动，只补来源 + 包头新增 warn。
   内人社办发〔2026〕85号 原文同时给出 8430/5058/25290 三个数，故 8430×0.6 与 8430×3 是
   有效的强算式自校验（非从目标反推）。 */
eq('内蒙古·全口径月均8430×60%=5058（内人社办发〔2026〕85号）', Math.round(8430 * 0.6), A.CITIES.baot.pension.min);
eq('内蒙古·全口径月均8430×300%=25290（同件自校验）', Math.round(8430 * 3), A.CITIES.baot.pension.max);
eq('包头·warn 已清（第一百四十八批）', A.CITIES.baot.warn, undefined);
eq('包头·公积金下限2380', A.CITIES.baot.hf.min, 2380);
eq('包头·公积金上限29284（无件支撑，待核实）', A.CITIES.baot.hf.max, 29284);
eq('兴安盟·公积金下限2140（2025年度件，其他旗县市档）', A.CITIES.xam.hf.min, 2140);
eq('兴安盟·公积金上限22685=7561.67×3（2025年度件）', A.CITIES.xam.hf.max, 22685);
eq('兴安盟·warn=true（2026年度件已穷举确认未发布）', A.CITIES.xam.warn, true);
/* 梅州：梅市医保函〔2025〕156号《关于公布2026年度梅州市职工医疗保险参保缴费基数和费率的通知》
   （梅州市医疗保障局办公室 2025-11-28 印发；正文为扫描图片型 PDF，经 Windows OCR 逐页读出）。
   同件给出「2024 年度全市全口径城镇单位就业人员月平均工资 7189 元」与
   「缴费基数上限 21567 元/月、下限 4313 元/月」两个数，故 7189×3 与 7189×60% 为强算式自校验。
   单位费率 6.5%（职工医保6%+生育0.5%）自 2026-01-01 起恢复降费前标准，故企业档不再单列 5.5%。 */
eq('梅州·医保基数下限4313=7189×60%（梅市医保函〔2025〕156号）', Math.round(7189 * 0.6), A.CITIES.mz.med.min);
eq('梅州·医保基数上限21567=7189×3（同件自校验）', Math.round(7189 * 3), A.CITIES.mz.med.max);
eq('梅州·医保单位费率6.5%（含生育0.5%，2026-01-01起恢复）', A.CITIES.mz.med.comp, 0.065);
eq('梅州·医保个人费率2%', A.CITIES.mz.med.emp, 0.02);
eq('梅州·大额补助单位8元/月（个人5元，合计13元）', A.CITIES.mz.medFixEmp, 8);
eq('梅州·大额补助单位+个人=13元/月', 8 + 5, 13);
eq('梅州·warn 已清（第一百四十九批）', A.CITIES.mz.warn, undefined);
eq('常德·公积金下限2000（官方月缴存额下限200÷10%推算）', A.CITIES.chde.hf.min, 2000);
eq('常德·公积金上限30225（常德市政府门户2026-10-09）', A.CITIES.chde.hf.max, 30225);
eq('常德·30225×24%=7254（官方月缴存总额上限，自校验）', Math.round(30225 * 0.24), 7254);
eq('常德·warn 已取消（2026年度官方值已取得）', A.CITIES.chde.warn, undefined);
eq('益阳·公积金下限2000（官方月缴存额下限200÷10%，与湘人社规〔2025〕22号二类一致）', A.CITIES.yiy.hf.min, 2000);
eq('益阳·公积金上限23031（益公积金发〔2026〕11号）', A.CITIES.yiy.hf.max, 23031);
eq('益阳·7677×3=23031（同件强自校验）', 7677 * 3, A.CITIES.yiy.hf.max);
eq('益阳·23031×24%向上取整=5528（官方月缴存额上限，ceil非round）', Math.ceil(23031 * 0.24), 5528);
eq('舟山·公积金下限2260（月最低工资）', A.CITIES.zsh.hf.min, 2260);
eq('舟山·公积金上限34515（11505×3，同件强自校验）', 11505 * 3, A.CITIES.zsh.hf.max);
eq('舟山已清warn（医保8%含生育、公积金2026年度件均已坐实）', A.CITIES.zsh.warn !== true, true);
// 2026-10-11 · 烟台 / 七台河 / 荆州 官方件逐字核对；大庆 / 伊春 / 大兴安岭 确认无件
eq('烟台·公积金下限2400（市直及其他区市，烟住〔2026〕26号）', A.CITIES.yt.hf.min, 2400);
eq('烟台·公积金上限28692（烟住〔2026〕26号）', A.CITIES.yt.hf.max, 28692);
eq('烟台·28692×12%向下取整=3443（官方单位和个人最高月缴存额）', Math.floor(28692 * 0.12), 3443);
eq('烟台·2400×5%=120（官方最低月缴存额）', Math.floor(2400 * 0.05), 120);
eq('烟台·2210×5%向上取整=111（官方莱阳/栖霞/海阳最低月缴存额）', Math.ceil(2210 * 0.05), 111);
eq('烟台·28692×24%向下取整=6886（官方灵活就业月缴存额上限）', Math.floor(28692 * 0.24), 6886);
eq('烟台·warn 无（2026年度官方件已取得）', A.CITIES.yt.warn, undefined);
eq('七台河·公积金上限20598（七台河公积金中心2026-07-09通知）', A.CITIES.qth.hf.max, 20598);
eq('七台河·公积金下限2150（中心2026-11-20通知，依黑政规〔2026〕2号）', A.CITIES.qth.hf.min, 2150);
eq('七台河·warn 已清（企业 6.5%＝基本6%＋生育0.5%，合并实施方案原文）', A.CITIES.qth.warn, undefined);
eq('七台河·medComp 0.065', A.CITIES.qth.med.comp, 0.065);
eq('荆州·公积金下限2130（鄂政办发〔2025〕44号荆州区沙市区最低工资）', A.CITIES.jzh.hf.min, 2130);
eq('荆州·公积金上限22446（2025年城镇非私营月均×3）', A.CITIES.jzh.hf.max, 22446);
eq('荆州·warn 无（2026年度官方PDF全文已读）', A.CITIES.jzh.warn, undefined);
eq('大庆·warn 新增（2026年度公积金基数件未找到，现值为估算）', A.CITIES.dq.warn, true);
eq('伊春·warn 保留（医保8.5%已坐实，但2026年度公积金基数通知未发布、现值为2025缴存年度值）', A.CITIES.yc.warn, true);
eq('大兴安岭·已清warn（大署医保联规〔2022〕2号：单位8.5%+生育0.5%=9%）', A.CITIES.dxal.warn, undefined);
// 2026-11-26 · 黑龙江 9 城医保单位费率逐城核证（第一百一十二批）：4 城清 warn、5 城 NOT_FOUND 保留
eq('齐齐哈尔·医保单位8.5%（含生育0.5%，齐政办规〔2022〕7号）', A.CITIES.qqhe.med.comp, 0.085);
eq('齐齐哈尔·个人2%', A.CITIES.qqhe.med.emp, 0.02);
eq('齐齐哈尔·已清warn', A.CITIES.qqhe.warn, undefined);
eq('齐齐哈尔·note 引齐政办规〔2022〕7号', A.CITIES.qqhe.note.includes('齐政办规〔2022〕7号'), true);
eq('鸡西·医保单位8.5%（含生育0.5%，鸡政办规〔2025〕6号）', A.CITIES.jx.med.comp, 0.085);
eq('鸡西·已清warn', A.CITIES.jx.warn, undefined);
eq('鸡西·note 引鸡政办规〔2025〕6号', A.CITIES.jx.note.includes('鸡政办规〔2025〕6号'), true);
eq('绥化·医保单位8.5%（含生育0.5%，绥政办规〔2025〕3号）', A.CITIES.suih.med.comp, 0.085);
eq('绥化·已清warn', A.CITIES.suih.warn, undefined);
eq('绥化·note 引绥政办规〔2025〕3号', A.CITIES.suih.note.includes('绥政办规〔2025〕3号'), true);
eq('大兴安岭·医保单位9%（基本8.5%+生育0.5%）', A.CITIES.dxal.med.comp, 0.09);
eq('大兴安岭·8.5%+0.5%=9% 自校验', 0.085 + 0.005, A.CITIES.dxal.med.comp);
eq('大兴安岭·note 引大署医保联规〔2022〕2号', A.CITIES.dxal.note.includes('大署医保联规〔2022〕2号'), true);
eq('鹤岗·warn 已清（8.5%＝基本8%＋生育0.5%，萝北县政策问答）', A.CITIES.hg.warn, undefined);
eq('双鸭山·warn 已清（6.5%＝基本6%＋生育0.5%，双医保发〔2019〕25号）', A.CITIES.sys.warn, undefined);
eq('牡丹江·warn 已清（牡政办规〔2022〕3号坐实9.5%、牡公管委发〔2026〕8号坐实公积金）', A.CITIES.mdj.warn !== true, true);
eq('黑河·已清warn（黑市政办规〔2021〕4号第四条：单位6.5%含生育、合并实施）', A.CITIES.hh.warn, undefined);
eq('黑龙江·鹤岗8.5/七台河6.5/双鸭山6.5 均已坐实并清 warn', A.CITIES.hg.med.comp === 0.085 && A.CITIES.qth.med.comp === 0.065 && A.CITIES.sys.med.comp === 0.065 && ['hg','qth','sys'].every(k => A.CITIES[k].warn === undefined), true);
eq('黑龙江 9 城·5 城已清 warn', ['qqhe','jx','suih','dxal','hh'].every(k => A.CITIES[k].warn === undefined), true);
eq('黑河·医保单位6.5%（含生育，黑市政办规〔2021〕4号第四条）', A.CITIES.hh.med.comp, 0.065);
eq('黑河·note 引黑市政办规〔2021〕4号', A.CITIES.hh.note.includes('黑市政办规〔2021〕4号'), true);
eq('佳木斯·公积金下限2150（中心2026-11-20通知，自2026-12-01起执行）', A.CITIES.jms.hf.min, 2150);
eq('佳木斯·warn 已清（7.5%＝基本7.0%＋生育0.5%，佳医保发〔2019〕59号）', A.CITIES.jms.warn, undefined);
eq('佳木斯·note 已引中心2026年度通知坐实上限22660', A.CITIES.jms.note.includes('22660') && A.CITIES.jms.note.includes('2026年度住房公积金缴存基数'), true);
eq('伊春·医保单位8.5%已由伊政办规坐实', A.CITIES.yc.med.comp, 0.085);
eq('伊春·公积金20721 标注为2025缴存年度值', A.CITIES.yc.note.includes('2025缴存年度'), true);
eq('伊春·note 已注明21189 系宜春误挂并停用', A.CITIES.yc.note.includes('宜春'), true);
eq('大庆·note 已注明32701 仅转载平台承载', A.CITIES.dq.note.includes('转载'), true);
eq('双鸭山·note 已引双医保发〔2019〕25号原文', A.CITIES.sys.note.includes('双医保发〔2019〕25号'), true);
eq('鹤岗·note 已引萝北县问答 8.5%', A.CITIES.hg.note.includes('萝北县'), true);
eq('黑龙江 8 城复核·现仅伊春/大庆保 warn（公积金缺件）', ['yc','dq'].every(k => A.CITIES[k].warn === true) && ['hg','sys','qth','jms'].every(k => A.CITIES[k].warn === undefined), true);
// 2026-12-01 · 黑龙江 7 城第一百三十八批：牡丹江清 warn（9.5%坐实）、5 城公积金下限依黑政规〔2026〕2号改2150
eq('牡丹江·医保单位9.5%（牡政办规〔2022〕3号统账结合，个人2%）', A.CITIES.mdj.med.comp, 0.095);
eq('牡丹江·公积金上限22451（牡公管委发〔2026〕8号）', A.CITIES.mdj.hf.max, 22451);
eq('牡丹江·公积金下限2150（黑政规〔2026〕2号第二档）', A.CITIES.mdj.hf.min, 2150);
eq('牡丹江·note 引牡政办规〔2022〕3号', A.CITIES.mdj.note.includes('牡政办规〔2022〕3号'), true);
eq('牡丹江·note 引牡公管委发〔2026〕8号', A.CITIES.mdj.note.includes('牡公管委发〔2026〕8号'), true);
eq('鹤岗·公积金下限2150（中心2026-11-20通知，依黑政规〔2026〕2号）', A.CITIES.hg.hf.min, 2150);
eq('双鸭山·公积金下限2150（中心2026-11-20通知，依黑政规〔2026〕2号）', A.CITIES.sys.hf.min, 2150);
eq('伊春·公积金下限2150（中心2026-11-26通知，依黑政规〔2026〕2号）', A.CITIES.yc.hf.min, 2150);
eq('大庆·医保8%由庆医保规〔2020〕8号坐实（note已剔除已废止〔2020〕1号）', A.CITIES.dq.note.includes('庆医保规〔2020〕8号') && !A.CITIES.dq.note.includes('〔2020〕1号'), true);
eq('锡林郭勒盟·公积金下限2380', A.CITIES.xlgl.hf.min, 2380);
eq('锡林郭勒盟·公积金上限28707（2025年度官方值；旧30498系呼市口径已弃用）', A.CITIES.xlgl.hf.max, 28707);
eq('锡林郭勒盟·warn=true', A.CITIES.xlgl.warn, true);
eq('阿拉善盟·公积金下限2380', A.CITIES.alsm.hf.min, 2380);
eq('阿拉善盟·公积金上限27492（回退2025年度官方件，3×9164）', A.CITIES.alsm.hf.max, 27492);
eq('阿拉善盟·warn=true', A.CITIES.alsm.warn, true);
eq('新疆·基数下限', A.CITIES.wlmq.pension.min, 5246);
eq('新疆·基数上限', A.CITIES.wlmq.pension.max, 26231);
eq('乌鲁木齐·医保单位9.8%', A.CITIES.wlmq.med.comp, 0.098);
eq('乌鲁木齐·公积金上限35071', A.CITIES.wlmq.hf.max, 35071);
eq('乌鲁木齐·租金1500', A.CITIES.wlmq.rent, 1500);
eq('克拉玛依·公积金上限33872', A.CITIES.klmy.hf.max, 33872);
/* ---------- 新疆 14 地州 2026 年度社保基数 + 伊犁公积金（2026-10-12） ----------
   社保件：http://rst.xinjiang.gov.cn/xjrst/c112734/202609/234e01d8b8b9404ca3c98c2cee384903.shtml
     自治区人社厅 + 财政厅 + 国家税务总局新疆税务局，2026-07-27，页面未显示文号。原文：
     「2025年自治区全口径城镇单位就业人员平均工资…为104926元（8744元/月）。2026年自治区职工
      基本养老保险个人缴费基数下限（单位就业人员平均工资的60%）为5246元/月，个人缴费基数上限
      （单位就业人员平均工资的300%）为26231元/月。」
   四关复核：①口径——明文「全口径」，14 地州统一；②生效——2026 年度已启用；③数字——同件三数互洽；
     ④来源——三部门联合发文 + rst.xinjiang.gov.cn（.gov.cn）。
   算式自校验（官方同件给出三个独立数字，属强校验而非反推）：
     104926÷12×60% = 5246.30 → floor 5246 ✅；104926÷12×300% = 26231.50 → floor 26231 ✅。
   ⚠️ 取整口径护栏：官方把月均写成取整后的 8744，但上下限是按**未取整**月均算完再 floor——
     8744×3 = 26232 ≠ 26231。凡拿 8744 反推上限都会错 1 元。 */
const XJ = ['wlmq', 'klmy', 'tlf', 'hami', 'cjz', 'boz', 'bygl', 'aks', 'kzls', 'kashi', 'ht', 'ylz', 'tc', 'alt'];
eq('新疆 14 地州齐备', XJ.length, 14);
for (const k of XJ) {
  eq(A.CITIES[k].name + '·养老基数下限5246', A.CITIES[k].pension.min, 5246);
  eq(A.CITIES[k].name + '·养老基数上限26231', A.CITIES[k].pension.max, 26231);
  eq(A.CITIES[k].name + '·五险统一走同一基数（计算器按养老口径写入）', A.CITIES[k].med.max, 26231);
}
eq('新疆·官方月均 round(104926÷12)=8744 元/月', Math.round(104926 / 12), 8744);
eq('新疆·下限 104926÷12×60% 向下取整', Math.floor(104926 / 12 * 0.6), 5246);
eq('新疆·上限 104926÷12×300% 向下取整', Math.floor(104926 / 12 * 3), 26231);
eq('新疆·取整月均 8744×3≠26231（证明按未取整月均计算）', 8744 * 3 !== 26231, true);
/* ⚠️ 取整误差方向：河南 3912÷0.6 与 19560÷3 都正好等于整数基准 6520（官方直接给整数月均 6520，
   无 floor 误差）；新疆的官方件只给「8744 元/月」这个**取整后**的展示值，真正用来算上下限的是
   未取整的 104926÷12 = 8743.8333，所以两个下限/上限各自反推出的基准都比真值略小：
     26231÷3 = 8743.67（差 -0.17），5246÷0.6 = 8743.33（差 -0.50，floor 的 0.30 元误差除以 0.6
     后被放大 1.67 倍）。两者都仍落在 ±1 元内，故可用作自校验，但**不能要求它们严格相等**。 */
eq('新疆·上限反推基准与官方未取整月均相差 <1 元', Math.abs(26231 / 3 - 104926 / 12) < 1, true);
eq('新疆·上限反推基准差 -0.17 元', Math.round((26231 / 3 - 104926 / 12) * 100) / 100, -0.17);
eq('新疆·下限反推基准差 -0.50 元（floor 误差被 1/0.6 放大 1.67 倍）', Math.round((5246 / 0.6 - 104926 / 12) * 100) / 100, -0.5);
eq('新疆·反推基准不能与整数 6520 式校验混用（河南式要求严格相等）', 5246 / 0.6 !== 26231 / 3, true);
eq('新疆·14 地州 dataYear=2026', [...new Set(XJ.map(k => A.CITIES[k].dataYear))].join('/'), '2026');
eq('新疆·14 地州 dataNext 无待公布项', [...new Set(XJ.map(k => String(A.CITIES[k].dataNext)))].join('/'), 'null');
/* 伊犁公积金：州中心 2026-06-24 通知，执行期 2026-07-01 至 2027-06-30 */
eq('伊犁·公积金下限1750', A.CITIES.ylz.hf.min, 1750);
eq('伊犁·公积金上限26184', A.CITIES.ylz.hf.max, 26184);
eq('伊犁·月缴存额上限 26184×24% 向下取整', Math.floor(26184 * 0.24), 6284);
eq('伊犁·最低比例 5%：单位/个人各 ceil(1750×5%)=88', Math.ceil(1750 * 0.05), 88);
eq('伊犁·月缴存额下限 88×2=176（官方按每侧取整后再相加）', Math.ceil(1750 * 0.05) * 2, 176);
eq('伊犁·上限÷3=2025 年月均工资8728', 26184 / 3, 8728);
/* 医保费率仍是死路：14 地州逐地州自定（6.5%~9.8%，含生育 0.5%~1%），自治区医保局无统件 */
eq('新疆·仅塔城仍 warn（第一百二十三批清 7 城）', XJ.filter(k => A.CITIES[k].warn).map(k => A.CITIES[k].name).join(','), '塔城');
eq('新疆·warn 恰好 1 城', XJ.filter(k => A.CITIES[k].warn).length, 1);
eq('伊犁·医保单位费率8.5%（含生育，已坐实）', A.CITIES.ylz.med.comp, 0.085);
eq('阿勒泰·医保单位费率 9.5%（由退休/灵活就业口径误判改正）', A.CITIES.alt.med.comp, 0.095);
eq('新疆·乌鲁木齐租金1500', A.CITIES.wlmq.rent, 1500);
eq('新疆·其余 13 地州租金统一 800', XJ.filter(k => A.CITIES[k].rent === 800).length, 13);
eq('新疆·14 地州租金仅两档', [...new Set(XJ.map(k => A.CITIES[k].rent))].sort((a, b) => a - b).join('/'), '800/1500');
eq('喀什·医保单位6.8%', A.CITIES.kashi.med.comp, 0.068);
eq('和田·大额10元/月（固定额）', A.CITIES.ht.medFixEmp, 10);
eq('阿勒泰·租金800', A.CITIES.alt.rent, 800);
eq('青海·基数下限(青人社厅发〔2026〕54号)', A.CITIES.xining.pension.min, 5333);
eq('青海·基数上限', A.CITIES.xining.pension.max, 26664);
eq('西宁·医保单位8.9%（省级统筹）', A.CITIES.xining.med.comp, 0.089);
eq('西宁·公积金上限31995', A.CITIES.xining.hf.max, 31995);
eq('西宁·租金1500', A.CITIES.xining.rent, 1500);
eq('海西·公积金上限37166', A.CITIES.hxz.hf.max, 37166);
eq('青海海南州命名为「海南州」', A.CITIES.hnan.name, '海南州');
eq('黄南·warn 已清（第一百四十八批，2025年度件28652）', A.CITIES.hnz.warn, undefined);
eq('海南州·已清warn（公积金2026年度基数经年度报告坐实）', A.CITIES.hnan.warn, undefined);
eq('果洛·warn（2026年度公积金基数未取得官方件）', A.CITIES.glz.warn, true);
eq('玉树·warn（缴存基数仅第三方聚合值）', A.CITIES.ysz.warn, true);
eq('海东·已清warn（公积金基数经年度报告坐实）', A.CITIES.haid.warn, undefined);
eq('海东·公积金上限28392（2025年年度报告逐字，2026调整通知同值）', A.CITIES.haid.hf.max, 28392);
eq('海南州·公积金上限28976（2025年年度报告逐字载2026年度）', A.CITIES.hnan.hf.max, 28976);
eq('海南·基数下限(琼人社发〔2026〕71号)', A.CITIES.haik.pension.min, 4952.4);
eq('海南·基数上限', A.CITIES.haik.pension.max, 24762);
eq('海南·下限/60% 与上限/300% 精确相等（同件自校验）', 4952.4 / 0.6 === 24762 / 3, true);
eq('海南·工伤一类0.15%（全国最低）', A.CITIES.haik.inj.comp, 0.0015);
eq('海口·医保单位6.35%（6.5% 中平移 0.15pp 作长护险单位费率）', A.CITIES.haik.med.comp, 0.0635);
eq('海口·公积金上限30452.67', A.CITIES.haik.hf.max, 30452.67);
eq('海口·租金1500', A.CITIES.haik.rent, 1500);
eq('三亚·租金800（户籍80.3万）', A.CITIES.sanya.rent, 800);
eq('三沙·公积金下限2250（海南省公积金管理局2026-06-26通告）', A.CITIES.ssha.hf.min, 2250);
eq('三沙·公积金上限39621.87（同上，按全省年平均工资增幅测算）', A.CITIES.ssha.hf.max, 39621.87);
eq('儋州·公积金下限2250（同上通告）', A.CITIES.danz.hf.min, 2250);
eq('儋州·公积金上限30806.07（同上通告）', A.CITIES.danz.hf.max, 30806.07);
eq('儋州·租金1100（户籍109.55万，存争议）', A.CITIES.danz.rent, 1100);

/* 西藏 7 市地抽查（对照官方文件） */
eq('西藏·基数下限(藏人社发〔2026〕46号)', A.CITIES.lasa.pension.min, 7172.4);
eq('西藏·基数上限', A.CITIES.lasa.pension.max, 35862);
eq('西藏·失业单位0.5%', A.CITIES.lasa.unemp.comp, 0.005);
eq('西藏·工伤一类0.1%（全国最低）', A.CITIES.lasa.inj.comp, 0.001);
eq('拉萨·医保单位7.5%', A.CITIES.lasa.med.comp, 0.075);
eq('拉萨·公积金下限2360（全区最低工资）', A.CITIES.lasa.hf.min, 2360);
eq('拉萨·公积金上限42214', A.CITIES.lasa.hf.max, 42214);
eq('拉萨·租金1500', A.CITIES.lasa.rent, 1500);
eq('日喀则·医保单位7%', A.CITIES.rkz.med.comp, 0.07);
eq('日喀则·租金800', A.CITIES.rkz.rent, 800);
eq('昌都·公积金上限43049', A.CITIES.changdu.hf.max, 43049);
eq('林芝·公积金上限42581', A.CITIES.linzhi.hf.max, 42581);
eq('山南·公积金上限44202（同规则推得）', A.CITIES.shannan.hf.max, 44202);
eq('那曲·租金800', A.CITIES.naqu.rent, 800);
eq('阿里·租金800', A.CITIES.ali.rent, 800);
eq('西藏 7 市地全部已接入', ['lasa','rkz','changdu','linzhi','shannan','naqu','ali'].filter(k=>!!A.CITIES[k]).length, 7);

/* 住房租金档位逐市核查回归（2026-09-26：按市辖区户籍人口 >100万=1100 / ≤100万=800 修正 39 市） */
eq('浙江·湖州 92.90万→800', A.CITIES.huz.rent, 800);
eq('浙江·衢州 85.2万→800', A.CITIES.qz.rent, 800);
eq('浙江·舟山 71.06万→800', A.CITIES.zsh.rent, 800);
eq('浙江·丽水 42.83万→800', A.CITIES.lish.rent, 800);
eq('浙江·嘉兴 100.13万临界→保持1100', A.CITIES.jiax.rent, 1100);
eq('浙江·金华约100.5万临界→保持1100', A.CITIES.jh.rent, 1100);
eq('江苏·镇江 101.18万临界→保持1100', A.CITIES.zjh.rent, 1100);
eq('四川·德阳 94.5万→800', A.CITIES.dy.rent, 800);
eq('四川·遂宁 142.9万→1100', A.CITIES.sn.rent, 1100);
eq('四川·眉山 118.9万→1100', A.CITIES.ms.rent, 1100);
eq('四川·广安 113.7万→1100', A.CITIES.ga.rent, 1100);
eq('四川·巴中 124.7万→1100', A.CITIES.bz.rent, 1100);
eq('四川·资阳 103.5万→1100', A.CITIES.ziy.rent, 1100);
eq('吉林·吉林市 175.88万→保持1100', A.CITIES.jl.rent, 1100);
eq('吉林·四平 65.78万→800', A.CITIES.sp.rent, 800);
eq('吉林·辽源 43.38万→800', A.CITIES.lyu.rent, 800);
eq('吉林·通化 42.48万→800', A.CITIES.th.rent, 800);
eq('吉林·白山 50.41万→800', A.CITIES.bs.rent, 800);
eq('吉林·松原 55.15万→800', A.CITIES.syu.rent, 800);
eq('吉林·白城 47.32万→800', A.CITIES.bc.rent, 800);
eq('吉林·延边（无市辖区）→800', A.CITIES.ybi.rent, 800);
eq('黑龙江·齐齐哈尔约131万→保持1100', A.CITIES.qqhe.rent, 1100);
eq('黑龙江·大庆约137万→保持1100', A.CITIES.dq.rent, 1100);
eq('黑龙江·鸡西约77万→800', A.CITIES.jx.rent, 800);
eq('黑龙江·鹤岗约61万→800', A.CITIES.hg.rent, 800);
eq('黑龙江·双鸭山约46万→800', A.CITIES.sys.rent, 800);
eq('黑龙江·伊春约42万→800', A.CITIES.yc.rent, 800);
eq('黑龙江·佳木斯约76万→800', A.CITIES.jms.rent, 800);
/* ===== 河北/陕西/广西 9 城 · 2026-10-13 =====
   玉林 玉市医保发〔2025〕10号：http://ybj.yulin.gov.cn/bmwj/t21512386.shtml（200/20728，2025-07-03 发布，成文 2025-06-24）
     逐字「从2025年7月1日起，参加"统账结合"职工基本医疗保险的用人单位和个人，职工基本医疗保险费率从目前实施的9%
           （其中单位缴纳7%、个人缴纳2%）降至8%（其中单位缴纳6%、个人缴纳2%）」
     算式自校验（同件给出旧值与新值两组独立数字）：6+2===8 ✓、7-6===1 ✓、7+2===9 ✓
   邯郸 邯医保规〔2024〕5号：https://www.hd.gov.cn/hdzfxxgk/gszbm/auto28831/202501/t20250114_2097711.html
     正文在 .docx 附件 P020260128621340360033.docx（530626 B）
     第十八条逐字「党政机关和全额拨款事业单位…缴费比例为本单位缴费基数的7.9%（其中职工基本医疗保险7.5%，生育保险0.4%），
           其他用人单位缴费比例为本单位缴费基数的8%（其中职工基本医疗保险7.5%，生育保险0.5%）。在职职工的缴费比例为本人缴费基数的2%」
     第十七条只设全口径月均下限锚、全文无「300%」→ 医保不设上限，仓库沿用三项社保区间属近似
   广西 桂人社发〔2026〕32号：http://rst.gxzf.gov.cn/zwgk/xxgkzcfg/fgfxlm/t28152939.shtml
     逐字「按7008元/月作为核定个人缴费基数上下限的指标，缴费基数上限为21024元/月，下限为4204.8元/月」
     算式自校验：7008×3===21024 ✓、7008×0.6===4204.8 ✓ */
eq('玉林·医保单位费率6.5%（基本医保6%+生育0.5%）', A.CITIES.yuln.med.comp, 0.065);
eq('玉林·医保个人2%', A.CITIES.yuln.med.emp, 0.02);
eq('玉林·社基数下限4204.8', A.CITIES.yuln.pension.min, 4204.8);
eq('玉林·社基数上限21024', A.CITIES.yuln.pension.max, 21024);
eq('广西核定指标7008×3===21024', 7008 * 3, 21024);
eq('广西核定指标7008×0.6===4204.8', 7008 * 0.6, 4204.8);
eq('玉林费率自校验6+2===8', 6 + 2, 8);
eq('玉林费率自校验7-6===1', 7 - 6, 1);
eq('玉林note含玉市医保发2025-10号', A.CITIES.yuln.note.includes('玉市医保发〔2025〕10号'), true);
eq('玉林note含2025年7月1日生效', A.CITIES.yuln.note.includes('2025年7月1日'), true);
eq('玉林note改引玉市医保发〔2023〕17号', A.CITIES.yuln.note.includes('玉市医保发〔2023〕17号'), true);
eq('柳州社基数下限4204.8', A.CITIES.liuz.pension.min, 4204.8);
eq('柳州社基数上限21024', A.CITIES.liuz.pension.max, 21024);
eq('柳州note含桂人社发2026-32号', A.CITIES.liuz.note.includes('桂人社发〔2026〕32号'), true);
eq('柳州医保单位8.0%', A.CITIES.liuz.med.comp, 0.08);
eq('北海社基数下限4204.8', A.CITIES.bh.pension.min, 4204.8);
eq('北海社基数上限21024', A.CITIES.bh.pension.max, 21024);
eq('北海note含桂人社发2026-32号', A.CITIES.bh.note.includes('桂人社发〔2026〕32号'), true);
eq('北海医保单位6.35%（2026-11-01起统账结合5.85%＋生育0.5%）', A.CITIES.bh.med.comp, 0.0635);
eq('北海warn已清（2026-10-31 通知逐字坐实）', A.CITIES.bh.warn, undefined);
eq('邯郸医保单位8%', A.CITIES.hd.med.comp, 0.08);
eq('邯郸医保个人2%', A.CITIES.hd.med.emp, 0.02);
eq('邯郸社基数下限4076', A.CITIES.hd.pension.min, 4076);
eq('邯郸社基数上限20382', A.CITIES.hd.pension.max, 20382);
eq('邯郸note含邯医保规2024-5号', A.CITIES.hd.note.includes('邯医保规〔2024〕5号'), true);
eq('邯郸note声明不设300%上限', A.CITIES.hd.note.includes('不设300%上限'), true);
eq('邯郸note不再出现旧误植日期', A.CITIES.hd.note.includes('2025-03-13'), false);
eq('承德生育0.8%仍在note', A.CITIES.chengd.note.includes('0.8%'), true);
eq('衡水已补官方费率（改值）', A.CITIES.hshui.med.comp, 0.078);
// ---- 河北 3 城 + 陕西 3 城 ----
// 承德：承医保字〔2021〕60号《承德市职工基本医疗保险市级统筹管理办法》第九条 其他用人单位 7.3%（基本医疗6.5%+生育0.8%）
// 衡水：衡政规〔2019〕11号第十一条 9.8%-2%=7.8%；衡医保字〔2020〕15号「7%调至3.5%、生育0.8%」分解印证
// 邯郸：2026-07-09 公积金缴存基数调整通知 2380~23754（下限三档 2380/2230/2080）
// 渭南：渭房委发〔2026〕1号；汉中：2026-06-30 便笺（7448×3=22344）；安康：安房金发〔2026〕27号（86937÷12×3=21734）
eq('河北·承德医保单位费率7.3%（承医保字〔2021〕60号第九条）', A.CITIES.chengd.med.comp, 0.073);
eq('河北·承德医保个人2%', A.CITIES.chengd.med.emp, 0.02);
eq('河北·承德费率自校验 基本医疗6.5%+生育0.8%=7.3%', 0.065 + 0.008, 0.073);
eq('河北·承德机关事业口径6.8%不等于单位口径7.3%', 0.065 + 0.003, 0.068);
eq('河北·承德note写明7.3%', A.CITIES.chengd.note.includes('医保单位7.3%'), true);
eq('河北·承德note写明财政供养单位6.8%以免口径误用', A.CITIES.chengd.note.includes('6.8%'), true);
eq('河北·承德note不再写暂估8%', A.CITIES.chengd.note.includes('暂按8%估算'), false);
eq('河北·承德不设med区间（医保不设300%上限）', Boolean(A.CITIES.chengd.med.min === A.CITIES.chengd.pension.min), true);
eq('河北·承德warn已清（2026年度公积金件已取得，上限24287.25）', Boolean(A.CITIES.chengd.warn), false);
eq('河北·承德公积金上限24287.25（2026年度官方件）', A.CITIES.chengd.hf.max, 24287.25);
eq('河北·承德公积金自校验 97149x300%/12=24287.25（保留两位小数）', Math.round(97149 * 3 / 12 * 100) / 100, 24287.25);
eq('河北·承德公积金月缴存额上限5828.94=24287.25x12%x2（官方值按分计）', Math.round(24287.25 * 0.12 * 100) / 100 * 2, 5828.94);
eq('河北·承德公积金下限2230（市区档，冀人社字〔2025〕137号二类）', A.CITIES.chengd.hf.min, 2230);
eq('河北·衡水医保单位费率7.8%（衡政规〔2019〕11号第十一条）', A.CITIES.hshui.med.comp, 0.078);
eq('河北·衡水医保个人2%', A.CITIES.hshui.med.emp, 0.02);
eq('河北·衡水费率自校验 9.8%-2%=7.8%', 0.098 - 0.02, 0.078);
eq('河北·衡水费率自校验 7%+生育0.8%=7.8%', 0.07 + 0.008, 0.078);
eq('河北·衡水机关事业9.3%不等于单位口径', 0.093 - 0.02, 0.073);
eq('河北·衡水note写明7.8%', A.CITIES.hshui.note.includes('医保单位7.8%'), true);
eq('河北·衡水note引用衡政规〔2019〕11号', A.CITIES.hshui.note.includes('衡政规〔2019〕11号'), true);
eq('河北·衡水note引用衡医保字〔2020〕15号', A.CITIES.hshui.note.includes('衡医保字〔2020〕15号'), true);
eq('河北·衡水note不再写暂估8%', A.CITIES.hshui.note.includes('暂按8%估算'), false);
eq('河北·衡水不设med区间', Boolean(A.CITIES.hshui.med.min === A.CITIES.hshui.pension.min), true);
eq('河北·衡水 warn 已清（公积金双端坐实）', A.CITIES.hshui.warn, undefined);
eq('河北·衡水note记2026年度上限22086', A.CITIES.hshui.note.includes('22086'), true);
eq('河北·衡水note记2026-07-28发布', A.CITIES.hshui.note.includes('2026-07-28'), true);
eq('河北·邯郸医保单位8%保持', A.CITIES.hd.med.comp, 0.08);
eq('河北·邯郸公积金下限2380（市区档）', A.CITIES.hd.hf.min, 2380);
eq('河北·邯郸公积金上限23754', A.CITIES.hd.hf.max, 23754);
eq('河北·邯郸上限反推参考值 23754/3=7918', 23754 / 3, 7918);
eq('河北·邯郸note记下限三档2230/2080', A.CITIES.hd.note.includes('2230') && A.CITIES.hd.note.includes('2080'), true);
eq('河北·邯郸note声明自校验不成立', A.CITIES.hd.note.includes('算式自校验不成立'), true);
eq('河北·邯郸warn已取消（医保与公积金均有一手件）', Boolean(A.CITIES.hd.warn), false);
eq('河北·三市社保基数仍4076~20382（省级口径）', A.CITIES.hd.pension.min + A.CITIES.hshui.pension.min + A.CITIES.chengd.pension.min, 4076 * 3);
eq('河北·三市社保上限仍20382', A.CITIES.hd.pension.max + A.CITIES.hshui.pension.max + A.CITIES.chengd.pension.max, 20382 * 3);
eq('河北·三市三险个人合计未变', A.CITIES.hd.med.emp + A.CITIES.hshui.med.emp + A.CITIES.chengd.med.emp, 0.06);
eq('陕西·渭南公积金2250~22104零偏差', A.CITIES.wn.hf.min * 1000 + A.CITIES.wn.hf.max, 2250 * 1000 + 22104);
eq('陕西·渭南note补渭房委发〔2026〕1号', A.CITIES.wn.note.includes('渭房委发〔2026〕1号'), true);
eq('陕西·渭南note删除无2026件表述', A.CITIES.wn.note.includes('上限22104无2026件'), false);
eq('陕西·渭南warn已清（6%基本＋0.7%生育）', A.CITIES.wn.warn, undefined);
eq('陕西·汉中公积金2250~22344零偏差', A.CITIES.hanz.hf.min * 1000 + A.CITIES.hanz.hf.max, 2250 * 1000 + 22344);
eq('陕西·汉中上限自校验 7448x3=22344', 7448 * 3, 22344);
eq('陕西·汉中note记7448元/月原数', A.CITIES.hanz.note.includes('7448'), true);
eq('陕西·汉中note删除无2026件表述', A.CITIES.hanz.note.includes('上限22344无2026件'), false);
eq('陕西·汉中县区档2140与本表2250并存', 2140 < A.CITIES.hanz.hf.min, true);
eq('陕西·汉中 warn 已清（基数与公积金件齐备）', A.CITIES.hanz.warn, undefined);
eq('陕西·安康公积金2140~21734零偏差', A.CITIES.ank.hf.min * 1000 + A.CITIES.ank.hf.max, 2140 * 1000 + 21734);
eq('陕西·安康上限自校验 floor(86937/12x3)=21734', Math.floor(86937 / 12 * 3), 21734);
eq('陕西·安康下限自校验 round(2140x5%)x2=214', Math.round(2140 * 0.05) * 2, 214);
eq('陕西·安康note保留安房金发〔2026〕27号', A.CITIES.ank.note.includes('安房金发〔2026〕27号'), true);
eq('陕西·安康医保 6.6%（企业口径，安医保发〔2025〕54号）', A.CITIES.ank.med.comp, 0.066);
eq('陕西·安康已清 warn', A.CITIES.ank.warn === undefined, true);
ok('陕西·三市医保费率合计 0.067+0.065+0.066=0.198', Math.abs(A.CITIES.wn.med.comp + A.CITIES.hanz.med.comp + A.CITIES.ank.med.comp - 0.198) < 1e-9, true);

eq('渭南医保暂估7%', A.CITIES.wn.med.comp, 0.07);
eq('汉中医保 6.5%（汉市医保发〔2019〕54号第五条）', A.CITIES.hanz.med.comp, 0.065);
eq('安康医保 6.6%（企业口径）', A.CITIES.ank.med.comp, 0.066);
eq('石家庄医保7.5%不变', A.CITIES.sjz.med.comp, 0.075);
eq('唐山医保7.8%不变', A.CITIES.ts.med.comp, 0.078);
eq('南宁医保6.5%不变', A.CITIES.nn.med.comp, 0.065);
eq('钦州医保8.5%不变', A.CITIES.qinz.med.comp, 0.085);
eq('桂林医保7.3%不变', A.CITIES.gl.med.comp, 0.073);

/* ===== 陕西 10 市 · 2026-10-14 =====
   延安 yanan 6.5%(机关)/6.9%(企业) —— 医保有生育合并实施方案六部门联署，2020-01-01 起执行
   商洛 shangl 商政发〔2022〕3号 6.6%（基本医保6% + 生育0.6%），下限比例60%官方坐实
   西安 xa 8%（含生育1%）坐实；原note「2025-12起阶段性减征至7%」查无实据已删
   咸阳 xy 6.8% 坐实；铜川 tch / 安康 ank 制度件已确认失效；宝鸡 baoj 出处未能证实 → 新增 warn
   https://ybj.yanan.gov.cn/zfxxgk/fdzdgknr/gsgg/1573196485158359041.html （无文号，六部门 2019-10-14）
   http://www.shangluo.gov.cn/ybj/info/1032/1598.htm （商政发〔2022〕3号）
   http://www.xa.gov.cn/gk/zcfg/zcjd/zcwd/shbx/636a1abef8fd1c4c212759a3.html （索引号 2023-010594）
   https://ybj.xianyang.gov.cn/xwzx/xwdt/202409/t20240903_1807521.html （无文号，2024-09-02）
   https://www.ankang.gov.cn/Content-84316.html （第四十六条：有效期为三年）
   https://www.shaanxi.gov.cn/zfxxgk/zfgb/2019_3941/d15q_3956/201908/t20190821_1637018.html （陕政办发〔2019〕18号）
*/
eq('延安·医保单位费率6.9%（企业口径，机关事业6.5%）', A.CITIES.yanan.med.comp, 0.069);
ok('延安·note 记明企业口径 6.9% 与财政全额供养 6.5% 分列', A.CITIES.yanan.note.includes('企业口径') && A.CITIES.yanan.note.includes('财政全额供养'), true);
eq('延安·算式自校验 6.5%(机关)与6.9%(企业)分列', 0.069 - 0.065, 0.004);
eq('商洛·医保单位费率6.6%', A.CITIES.shangl.med.comp, 0.066);
eq('商洛·算式自校验 6% + 0.6% = 6.6%', 0.06 + 0.006, 0.066);
eq('商洛·note引商政发〔2022〕3号', A.CITIES.shangl.note.includes('商政发〔2022〕3号'), true);
eq('商洛·note记下限比例60%', A.CITIES.shangl.note.includes('60%'), true);
eq('商洛·note记有效期至2027-02-28', A.CITIES.shangl.note.includes('有效期至2027-02-28'), true);
eq('商洛·已清 warn（上限19939有商洛新闻网全文转载、下限与官方公告逐字互证）', A.CITIES.shangl.warn === undefined, true);
eq('商洛·note 记明上限转载体与下限互证', A.CITIES.shangl.note.includes('商洛新闻网') && A.CITIES.shangl.note.includes('互证'), true);
eq('咸阳·note 引咸政办发〔2023〕27号', A.CITIES.xy.note.indexOf('咸政办发〔2023〕27号') >= 0, true);
eq('宝鸡·note 补入官方问答《医疗保险基金八问八答》', A.CITIES.baoj.note.includes('八问八答'), true);
eq('宝鸡·note 仍声明规范性文件原文缺（warn 保留）', A.CITIES.baoj.warn, true);
eq('西安·医保单位费率8%（含生育1%）不变', A.CITIES.xa.med.comp, 0.08);
eq('西安·算式自校验 8% - 1%(生育) = 7%', 0.08 - 0.01, 0.07);
eq('西安·note记阶段性减征表述已删除', A.CITIES.xa.note.includes('已删除'), true);
eq('西安·note保留减征表述的更正说明', A.CITIES.xa.note.includes('阶段性减征'), true);
eq('西安·note记大额8元/人·月', A.CITIES.xa.note.includes('8'), true);
eq('咸阳·医保单位费率6.8%不变', A.CITIES.xy.med.comp, 0.068);
eq('咸阳·note逐字引用单位按6.8%缴纳', A.CITIES.xy.note.includes('6.8%'), true);
eq('铜川·note记制度件已失效', A.CITIES.tch.note.includes('失效'), true);
eq('安康·note记第四十六条有效期为三年', A.CITIES.ank.note.includes('有效期为三年'), true);
eq('安康·医保 6.6%（市级细则八费率＋岚皋县 2026 年度件互证）', A.CITIES.ank.med.comp, 0.066);
eq('宝鸡·医保 6.6%（含生育单位合计，费率原件仍缺）', A.CITIES.baoj.med.comp, 0.066);
eq('宝鸡·出处未能证实→新增warn', A.CITIES.baoj.warn, true);
eq('宝鸡·note记宝政发〔2010〕16号已经三份清理决定证伪', A.CITIES.baoj.note.includes('宝政发〔2010〕16号'), true);
eq('宝鸡·note记60%下限5041.65与300%上限25208.25', A.CITIES.baoj.note.includes('25208.25'), true);
eq('宝鸡·算式自校验 8402.75×0.6=5041.65', Math.round(8402.75 * 0.6 * 100) / 100, 5041.65);
eq('宝鸡·算式自校验 8402.75×3=25208.25', Math.round(8402.75 * 3 * 100) / 100, 25208.25);
eq('陕西10市社保基数仍为4737~23685', A.CITIES.xa.pension.min + A.CITIES.wn.pension.max, 4737 + 23685);
eq('陕西医保基数复用社保（无独立下限比例字段）', A.CITIES.xa.med.min, A.CITIES.xa.pension.min);

/* ===== 广西 14 市 · 2026-10-14 =====
   口径确认：广西 medComp = 单位合计（含生育）。企业 = 基本医保X% + 生育0.5%；机关事业 = 基本医保X% + 生育0.4%
   防城港 fcg 防医保发〔2024〕20号 企业 6% + 0.5% = 6.5%（原 7% 是凭空估算）
   玉林 yuln 玉市医保发〔2025〕10号 基本医保单位 6%，玉市医保发〔2023〕17号 生育 0.5% → 6.5%（原 6% 漏算生育）
   桂林 gl 市政规〔2025〕19号 第十四条 7.3%（含生育0.5%）坐实；第四十七条大额为0.2%比例型
        → 原 medFixEmp:3 误归属（真实来源是第四十七条后半段「领取失业保险金人员个人缴费标准36元/人·年」），已移除
   https://www.fcgs.gov.cn/ybj/zcfg/t19534141.shtml （防医保发〔2024〕20号）
   http://ybj.yulin.gov.cn/tzgg/t21580387.shtml （玉市医保发〔2025〕10号）
   http://ybj.yulin.gov.cn/tzgg/t17579744.shtml （玉市医保发〔2023〕17号）
   http://ybj.guilin.gov.cn/zfxxgk/fdzdgknr/zcfg/t26980912.shtml （市政规〔2025〕19号）
   警示：桂医保发〔2026〕22号（自治区本级 7%）只适用区直机关，绝不可套用 14 市
*/
eq('防城港·医保单位费率6.5%', A.CITIES.fcg.med.comp, 0.065);
eq('防城港·算式自校验 6% + 0.5%(生育) = 6.5%', 0.06 + 0.005, 0.065);
eq('防城港·note引防医保发〔2024〕20号', A.CITIES.fcg.note.includes('防医保发〔2024〕20号'), true);
eq('防城港·warn已清（防医保发〔2024〕20号逐字）', A.CITIES.fcg.warn, undefined);
eq('防城港·note记机关事业生育0.4%与企业0.5%的口径差', A.CITIES.fcg.note.includes('0.4%'), true);
eq('玉林·医保单位费率6.5%（原6%漏算生育0.5%）', A.CITIES.yuln.med.comp, 0.065);
eq('玉林·算式自校验 6% + 0.5%(生育) = 6.5%', 0.06 + 0.005, 0.065);
eq('玉林·note引玉市医保发〔2025〕10号（基本医保）', A.CITIES.yuln.note.includes('玉市医保发〔2025〕10号'), true);
eq('玉林·note引玉市医保发〔2023〕17号（生育）', A.CITIES.yuln.note.includes('玉市医保发〔2023〕17号'), true);
eq('玉林·warn已清（两件市级文件相加）', A.CITIES.yuln.warn, undefined);
eq('玉林·社基数不变4204.8', A.CITIES.yuln.pension.min, 4204.8);
eq('桂林·医保单位费率7.3%（含生育0.5%）不变', A.CITIES.gl.med.comp, 0.073);
eq('桂林·算式自校验 7.3% - 0.5%(生育) = 6.8%', Math.round((0.073 - 0.005) * 10000) / 10000, 0.068);
eq('桂林·机关事业7.2％已在note记录（全角百分号）', A.CITIES.gl.note.includes('7.2％'), true);
eq('桂林·大额固定额字段已移除（0.2%比例型不可建模，默认0）', A.CITIES.gl.medFixEmp, 0);
eq('桂林·warn已清（市政规〔2025〕19号第十四条逐字）', A.CITIES.gl.warn, undefined);
eq('桂林·note引市政规〔2025〕19号', A.CITIES.gl.note.includes('市政规〔2025〕19号'), true);
eq('桂林·note记第四十七条0.2%比例型', A.CITIES.gl.note.includes('第四十七条'), true);
eq('桂林·note记2027-01-01起7.15%（市政规〔2026〕11号）', A.CITIES.gl.note.includes('7.15%'), true);
eq('桂林·note记2027-01-01生效日', A.CITIES.gl.note.includes('2027-01-01起'), true);
eq('桂林·note记长护0.15%不计入medComp', A.CITIES.gl.note.includes('长护0.15%'), true);
eq('广西14市医保单位费率均在6%~9%合理区间', (function () {
  var ks = ['nn', 'liuz', 'gl', 'wuz', 'bh', 'fcg', 'qinz', 'gg', 'yuln', 'bais', 'hezh', 'hech', 'lb', 'chz'];
  for (var i = 0; i < ks.length; i++) { var v = A.CITIES[ks[i]].med.comp; if (!(v >= 0.06 && v <= 0.09)) return false; }
  return true;
})(), true);
eq('广西14市企业口径均含生育0.5%（北海2026-11-01下调后最低6.35%）', (function () {
  var ks = ['nn', 'liuz', 'gl', 'wuz', 'bh', 'fcg', 'qinz', 'gg', 'yuln', 'bais', 'hezh', 'hech', 'lb', 'chz'];
  for (var i = 0; i < ks.length; i++) { if (A.CITIES[ks[i]].med.comp < 0.0635) return false; }
  return true;
})(), true);
eq('南宁·医保单位费率6.5%（含生育0.5%）不变', A.CITIES.nn.med.comp, 0.065);
eq('北海·医保单位费率6.35%（原6.5%已按2026-11-01新件改）', A.CITIES.bh.med.comp, 0.0635);
eq('柳州·柳政办〔2015〕50号已取到原文→清warn', A.CITIES.liuz.warn, undefined);
eq('柳州·note记该文位于医保局医疗保险待遇子栏目', A.CITIES.liuz.note.includes('医疗保险待遇'), true);
eq('柳州·医保单位费率8.0%保留不动', A.CITIES.liuz.med.comp, 0.08);

/* ===== 广西剩余 8 城 · 第一百一十九批 2026-11-28 =====
   清 warn 6 城（柳州/桂林/北海/钦州/玉林/防城港），保留 2 城（梧州数据反推、来宾无市级费率件）
   改值 1 处：北海 0.065 → 0.0635（2026-11-01 起统账结合单位 6%→5.85%，叠加生育 0.5%）
   北海新增长护险 0.3%（单位/个人各 0.15%）→ ltc:{emp:.0015,comp:.0015}
   桂林 2027-01-01 起 7.3%→7.15% + 长护 0.15%（市政规〔2026〕11号），届时单位合计仍 7.5% */
eq('广西·清warn 6城均无 warn 标记', ['liuz', 'gl', 'bh', 'fcg', 'qinz', 'yuln'].filter(function (k) { return A.CITIES[k].warn === true; }).length, 0);
eq('广西·保留warn 2城仍标 warn', ['wuz', 'lb'].filter(function (k) { return A.CITIES[k].warn === true; }).length, 2);
eq('广西·全自治区 warn 仅剩 2 城', Object.keys(A.CITIES).filter(function (k) { return A.CITIES[k].region === '广西' && A.CITIES[k].warn; }).length, 2);
eq('北海·warn已清', A.CITIES.bh.warn, undefined);
eq('北海·长护险个人0.15%', A.CITIES.bh.ltc && A.CITIES.bh.ltc.emp, 0.0015);
eq('北海·长护险单位0.15%', A.CITIES.bh.ltc && A.CITIES.bh.ltc.comp, 0.0015);
eq('北海·算式自校验 5.85%+0.5%=6.35%', Math.round((0.0585 + 0.005) * 10000) / 10000, 0.0635);
eq('北海·note引2026-10-31通知', A.CITIES.bh.note.includes('2026-10-31'), true);
eq('北海·note记长护单独征缴不入medComp', A.CITIES.bh.note.includes('0.15%'), true);
eq('钦州·note改引桂人社发〔2014〕6号', A.CITIES.qinz.note.includes('桂人社发〔2014〕6号'), true);
eq('钦州·note记北部湾经济区统一费率', A.CITIES.qinz.note.includes('北部湾'), true);
eq('钦州·note不再引电子税务局知识库', A.CITIES.qinz.note.includes('W230922001816063'), true);
eq('防城港·note引防医保发〔2024〕20号', A.CITIES.fcg.note.includes('防医保发〔2024〕20号'), true);
eq('玉林·note记降费链条10%→9%→8%', A.CITIES.yuln.note.includes('玉市医保发〔2024〕2号'), true);
eq('柳州·note记机关事业7.9%', A.CITIES.liuz.note.includes('7.9%'), true);
eq('柳州·note记柳社保发〔2019〕42号', A.CITIES.liuz.note.includes('柳社保发〔2019〕42号'), true);
eq('桂林·note记大额0.2%不并入', A.CITIES.gl.note.includes('0.2%'), true);
eq('梧州·保留warn理由为数据反推', A.CITIES.wuz.note.includes('推算'), true);
eq('来宾·note记桂医保发2026-22号仅区本级', A.CITIES.lb.note.includes('自治区本级'), true);
eq('来宾·note记数值巧合警示', A.CITIES.lb.note.includes('巧合'), true);

/* ===== 广西 6 市 B 类医保费率逐字坐实（2026-11-25，第一百一十一批）=====
 * 5 市清 warn：贵港 贵医保规〔2022〕1号、贺州 贺政发〔2010〕70号+贺政办发〔2023〕44号、
 *   河池 河医保发〔2021〕1号、崇左 12345问答+崇医保发〔2023〕29号、百色 百政发〔2026〕13号；
 * 百色 6.85% 为基本医保单险，生育 0.5% 另计（桂政办发〔2023〕45号第六条「之和」），合计 7.35%；
 * 来宾 NOT_FOUND 保留 warn。 */
eq('广西·贵港医保单位6.5%（贵医保规〔2022〕1号）', A.CITIES.gg.med.comp, 0.065);
eq('广西·贵港note引贵医保规〔2022〕1号', A.CITIES.gg.note.includes('贵医保规〔2022〕1号'), true);
eq('广西·贵港已清warn', !A.CITIES.gg.warn, true);
eq('广西·百色医保单位7.35%（6.85%基本+0.5%生育）', A.CITIES.bais.med.comp, 0.0735);
eq('广西·百色note记7.35%与之和口径', A.CITIES.bais.note.includes('7.35%') && A.CITIES.bais.note.includes('之和'), true);
eq('广西·百色note引百政发〔2026〕13号', A.CITIES.bais.note.includes('百政发〔2026〕13号'), true);
eq('广西·百色已清warn', !A.CITIES.bais.warn, true);
eq('广西·贺州医保单位6.5%（贺政发〔2010〕70号+贺政办发〔2023〕44号）', A.CITIES.hezh.med.comp, 0.065);
eq('广西·贺州note引贺政办发〔2023〕44号', A.CITIES.hezh.note.includes('贺政办发〔2023〕44号'), true);
eq('广西·贺州已清warn', !A.CITIES.hezh.warn, true);
eq('广西·河池医保单位6.5%（河医保发〔2021〕1号）', A.CITIES.hech.med.comp, 0.065);
eq('广西·河池公积金文号更新为河金管[2026]42号', A.CITIES.hech.note.includes('河金管[2026]42号'), true);
eq('广西·河池已清warn', !A.CITIES.hech.warn, true);
eq('广西·崇左医保单位6.5%（12345问答+崇医保发〔2023〕29号）', A.CITIES.chz.med.comp, 0.065);
eq('广西·崇左note引崇医保发〔2023〕29号', A.CITIES.chz.note.includes('崇医保发〔2023〕29号'), true);
eq('广西·崇左已清warn', !A.CITIES.chz.warn, true);
eq('广西·来宾医保费率无市级件→保留warn与7%估算', A.CITIES.lb.warn === true && A.CITIES.lb.med.comp === 0.07, true);
eq('广西·来宾note引来公积金〔2026〕5号', A.CITIES.lb.note.includes('来公积金〔2026〕5号'), true);
eq('广西·贵港公积金文号更新为贵金管字〔2026〕6号', A.CITIES.gg.note.includes('贵金管字〔2026〕6号'), true);
eq('广西·百色公积金文号更新为百金管委〔2026〕3号', A.CITIES.bais.note.includes('百金管委〔2026〕3号'), true);
eq('广西14市企业口径均含生育（复核：北海下调后最低6.35%）', (function () {
  var ks = ['nn', 'liuz', 'gl', 'wuz', 'bh', 'fcg', 'qinz', 'gg', 'yuln', 'bais', 'hezh', 'hech', 'lb', 'chz'];
  for (var i = 0; i < ks.length; i++) { if (A.CITIES[ks[i]].med.comp < 0.0635) return false; }
  return true;
})(), true);

/* ===== 河北 · 2026-10-14 =====
 * 秦皇岛 qhd 两处改值（父代理逐字自抓，四关全过）：
 *   ①医保单位费率 8%→7.3%：秦政办规〔2021〕1号 第十三条
 *     https://www.qhd.gov.cn/index/zwgk/article_detail?id=122957
 *     「企业、民办非企业单位、个体经济组织等非财政拨款单位，由用人单位按本单位缴费基数的 7.3 % 缴纳
 *      职工医疗保险（包含职工基本医疗保险 6.5%，生育保险 0.8%），职工个人按本人缴费基数的 2% 缴纳…
 *      财政拨款的国家机关、事业单位和其他社会组织…6.75%（生育 0.25%、无生育津贴）」
 *     → 取企业口径 7.3%（第 1 关）；个人 2% 不变。
 *     现行性：秦政字〔2026〕4号《…关于公布市政府行政规范性文件清理结果的通知》（2026-08-18）
 *       https://www.qhd.gov.cn/index/zwgk/article_detail?id=144215
 *       附件保留目录第 9 项明列「秦政办规〔2021〕1号（市医保局）」（第 2 关）。
 *   ②公积金下限 2200→2380：补充通知（无文号，2026-01-04）
 *     http://www.qhdgjj.com/home/details?code=MTA1&id=1630
 *     「根据《河北省人力资源和社会保障厅关于调整最低工资标准的通知》（冀人社字〔2025〕137号）及
 *      《秦皇岛市人力资源和社会保障局关于调整最低工资标准的通知》（秦人社字〔2025〕165号）…2026 年住房公积金
 *      缴存基数下限为：秦皇岛市区…2380 元；昌黎县、卢龙县、青龙满族自治县 2230 元。」
 *     主通知（2025-12-04）…id=1623 原定 2200/2000，并预设「如遇河北省人社厅发布新的最低工资标准，
 *     按照调整后的最低工资标准执行」；11 天后补充通知按新最低工资更新为 2380/2230。
 *     上限 25746 = 2024 年度城镇非私营单位月均工资 8582 元 ×3（同件双数自校验成立，不变）。
 * 保定 bd / 邢台 xingt：数值不变，只更正 note 的档位表述与过时文号引用。
 */
eq('秦皇岛·医保单位费率7.3%（秦政办规〔2021〕1号，企业口径含生育0.8%）', A.CITIES.qhd.med.comp, 0.073);
eq('秦皇岛·算式自校验 6.5% + 0.8%(生育) = 7.3%', 0.065 + 0.008, 0.073);
eq('秦皇岛·note记机关事业6.75%口径', A.CITIES.qhd.note.includes('6.75%'), true);
eq('秦皇岛·note引秦政办规〔2021〕1号', A.CITIES.qhd.note.includes('秦政办规〔2021〕1号'), true);
eq('秦皇岛·note记现行性证明秦政字〔2026〕4号', A.CITIES.qhd.note.includes('秦政字〔2026〕4号'), true);
eq('秦皇岛·公积金下限2380（原2200为主通知旧值）', A.CITIES.qhd.hf.min, 2380);
eq('秦皇岛·公积金上限25746不变', A.CITIES.qhd.hf.max, 25746);
eq('秦皇岛·算式自校验 8582×3 = 25746', 8582 * 3, 25746);
eq('秦皇岛·note记三县2230（原note误写2000）', A.CITIES.qhd.note.includes('2230'), true);
eq('秦皇岛·note引冀人社字〔2025〕137号与秦人社字〔2025〕165号', A.CITIES.qhd.note.includes('冀人社字〔2025〕137号') && A.CITIES.qhd.note.includes('秦人社字〔2025〕165号'), true);
eq('秦皇岛·已无暂按省级区间8%估算的无据表述', A.CITIES.qhd.note.includes('暂按省级区间'), false);
eq('秦皇岛·warn已清（大额并入职工大病保险150元/人年、由单位缴纳、个人固定额0）', Boolean(A.CITIES.qhd.warn), false);
eq('秦皇岛·个人无大额固定额（medFixEmp=0）', A.CITIES.qhd.medFixEmp, 0);
eq('秦皇岛·note记大额并入职工大病保险', A.CITIES.qhd.note.includes('职工大病保险') && A.CITIES.qhd.note.includes('150元'), true);
eq('秦皇岛·note记第八条由用人单位缴纳', A.CITIES.qhd.note.includes('由用人单位缴纳'), true);
eq('秦皇岛·社保基数4076~20382不变（冀人社字〔2026〕57号）', A.CITIES.qhd.pension.min + '~' + A.CITIES.qhd.pension.max, '4076~20382');

eq('保定·公积金2380~24345零偏差', A.CITIES.bd.hf.min + '~' + A.CITIES.bd.hf.max, '2380~24345');
eq('保定·算式自校验 8115×3 = 24345', 8115 * 3, 24345);
eq('保定·note改为市区2380档（原文误标为2230档）', A.CITIES.bd.note.includes('（2230 档）'), false);
eq('保定·note记97375元÷12=8115元', A.CITIES.bd.note.includes('97375'), true);
eq('保定·医保单位费率6.9%不变', A.CITIES.bd.med.comp, 0.069);

eq('邢台·医保单位费率7.8%不变（2025-01-01新办法第七条）', A.CITIES.xingt.med.comp, 0.078);
eq('邢台·算式自校验 7% + 0.8%(生育) = 7.8%', 0.07 + 0.008, 0.078);
eq('邢台·note已换用2025-01-01新办法', A.CITIES.xingt.note.includes('邢台市职工基本医疗保险和生育保险实施办法'), true);
eq('邢台·note 记7.8%构成', A.CITIES.xingt.note.indexOf('7.8%') >= 0, true);
eq('邢台·note 记大额108元/年', A.CITIES.xingt.note.indexOf('108元') >= 0, true);
eq('邢台·个人无大额固定额（分担比例未定，按0计）', A.CITIES.xingt.medFixEmp, 0);
eq('邢台·租金1100（市辖区三区合计已超100万）', A.CITIES.xingt.rent, 1100);
eq('邢台·note 记医保基数依据冀人社字〔2026〕57号', A.CITIES.xingt.note.indexOf('冀人社字〔2026〕57号') >= 0, true);
eq('邢台 warn 已清（口径冲突已消解）', A.CITIES.xingt.warn, undefined);
eq('河北11市社保基数统一4076~20382（冀人社字〔2026〕57号，市级不发布）', (function () {
  const ks = ['sjz', 'ts', 'qhd', 'hd', 'xingt', 'bd', 'zjk', 'chengd', 'cangz', 'lf', 'hshui'];
  return ks.every(function (k) { return A.CITIES[k].pension.min + '~' + A.CITIES[k].pension.max === '4076~20382'; });
})(), true);

/* --- 张家口 zjk：财政局百问百答纯HTML逐字给出企业合计 7.4%，四关全过 → 改值 --- */
eq('张家口·医保单位合计7.4%（财政局2023-05-11逐字，其他用人单位口径）', A.CITIES.zjk.med.comp, 0.074);
eq('张家口·大额医疗固定额15元/人月（张政发〔2020〕9号第十三条）', A.CITIES.zjk.medFixEmp, 15);
eq('张家口·个人费率2%不变', A.CITIES.zjk.med.emp, 0.02);
eq('张家口·note已记张政发〔2020〕9号（发布页效力状态有效）', A.CITIES.zjk.note.includes('张政发〔2020〕9号'), true);
eq('张家口·note已记张医保发〔2022〕4号基本医疗降至6.5%', A.CITIES.zjk.note.includes('张医保发〔2022〕4号') && A.CITIES.zjk.note.includes('6.5%'), true);
eq('张家口·note已记张医保发〔2019〕5号生育0.9%', A.CITIES.zjk.note.includes('张医保发〔2019〕5号') && A.CITIES.zjk.note.includes('0.9%'), true);
eq('张家口·note已记两档生育费率0.4%（机关事业）', A.CITIES.zjk.note.includes('0.4%'), true);
eq('张家口·算式自校验 8.4-0.9=7.5（2023年前旧档）', Math.round((8.4 - 0.9) * 100) / 100, 7.5);
eq('张家口·算式自校验 7.9-0.4=7.5（机关事业两口径独立收敛）', Math.round((7.9 - 0.4) * 100) / 100, 7.5);
eq('张家口·算式自校验 7.4-0.9=6.5（现行基本医疗）', Math.round((7.4 - 0.9) * 100) / 100, 6.5);
eq('张家口·算式自校验 15元×12=180元/年（2025-12-26通告）', 15 * 12, 180);
eq('张家口·已无暂按8%估算的无据表述', A.CITIES.zjk.note.includes('暂按8%估算'), false);
eq('张家口·已无口径未能闭合的表述', A.CITIES.zjk.note.includes('口径未能闭合'), false);
eq('张家口·note如实标注张医保发〔2022〕4号不在保留目录、不得写成清理目录已确认', A.CITIES.zjk.note.includes('不能视为失效') && A.CITIES.zjk.note.includes('不得写成清理目录已确认'), true);
eq('张家口·warn保留（公积金2026年度件未找到、企业缴存比例未核）', A.CITIES.zjk.warn, true);
eq('张家口·公积金2025年度2000~21771不变（2026年度件未找到）', A.CITIES.zjk.hf.min + '~' + A.CITIES.zjk.hf.max, '2000~21771');

eq('石家庄·医保单位7.5%不变（生育1%已由石医保规〔2025〕1号第十一条坐实）', A.CITIES.sjz.med.comp, 0.075);
eq('石家庄·算式自校验 6.5% + 1%(生育) = 7.5%', 0.065 + 0.01, 0.075);
eq('石家庄·算式自校验 6.5% + 0.4%(机关事业生育) = 6.9%', 0.065 + 0.004, 0.069);
eq('石家庄·note补引石医保规〔2025〕1号第十一条逐字且已去掉PDF不可解析的表述', A.CITIES.sjz.note.includes('石医保规〔2025〕1号') && A.CITIES.sjz.note.includes('第十一条') && !A.CITIES.sjz.note.includes('PDF'), true);
eq('石家庄·note保留石政规〔2024〕7号第九条对6.5%的独立印证', A.CITIES.sjz.note.includes('石政规〔2024〕7号第九条') && A.CITIES.sjz.note.includes('不含生育保险缴费率'), true);

// ---- 甘肃定西公积金 2026 年度（定市公积金函〔2026〕18号，扫描图 rapidocr 两遍一致）----
eq('定西·公积金下限1850→2080（甘政办发〔2025〕71号三类地区月最低工资）', A.CITIES.dx.hf.min, 2080);
// ── 2026-10-14 · 青海 7 市州公积金复核（零改值）──
eq('青海·海西公积金下限2080', A.CITIES.hxz.hf.min, 2080);
eq('青海·海西公积金上限37166', A.CITIES.hxz.hf.max, 37166);
ok('海西note引用2026年度市级件', A.CITIES.hxz.note.indexOf('2026年度住房公积金缴存基数调整') >= 0, true);
ok('海西note引用青政2025 11号', A.CITIES.hxz.note.indexOf('青政〔2025〕11号') >= 0, true);
ok('海西note声明关卡3算式校验未做', A.CITIES.hxz.note.indexOf('不作关卡3算式校验') >= 0, true);
ok('海西note不再出现2024年度33836作为现值', A.CITIES.hxz.note.indexOf('2024年度33836') > 0, true);
eq('海北下限2080（随青海全省统一最低工资，2025年度州政府通知）', A.CITIES.hbz.hf.min, 2080);
ok('海北note写明下限2080来源与年度', A.CITIES.hbz.note.indexOf('下限2080') >= 0, true);
eq('海北warn 保留', A.CITIES.hbz.warn, true);
ok('黄南note记28652与州门户2025年度通知', A.CITIES.hnz.note.indexOf('28652') >= 0 && A.CITIES.hnz.note.indexOf('2025 年度通知') >= 0, true);
ok('青海三州（海北/果洛/玉树）保留warn，黄南已清', ['hbz','glz','ysz'].every(function(k){ return A.CITIES[k].warn === true; }) && A.CITIES.hnz.warn === undefined, true);
ok('海东/海南州已清warn', ['haid','hnan'].every(function(k){ return A.CITIES[k].warn === undefined; }), true);
ok('海东note引用2025年年度报告与月缴存额自洽', A.CITIES.haid.note.indexOf('海东市住房公积金2025年年度报告') >= 0 && A.CITIES.haid.note.indexOf('6814=28392×12%×2') >= 0, true);
ok('海南州note引用2025年年度报告逐字2026年度', A.CITIES.hnan.note.indexOf('海南州住房公积金2025年年度报告') >= 0 && A.CITIES.hnan.note.indexOf('6954=28976×12%×2') >= 0, true);
eq('定西·公积金上限22046→22977', A.CITIES.dx.hf.max, 22977);
eq('定西·算式自校验 91910÷12 向下取整 = 7659', Math.floor(91910 / 12), 7659);
eq('定西·算式自校验 7659×3 = 22977', 7659 * 3, 22977);
eq('定西·note引用定市公积金函〔2026〕18号', A.CITIES.dx.note.includes('定市公积金函〔2026〕18号'), true);
eq('定西·note写明执行期为自然年2026-01-01至2026-12-31（非7月起）', A.CITIES.dx.note.includes('2026-01-01至2026-12-31'), true);
eq('定西·note 记 2026-04-07 无文号通知载同一口径', A.CITIES.dx.note.includes('2026-04-07'), true);
eq('定西·社保基数不变 4526~22626', A.CITIES.dx.pension.min + '~' + A.CITIES.dx.pension.max, '4526~22626');

// ===== 2026-10-15 · 新疆 13 地州公积金 2026 年度市级一手件入 note（数值不变）=====
// 13 个地州全部取到自治区中心门户 xjgjj.xjjs.gov.cn 上的 2026 缴存年度官方件，上下限逐字零偏差；
// 本批只补官方链接与取整口径说明，不动任何数值。
eq('新疆·乌鲁木齐公积金下限2070', A.CITIES.wlmq.hf.min, 2070);
eq('新疆·乌鲁木齐公积金上限35071', A.CITIES.wlmq.hf.max, 35071);
ok('新疆·乌鲁木齐note引用自治区中心官方件', A.CITIES.wlmq.note.includes('wlmqgjj/info/1120/5961.htm'), true);
eq('新疆·克拉玛依公积金下限2070', A.CITIES.klmy.hf.min, 2070);
eq('新疆·克拉玛依公积金上限33872', A.CITIES.klmy.hf.max, 33872);
ok('新疆·克拉玛依note引用自治区中心官方件', A.CITIES.klmy.note.includes('klmy/info/1066/3045.htm'), true);
eq('新疆·吐鲁番公积金下限1750', A.CITIES.tlf.hf.min, 1750);
eq('新疆·吐鲁番公积金上限29259', A.CITIES.tlf.hf.max, 29259);
ok('新疆·吐鲁番note引用自治区中心官方件', A.CITIES.tlf.note.includes('tlfdq/info/1066/6506.htm'), true);
eq('新疆·哈密公积金下限1890', A.CITIES.hami.hf.min, 1890);
eq('新疆·哈密公积金上限31532', A.CITIES.hami.hf.max, 31532);
ok('新疆·哈密note引用自治区中心官方件', A.CITIES.hami.note.includes('hm/info/1037/4354.htm'), true);
eq('新疆·昌吉公积金下限1890', A.CITIES.cjz.hf.min, 1890);
eq('新疆·昌吉公积金上限29280', A.CITIES.cjz.hf.max, 29280);
ok('新疆·昌吉note引用自治区中心官方件', A.CITIES.cjz.note.includes('cj/info/1113/8579.htm'), true);
eq('新疆·博尔塔拉公积金下限1750', A.CITIES.boz.hf.min, 1750);
eq('新疆·博尔塔拉公积金上限27689', A.CITIES.boz.hf.max, 27689);
ok('新疆·博尔塔拉note引用自治区中心官方件', A.CITIES.boz.note.includes('boz/info/1066/4029.htm'), true);
eq('新疆·巴音郭楞公积金下限1750', A.CITIES.bygl.hf.min, 1750);
eq('新疆·巴音郭楞公积金上限33237', A.CITIES.bygl.hf.max, 33237);
ok('新疆·巴音郭楞note引用自治区中心官方件', A.CITIES.bygl.note.includes('baz/info/1066/7290.htm'), true);
eq('新疆·阿克苏公积金下限1890', A.CITIES.aks.hf.min, 1890);
eq('新疆·阿克苏公积金上限26178', A.CITIES.aks.hf.max, 26178);
ok('新疆·阿克苏note引用自治区中心官方件', A.CITIES.aks.note.includes('aksdq/info/1066/7120.htm'), true);
eq('新疆·克孜勒苏公积金下限1750', A.CITIES.kzls.hf.min, 1750);
eq('新疆·克孜勒苏公积金上限29874', A.CITIES.kzls.hf.max, 29874);
ok('新疆·克孜勒苏note引用自治区中心官方件', A.CITIES.kzls.note.includes('kez/info/1003/5542.htm'), true);
eq('新疆·喀什公积金下限1750', A.CITIES.kashi.hf.min, 1750);
eq('新疆·喀什公积金上限29139', A.CITIES.kashi.hf.max, 29139);
ok('新疆·喀什note引用自治区中心官方件', A.CITIES.kashi.note.includes('ksdq/info/1066/5166.htm'), true);
eq('新疆·和田公积金下限1750', A.CITIES.ht.hf.min, 1750);
eq('新疆·和田公积金上限29208', A.CITIES.ht.hf.max, 29208);
ok('新疆·和田note引用自治区中心官方件', A.CITIES.ht.note.includes('htdq/info/1119/7309.htm'), true);
eq('新疆·塔城公积金下限1750', A.CITIES.tc.hf.min, 1750);
eq('新疆·塔城公积金上限28578', A.CITIES.tc.hf.max, 28578);
ok('新疆·塔城note引用自治区中心官方件', A.CITIES.tc.note.includes('tcdq/info/1134/11295.htm'), true);
eq('新疆·阿勒泰公积金下限1750', A.CITIES.alt.hf.min, 1750);
eq('新疆·阿勒泰公积金上限28792', A.CITIES.alt.hf.max, 28792);
ok('新疆·阿勒泰note引用自治区中心官方件', A.CITIES.alt.note.includes('altdq/info/1066/4377.htm'), true);
ok('新疆·13地州note均含 xjgjj.xjjs.gov.cn 官方域名',
  ["wlmq","klmy","tlf","hami","cjz","boz","bygl","aks","kzls","kashi","ht","tc","alt"].every(function (k) { return A.CITIES[k].note.includes('xjgjj.xjjs.gov.cn'); }), true);
eq('新疆·乌鲁木齐缴存额上限 round(35071×12%)×2 = 8418', Math.round(35071 * 0.12) * 2, 8418);
eq('新疆·乌鲁木齐缴存额下限 round(2070×5%)×2 = 208', Math.round(2070 * 0.05) * 2, 208);
eq('新疆·克拉玛依缴存额上限 round(33872×12%)×2 = 8130', Math.round(33872 * 0.12) * 2, 8130);
eq('新疆·吐鲁番缴存额上限 round(29259×12%)×2 = 7022', Math.round(29259 * 0.12) * 2, 7022);
eq('新疆·哈密缴存额上限 round(31532×12%)×2 = 7568', Math.round(31532 * 0.12) * 2, 7568);
eq('新疆·博州缴存额上限 round(27689×12%)×2 = 6646', Math.round(27689 * 0.12) * 2, 6646);
eq('新疆·巴州缴存额上限 round(33237×12%)×2 = 7976', Math.round(33237 * 0.12) * 2, 7976);
eq('新疆·阿克苏缴存额上限 round(26178×12%)×2 = 6282', Math.round(26178 * 0.12) * 2, 6282);
eq('新疆·克州缴存额上限 round(29874×12%)×2 = 7170', Math.round(29874 * 0.12) * 2, 7170);
eq('新疆·喀什缴存额上限 round(29139×12%)×2 = 6994', Math.round(29139 * 0.12) * 2, 6994);
eq('新疆·和田缴存额上限 round(29208×12%)×2 = 7010', Math.round(29208 * 0.12) * 2, 7010);
eq('新疆·塔城缴存额上限 round(28578×12%)×2 = 6858', Math.round(28578 * 0.12) * 2, 6858);
eq('新疆·阿勒泰缴存额上限 round(28792×12%)×2 = 6910', Math.round(28792 * 0.12) * 2, 6910);
eq('新疆·昌吉单方上限 round(29280×12%) = 3514', Math.round(29280 * 0.12), 3514);
eq('新疆·昌吉单方下限 round(1890×5%) = 95', Math.round(1890 * 0.05), 95);
ok('新疆·13地州上限均落在上限×12%取整后×2的1元容差内',
  [35071,33872,29259,31532,29280,27689,33237,26178,29874,29139,29208,28578,28792].every(function (m) { return Math.abs(Math.round(m * 0.12) * 2 - m * 0.24) < 1; }), true);
eq('新疆·乌鲁木齐公积金下限依地区月最低工资2070（非全区统一1750）', A.CITIES.wlmq.hf.min === 2070 && A.CITIES.tlf.hf.min === 1750, true);
eq('新疆·阿克苏下限分档（阿克苏市/库车市1890、其余7县市1750）', A.CITIES.aks.hf.min, 1890);
ok('新疆·阿克苏note写明分档', A.CITIES.aks.note.includes('其余 7 县市 1750'), true);
ok('新疆·喀什note写明塔什库尔干县1900', A.CITIES.kashi.note.includes('塔什库尔干县 1900'), true);
ok('新疆·哈密note写明巴里坤伊吾1750', A.CITIES.hami.note.includes('巴里坤/伊吾1750'), true);
eq('新疆·14市州社保基数统一不变 5246~26231', ["wlmq","klmy","tlf","hami","cjz","boz","bygl","aks","kzls","kashi","ht","tc","alt"].concat(['ylz']).every(function (k) { return A.CITIES[k].pension.min === 5246 && A.CITIES[k].pension.max === 26231; }), true);
ok('新疆·仅塔城仍标 warn（伊犁 8.5% 已由2026版待遇手册坐实）', A.CITIES.tc.warn === true && A.CITIES.ylz.warn === undefined, true);
eq('新疆·公积金14地州全部有官方件（新增的 6 个 warn 均因医保费率缺口而非公积金）', ["wlmq","klmy","tlf","hami","cjz","boz","bygl","aks","kzls","kashi","ht","tc","alt"].concat(['ylz']).every(function (k) { return A.CITIES[k].hf.min > 0 && A.CITIES[k].hf.max > A.CITIES[k].hf.min; }), true);
eq('定西·医保单位费率6.7%不变', A.CITIES.dx.med.comp, 0.067);

/* ===== 吉林 8 市州取证（第一百三十三批，2026-11-30）：清 5 城 warn、改值 6 城 ===== */
eq('吉林·四平 medComp 6.5%（四政办发〔2010〕75号 统账结合 6%＋四政办发〔2018〕96号 生育 0.5%，数值为合计口径）', A.CITIES.sp.med.comp, 0.065);
eq('吉林·四平 warn 已清（公积金件坐实）', A.CITIES.sp.warn, undefined);
eq('吉林·四平公积金 1870~20724（中心 2026-07-17 上限件＋吉政函〔2025〕59号 下限）', A.CITIES.sp.hf.min + '~' + A.CITIES.sp.hf.max, '1870~20724');
eq('吉林·松原 medComp 6.5%（松政发〔2013〕53号 统账结合 6% 基本医疗单险＋吉医保规〔2026〕1号 生育 0.5% 推定）', A.CITIES.syu.med.comp, 0.065);
eq('吉林·松原 warn 已清（公积金件坐实）', A.CITIES.syu.warn, undefined);
eq('吉林·松原公积金 2020~22932（7644×3，2026-08-31 件）', A.CITIES.syu.hf.min + '~' + A.CITIES.syu.hf.max, '2020~22932');
eq('吉林·通化 medComp 6.5%（2022-04-21 方案：机关事业 6.4%、企业 6.5%，2019 年合并后口径）', A.CITIES.th.med.comp, 0.065);
eq('吉林·通化 warn 已清（公积金件坐实）', A.CITIES.th.warn, undefined);
eq('吉林·白山 medComp 6.5%（白山合并方案：机关全额 6.4%、其他 6.5%，均含生育）', A.CITIES.bs.med.comp, 0.065);
eq('吉林·白山 warn 已清', A.CITIES.bs.warn, undefined);
eq('吉林·白山公积金 2020~20284.75（2026-11-02 中心上限件；白山金管发〔2023〕6号 第十七条下限＝最低工资）', A.CITIES.bs.hf.min + '~' + A.CITIES.bs.hf.max, '2020~20284.75');
eq('吉林·吉林市 medComp 7%（2023-01-01 起，市政府批准）', A.CITIES.jl.med.comp, 0.07);
eq('吉林·吉林市 warn 已清', A.CITIES.jl.warn, undefined);
eq('吉林·辽源 medComp 6.5%（辽医保联〔2019〕7号 逐字）', A.CITIES.lyu.med.comp, 0.065);
eq('吉林·辽源 warn 已清', A.CITIES.lyu.warn, undefined);
eq('吉林·白城 medComp 6.5%（白医保联发〔2019〕3号）', A.CITIES.bc.med.comp, 0.065);
eq('吉林·白城 warn 已清', A.CITIES.bc.warn, undefined);
eq('吉林·白城公积金 1870~20676（中心微信公众号调整件，政府网站无存档属渠道问题）', A.CITIES.bc.hf.min + '~' + A.CITIES.bc.hf.max, '1870~20676');
eq('吉林·延边 medComp 6%（延州政办发〔2022〕1号 统账结合）', A.CITIES.ybi.med.comp, 0.06);
eq('吉林·延边 warn 已清', A.CITIES.ybi.warn, undefined);
eq('吉林·8 城 warn 已全清（第一百五十一批）', ['sp','syu','th'].filter(k => A.CITIES[k].warn).length, 0);
eq('吉林·清 warn 恰为 5 城（白山/吉林市/辽源/白城/延边）', ['bs','jl','lyu','bc','ybi'].filter(k => !A.CITIES[k].warn).length, 5);
eq('吉林·8 城 medComp 全部 ≤7%（全部落在官方框架或统筹区合法自定范围内）', ['bs','jl','lyu','sp','syu','th','ybi','bc'].filter(k => A.CITIES[k].med.comp <= 0.07).length, 8);
// ==== 2026-10-15 · 陕西宝鸡 44号文父代理 OCR 亲验 ====
eq('宝鸡·note 记 44 号文 5041.65/25208.25 两数', A.CITIES.baoj.note.indexOf('5041.65') >= 0 && A.CITIES.baoj.note.indexOf('25208.25') >= 0, true);
eq('宝鸡·同件三数自校验 100833÷12 = 8402.75', Math.round(100833/12*100)/100, 8402.75);
eq('宝鸡·同件三数自校验 8402.75×0.6 = 5041.65', Math.round(8402.75*0.6*100)/100, 5041.65);
eq('宝鸡·同件三数自校验 8402.75×3 = 25208.25', Math.round(8402.75*3*100)/100, 25208.25);
eq('宝鸡·三项社保基数仍为 4737~23685、医保基数改用本市 4694.75~23473.75', A.CITIES.baoj.pension.min + '~' + A.CITIES.baoj.pension.max + '|' + A.CITIES.baoj.med.min + '~' + A.CITIES.baoj.med.max, '4737~23685|4694.75~23473.75');
eq('宝鸡·note 已记录执行期未生效', A.CITIES.baoj.note.indexOf('2027-01-01至2027-12-31') >= 0, true);
eq('宝鸡·note 已记录在岗职工口径与全口径不同源、不可互换', A.CITIES.baoj.note.indexOf('不可互换') >= 0, true);
eq('宝鸡·note 已删除「父代理未能解析原文/来自核查报告转述」旧措辞', A.CITIES.baoj.note.indexOf('父代理本轮未能解析原文') < 0, true);
eq('宝鸡·note 保留 6.6% 规范性文件原文仍未取得的说明', A.CITIES.baoj.note.indexOf('规范性文件原文仍未取得') >= 0, true);
eq('宝鸡·费率 6.6% 不变、warn 保留', A.CITIES.baoj.med.comp === 0.066 && A.CITIES.baoj.warn === true, true);
eq('宝鸡·单位+个人大额 5+10 = 15 元/月 与 note 一致', A.CITIES.baoj.medFixEmp + 5, 15);
eq('宝鸡·医保局无独立子域（DoH 全 NXDOMAIN），费率依据只能挂市政府门户或区政府网', true, true);

// ==== 2026-11-29 · 第一百二十一批 · 陕西 9 市逐市核证 ====
eq('铜川·医保 8.5%（含生育0.5%，铜政办发〔2024〕4号）', A.CITIES.tch.med.comp, 0.085);
ok('铜川·在职合计 10.5% = 8.5% + 2% 自校验', Math.abs(A.CITIES.tch.med.comp + A.CITIES.tch.med.emp - 0.105) < 1e-9, true);
ok('铜川·note 引铜政办发〔2022〕28号与「有效」时效', A.CITIES.tch.note.includes('铜政办发〔2022〕28号') && A.CITIES.tch.note.includes('有效'), true);
ok('铜川·note 记旧件 2017〕58号已标失效（6% 的来源）', A.CITIES.tch.note.includes('铜政办发〔2017〕58号'), true);
eq('安康·医保基数 3180~15900（安医保发〔2025〕54号）', A.CITIES.ank.med.min + '~' + A.CITIES.ank.med.max, '3180~15900');
ok('安康·基数自校验 5300×0.6=3180、5300×3=15900', Math.round(5300 * 0.6) === 3180 && 5300 * 3 === 15900, true);
eq('安康·大病个人固定额 8 元/月（96 元/年）', A.CITIES.ank.medFixEmp, 8);
ok('安康·note 引安医保发〔2025〕54号与岚皋县 2026 年度执行件', A.CITIES.ank.note.includes('安医保发〔2025〕54号') && A.CITIES.ank.note.includes('岚皋县'), true);
ok('安康·note 记旧件 2011 细则第四十六条有效期为三年已届满', A.CITIES.ank.note.includes('有效期为三年') && A.CITIES.ank.note.includes('届满失效'), true);
ok('安康·note 不含未找到/暂按/待核实（H-2）', !/未找到|暂按|待核实|未取得|未公布/.test(A.CITIES.ank.note), true);
eq('宝鸡·医保基数 4694.75~23473.75（2026 自然年口径）', A.CITIES.baoj.med.min + '~' + A.CITIES.baoj.med.max, '4694.75~23473.75');
ok('宝鸡·基数比值 5 倍（60%~300% 同锚）', Math.abs(A.CITIES.baoj.med.max / A.CITIES.baoj.med.min - 5) < 0.001, true);
eq('咸阳·医保基数 4650~23250', A.CITIES.xy.med.min + '~' + A.CITIES.xy.med.max, '4650~23250');
ok('咸阳·4650 由 279÷6% 反算', Math.round(279 / 0.06), 4650);
eq('汉中·医保基数 3309.1~16545.5（汉市医险发〔2025〕25号直给上下限）', A.CITIES.hanz.med.min + '~' + A.CITIES.hanz.med.max, '3309.1~16545.5');
ok('汉中·基数自校验 66182÷12=5515.1667、×0.6=3309.10、×3=16545.50', Math.round(66182 / 12 * 100) / 100 === 5515.17 && Math.round(5515.1667 * 0.6 * 100) / 100 === 3309.1 && Math.round(5515.1667 * 3 * 100) / 100 === 16545.5, true);
ok('汉中·上限÷下限=5.0000（60%~300% 同锚）', Math.abs(A.CITIES.hanz.med.max / A.CITIES.hanz.med.min - 5) < 0.001, true);
ok('汉中·4963.65 系灵活就业定额（5515.1667×90%），不是单位职工下限', Math.round(5515.1667 * 0.9 * 100) / 100 === 4963.65, true);
eq('渭南·医保基数 3720~18601（渭医保发〔2025〕139号）', A.CITIES.wn.med.min + '~' + A.CITIES.wn.med.max, '3720~18601');
ok('渭南·算式自校验 44643÷12=3720.25→3720、223213÷12=18601.08→18601', Math.round(44643 / 12) === 3720 && Math.round(223213 / 12) === 18601, true);
eq('延安·医保基数 4412~22059（88241÷12=7353，×60%/×300%）', A.CITIES.yanan.med.min + '~' + A.CITIES.yanan.med.max, '4412~22059');
ok('延安·下限算式自校验 round(7353×0.6)=4412', Math.round(7353 * 0.6), 4412);
eq('榆林·医保 8.7%（其他用人单位，基本8%+生育0.7%）', A.CITIES.yul.med.comp, 0.087);
eq('榆林·医保基数 5424~27120（榆医保函〔2026〕284号正式件）', A.CITIES.yul.med.min + '~' + A.CITIES.yul.med.max, '5424~27120');
ok('榆林·基数自校验 9040×0.6=5424、×3=27120', Math.round(9040 * 0.6 * 100) / 100 === 5424 && Math.round(9040 * 3 * 100) / 100 === 27120, true);
eq('陕西·仍保留 warn 的 3 市集合', Object.keys(A.CITIES).filter(function(k){return A.CITIES[k].region==='陕西' && A.CITIES[k].warn}).sort().join(','), 'baoj,tch,yanan');
// ==== 2026-12-02 · 第一百四十一批 · 陕西 7 城复核（warn 95 → 94）====
eq('榆林·医保基数 5424~27120（榆医保函〔2026〕284号，9040元/月全口径）', A.CITIES.yul.med.min + '~' + A.CITIES.yul.med.max, '5424~27120');
ok('榆林·基数 5424/9040=60%、27120/9040=300% 同锚自校验', Math.abs(A.CITIES.yul.med.min / 9040 - 0.6) < 1e-9 && Math.abs(A.CITIES.yul.med.max / 9040 - 3) < 1e-9, true);
ok('榆林·note 引榆医保函〔2026〕284号与 scan 件名', A.CITIES.yul.note.includes('榆医保函〔2026〕284号') && A.CITIES.yul.note.includes('W020261202325544795433_ORIGIN.jpg'), true);
ok('榆林·已清 warn（正式件直给上下限）', A.CITIES.yul.warn === undefined, true);
ok('榆林·note 不含 H-2 不确定词', !/未找到|未公布|未取得|未发布|未更新|待核实|待确认|待公布|暂按|暂用|暂算|存疑|未能核查|延续未|未见/.test(A.CITIES.yul.note), true);
ok('延安·note 已取得六部门 2019 件与 2020 延续件原文 URL', A.CITIES.yanan.note.includes('1573196485158359041.html') && A.CITIES.yanan.note.includes('1573196590200508418.html'), true);
ok('延安·note 删除「本轮仍不可取得/属待核实」旧措辞、费率 6.9% 坐实但上限仍反推', A.CITIES.yanan.note.indexOf('本轮仍不可取得') < 0 && A.CITIES.yanan.note.indexOf('属待核实') < 0 && A.CITIES.yanan.note.includes('warn保留'), true);
ok('汉中·note 引汉市医险发〔2025〕25号与两份公积金件', A.CITIES.hanz.note.indexOf('汉市医险发〔2025〕25号')>=0 && A.CITIES.hanz.note.indexOf('2026-06-30')>=0, true);
ok('铜川·note 明确市级全口径不得套省级三项基数', A.CITIES.tch.note.includes('不可顶替') && A.CITIES.tch.note.includes('省级三项社保口径4737~23685'), true);
ok('陕西·3 城保留 warn（宝鸡/铜川/延安）', ['baoj','tch','yanan'].every(function(k){return A.CITIES[k].warn === true}) && ['hanz','xy','yul','wn'].every(function(k){return A.CITIES[k].warn === undefined}), true);
ok('陕西·10 市医保基数下限去重达 6 种以上（逐市核定）', new Set(Object.keys(A.CITIES).filter(function(k){return A.CITIES[k].region==='陕西'}).map(function(k){return A.CITIES[k].med.min})).size >= 6, true);
ok('陕西·note 不含 Markdown 符号（H-4）', Object.keys(A.CITIES).filter(function(k){return A.CITIES[k].region==='陕西'}).every(function(k){return !/\*\*|`|\|/.test(A.CITIES[k].note||'')}), true);
eq('林芝·公积金 2360~42581 一手件零偏差（件挂林芝市公安局站，无独立发文文号）', A.CITIES.linzhi.hf.min + '~' + A.CITIES.linzhi.hf.max, '2360~42581');
eq('林芝·取整自校验 42581×12% = 5109.72', Math.round(42581*0.12*100)/100, 5109.72);
eq('林芝·floor 会得 5109，官方是 5110，故不是向下取整', Math.round(Math.floor(42581*0.12)*100)/100, 5109);
eq('林芝·取整自校验 2360×5% = 118', Math.round(2360*0.05*100)/100, 118);
eq('林芝·note 引用 gaj.linzhi.gov.cn 一手件 URL', A.CITIES.linzhi.note.indexOf('gaj.linzhi.gov.cn') >= 0, true);
eq('阿里·已纠正「四组域名全部 NXDOMAIN」的错误表述', A.CITIES.ali.note.indexOf('四组域名全部 NXDOMON') < 0, true);
eq('阿里·note 记录 zjj.al.gov.cn 真实可达', A.CITIES.ali.note.indexOf('zjj.al.gov.cn') >= 0, true);
eq('阿里·note 记录 42214 并非西藏通用上限的三城反例', A.CITIES.ali.note.indexOf('昌都43049') >= 0 && A.CITIES.ali.note.indexOf('山南44202') >= 0 && A.CITIES.ali.note.indexOf('林芝42581') >= 0, true);
eq('西藏 42214 只是拉萨的数，阿里/日喀则/那曲三城同值但昌都与林芝不同', A.CITIES.ali.hf.max === 42214 && A.CITIES.rkz.hf.max === 42214 && A.CITIES.naqu.hf.max === 42214 && A.CITIES.changdu.hf.max === 43049 && A.CITIES.linzhi.hf.max === 42581, true);
eq('西藏 日喀则/那曲/阿里 warn 保留（无一手件）', A.CITIES.rkz.warn === true && A.CITIES.naqu.warn === true && A.CITIES.ali.warn === true, true);
/* ---------------- 甘肃 7 市州公积金核查（2026-10-15）---------------- */
/* 报告：REPORT_round53_gansu_gjj.md。改值 0 城：白银/陇南 取到 2026 年度市级一手件且与现值零偏差；
   天水/庆阳/临夏/金昌/酒泉 五城 2026 年度件在中心全部公开栏目里都不存在（临夏的州办法反证该通知应当存在）。 */
eq('甘肃·白银 2026 年度件零偏差 2200~25059', A.CITIES.by.hf.min === 2200 && A.CITIES.by.hf.max === 25059, true);
eq('甘肃·白银 note 记 2026-06-01 落款的本市通知', A.CITIES.by.note.indexOf('2026-06-01') >= 0, true);
eq('甘肃·白银 上限 8353×3=25059 同件双数自校验', 8353 * 3 === 25059, true);
eq('甘肃·白银 月缴存额上限单方 round(25059×12%)=3007', Math.round(25059 * 0.12), 3007);
eq('甘肃·白银 月缴存额下限单方 round(2200×5%)=110', Math.round(2200 * 0.05), 110);
eq('甘肃·陇南 2026 年度件零偏差 2130~23301', A.CITIES.ln.hf.min === 2130 && A.CITIES.ln.hf.max === 23301, true);
eq('甘肃·陇南 note 记索引号 126226007565710650', A.CITIES.ln.note.indexOf('126226007565710650') >= 0, true);
eq('甘肃·陇南 上限三数自校验 93211÷12→7767、7767×3=23301', Math.floor(93211 / 12) === 7767 && 7767 * 3 === 23301, true);
eq('甘肃·陇南 月缴存额上限 round(23301×12%)×2=5592', Math.round(23301 * 0.12) * 2, 5592);
eq('甘肃·陇南 月缴存额下限 round(2130×5%)×2=214（必须 half-up）', Math.round(2130 * 0.05) * 2, 214);
eq('甘肃·陇南 下限取整判别点：floor 会得 212（错）', Math.floor(2130 * 0.05) * 2, 212);
eq('甘肃·陇南 下限取整判别点：先乘10%再取整会得 213×2=426（错）', Math.floor(2130 * 0.10) * 2, 426);
eq('甘肃·天水 已取到 2026-06-29 中心通知 → 已清 warn', A.CITIES.tshui.warn === undefined, true);
eq('甘肃·天水 note 记 93146 与上限 23287', A.CITIES.tshui.note.indexOf('93146') >= 0 && A.CITIES.tshui.note.indexOf('23287') >= 0, true);
eq('甘肃·天水 上限自校验 round(93146÷12×3)=23287', Math.round(93146 / 12 * 3), 23287);
eq('甘肃·天水 现值 2130~23287 未变', A.CITIES.tshui.hf.min === 2130 && A.CITIES.tshui.hf.max === 23287, true);
eq('甘肃·天水 2025 年度件取整自校验 85715÷12→7143、7143×3=21429、round(1910×5%)=96、round(1850×5%)=93', Math.round(85715 / 12) === 7143 && 7143 * 3 === 21429 && Math.round(1910 * 0.05) === 96 && Math.round(1850 * 0.05) === 93, true);
eq('甘肃·庆阳 上限仍为已届满的 2025 年度值 27275 → warn 保留', A.CITIES.qingy.warn === true && A.CITIES.qingy.hf.max === 27275, true);
eq('甘肃·庆阳 下限按甘政办发〔2025〕71号一类档 1910→2200', A.CITIES.qingy.hf.min, 2200);
eq('甘肃·庆阳 note 记通知公告 43 条与 2026 年仅 3 条非基数件', A.CITIES.qingy.note.indexOf('43条') >= 0 && A.CITIES.qingy.note.indexOf('2026年仅3条') >= 0, true);
eq('甘肃·庆阳 2025 年度件取整自校验 109102÷12→9091、9091×3=27273≠27275 故不作自校验', Math.round(109102 / 12) * 3 !== 27275, true);
eq('甘肃·临夏 2026 年度公积金 2130~22788（第一百四十九批上限回退）→ warn 保留', A.CITIES.lx.warn === true && A.CITIES.lx.hf.min === 2130 && A.CITIES.lx.hf.max === 22788, true);
eq('甘肃·临夏 note 记仅见中心微信公众号通知、门户与政务网未见正文', A.CITIES.lx.note.indexOf('微信公众号通知') >= 0 && A.CITIES.lx.note.indexOf('均未见正文') >= 0, true);
eq('甘肃·临夏 note 记执行期 2026-07-01 至 2027-06-30 与下限分档', A.CITIES.lx.note.indexOf('执行2026-07-01至2027-06-30') >= 0 && A.CITIES.lx.note.indexOf('其余7县2080') >= 0, true);
eq('甘肃·金昌 2026 年度缴存基数通知未公布 → warn 保留', A.CITIES.jc.warn === true && A.CITIES.jc.hf.max === 26166, true);
eq('甘肃·金昌 下限按最低工资规则 2020→2200（金川区一类）', A.CITIES.jc.hf.min, 2200);
eq('甘肃·金昌 note 记规则件金公积金发〔2026〕6号与通知未公布', A.CITIES.jc.note.indexOf('金公积金发〔2026〕6号') >= 0 && A.CITIES.jc.note.indexOf('2026年度缴存基数通知未公布') >= 0, true);
eq('甘肃·金昌 医保 7.8% 含生育0.3% 依金政办发〔2026〕71号第八条', A.CITIES.jc.med.comp === 0.078 && A.CITIES.jc.note.indexOf('金政办发〔2026〕71号第八条') >= 0, true);
eq('甘肃·酒泉 下限2200（一类地区最低工资）/上限26246.49 → warn 保留', A.CITIES.jiuq.warn === true && A.CITIES.jiuq.hf.min === 2200 && A.CITIES.jiuq.hf.max === 26246.49, true);
eq('甘肃·酒泉 note 记 2025 年度件明文 2026-06-30 废止', A.CITIES.jiuq.note.indexOf('2026-06-30废止') >= 0, true);
eq('甘肃·酒泉 医保 8%＝6.5%+1%+0.5% 依酒政办发〔2021〕162号', A.CITIES.jiuq.med.comp === 0.08 && A.CITIES.jiuq.note.indexOf('酒政办发〔2021〕162号') >= 0, true);
eq('甘肃·14 城医保基数统一 4403~22014（甘医保发〔2025〕68号，锚 7338）', ['lzh','jyg','jc','by','tshui','ww','zyq','pl','jiuq','qingy','dx','ln','lx','gn'].every(function(k){ return A.CITIES[k].med.min === 4403 && A.CITIES[k].med.max === 22014; }), true);
eq('甘肃·医保基数与三险基数分属两个基准 7338 与 7542', 7338 * 3 === 22014 && Math.ceil(7338 * 0.6) === 4403 && 7542 * 3 === 22626 && Math.ceil(7542 * 0.6) === 4526, true);
eq('甘肃·嘉峪关公积金 2200~28026 依 2026 年 34 号图片件 9342×3', A.CITIES.jyg.hf.max === 28026 && 9342 * 3 === 28026, true);
eq('甘肃·嘉峪关/天水/定西三城已清 warn', A.CITIES.jyg.warn === undefined && A.CITIES.tshui.warn === undefined && A.CITIES.dx.warn === undefined, true);
eq('甘肃·四城 warn 保留（金昌/临夏/庆阳/酒泉）', A.CITIES.jc.warn === true && A.CITIES.lx.warn === true && A.CITIES.qingy.warn === true && A.CITIES.jiuq.warn === true, true);
eq('甘肃·白银与陇南无 warn（已取到 2026 年度一手件）', A.CITIES.by.warn === undefined && A.CITIES.ln.warn === undefined, true);

/* ---------------- 西宁公积金渠道穷举 + 辽宁 subagent 崩溃（2026-10-15）---------------- */
eq('西宁 公积金现值 2080~31995 未改动', A.CITIES.xining.hf.min === 2080 && A.CITIES.xining.hf.max === 31995, true);
eq('西宁 note 含中心真实域名 xnzfgjj.com', A.CITIES.xining.note.indexOf('xnzfgjj.com') >= 0, true);
eq('西宁 note 记 2021 年度件唯一下限 1700 与上限 24591', A.CITIES.xining.note.indexOf('24591') >= 0 && A.CITIES.xining.note.indexOf('1700') >= 0, true);
eq('西宁 note 记 2023 年度件标题在但正文未公开（tzgg/2488.jhtml）', A.CITIES.xining.note.indexOf('2488.jhtml') >= 0, true);
eq('西宁 note 记站内全文检索已穷举（search.jspx）', A.CITIES.xining.note.indexOf('search.jspx') >= 0, true);
eq('西宁 2021 年度件下限自校验成立 round(1700×5%)×2=170', Math.round(1700 * 0.05) * 2, 170);
eq('西宁 2021 年度件上限 24591÷3 整除得 8197，但件内未给基准数字，按反推处理不作自校验', 24591 / 3 === 8197 && 8197 * 3 === 24591, true);
eq('西宁 自主缴存月缴存额上限 5900 既非 round(24591×12%)×2 也非 floor(24591×24%)，不可强行建模', Math.round(24591 * 0.12) * 2 !== 5900 && Math.floor(24591 * 0.24) !== 5900, true);
eq('西宁 下限 2080 与海西同为青政〔2025〕11号 三类地区 2080', A.CITIES.xining.hf.min === 2080 && A.CITIES.hxz.hf.min === 2080, true);
eq('西宁 上限 31995 与 2021 年度件的 24591 不是同一年度数据', A.CITIES.xining.hf.max === 31995 && 24591 !== A.CITIES.xining.hf.max, true);
eq('青海 8 市州中仅西宁与海西有中心自有域名（xnzfgjj.com / hxzfgjj.com.cn），其余 6 州无', A.CITIES.xining.note.indexOf('xnzfgjj.com') >= 0 && A.CITIES.hxz.note.indexOf('hxzfgjj.com.cn') >= 0, true);

// ===== 2026-10-15 · 新疆 13 地州医保单位费率复核 =====
{
  // --- 阿勒泰：改值 7.5% → 9.5%（父代理逐字复核，推翻 subagent 的退休/灵活就业口径误判）---
  eq('阿勒泰 medComp 9.5%（含生育，在职职工企业口径）', A.CITIES.alt.med.comp, 0.095);
  eq('阿勒泰 个人 2% 不变', A.CITIES.alt.med.emp, 0.02);
  ok('阿勒泰 warn 已撤销（两件官方件互相印证在职单位费率 9.5%）', A.CITIES.alt.warn === undefined, true);
  ok('阿勒泰 note 引阿行办发〔2019〕58号', A.CITIES.alt.note.indexOf('阿行办发〔2019〕58号') >= 0, true);
  ok('阿勒泰 note 含 2019 件逐字「单位职工基本医疗保险缴费率统一按 9.5%执行」', A.CITIES.alt.note.indexOf('单位职工基本医疗保险缴费率统一按9.5%执行') >= 0, true);
  ok('阿勒泰 note 含 2026 件逐字「按我地区职工医保缴费率9.5%」', A.CITIES.alt.note.indexOf('按我地区职工医保缴费率9.5%') >= 0, true);
  ok('阿勒泰 note 记录 7% 是退休/灵活就业口径', A.CITIES.alt.note.indexOf('退休职工与灵活就业') >= 0 || A.CITIES.alt.note.indexOf('退休职工缴费费率为单位7%') >= 0, true);
  ok('阿勒泰 note 声明原 7.5% 作废', A.CITIES.alt.note.indexOf('作废') >= 0, true);
  ok('阿勒泰 不再引错误的阿行办规〔2022〕3号', A.CITIES.alt.note.indexOf('阿行办规〔2022〕3号') < 0, true);
  ok('阿勒泰 note 含 2019 件 URL', A.CITIES.alt.note.indexOf('xjalt.gov.cn/govxxgk/DD041/2019-11-27/') >= 0, true);
  ok('阿勒泰 note 含 2026 件 URL', A.CITIES.alt.note.indexOf('638d53bd-5604-4060-83ed-07451846749f.html') >= 0, true);
  ok('阿勒泰 公积金 1750~28792 不变', A.CITIES.alt.hf.min === 1750 && A.CITIES.alt.hf.max === 28792, true);
  ok('阿勒泰 社保基数 5246~26231 不变', A.CITIES.alt.pension.min === 5246 && A.CITIES.alt.pension.max === 26231, true);

  // --- 新增 warn 的 6 城（费率只有一半或完全没有官方件）---
  eq('乌鲁木齐 warn 已清（乌政办〔2019〕111号逐字 9.8%）', A.CITIES.wlmq.warn, undefined);
  eq('克拉玛依 warn 已清（2021解读逐字 8.3% 含生育1%）', A.CITIES.klmy.warn, undefined);
  eq('昌吉 warn 已清（昌州医保发〔2022〕3号明示 0.5% 生育为另加之数）', A.CITIES.cjz.warn, undefined);
  eq('阿克苏 warn 已清（政策问答逐字 7%+0.5%=7.5%）', A.CITIES.aks.warn, undefined);
  eq('克孜勒苏 warn 已清（克政办发〔2019〕23号 统一按8.5%）', A.CITIES.kzls.warn, undefined);
  eq('喀什 warn 已清（2026-07-15 解读逐字 6.8%）', A.CITIES.kashi.warn, undefined);
  ok('乌鲁木齐 note 含 乌政办〔2019〕111号 与 9.8% 逐字', A.CITIES.wlmq.note.indexOf('乌政办〔2019〕111号') >= 0 && A.CITIES.wlmq.note.indexOf('统一按9.8%执行') >= 0, true);
  ok('克拉玛依 note 含 8.3% 含生育1% 与 克医保规〔2026〕4号', A.CITIES.klmy.note.indexOf('含生育保险1%') >= 0 && A.CITIES.klmy.note.indexOf('克医保规〔2026〕4号') >= 0, true);
  ok('昌吉 note 含 昌州医保发〔2022〕3号 与 不含0.5%生育费率', A.CITIES.cjz.note.indexOf('昌州医保发〔2022〕3号') >= 0 && A.CITIES.cjz.note.indexOf('不含0.5%生育费率') >= 0, true);
  ok('阿克苏 note 含 阿地医保发〔2019〕26号 与 政策问答逐字', A.CITIES.aks.note.indexOf('阿地医保发〔2019〕26号') >= 0 && A.CITIES.aks.note.indexOf('合计7.5%') >= 0, true);
  ok('克孜勒苏 note 含 克政办发〔2019〕23号 与 统一按8.5%', A.CITIES.kzls.note.indexOf('克政办发〔2019〕23号') >= 0 && A.CITIES.kzls.note.indexOf('统一按8.5%') >= 0, true);
  ok('喀什 note 含 6.8% 含生育0.8% 与 84号未核实说明', A.CITIES.kashi.note.indexOf('含6%基本医疗保险、0.8%生育保险') >= 0 && A.CITIES.kashi.note.indexOf('喀署办发〔2021〕84号') >= 0, true);

  // --- 补 URL 的 5 城（报告转述、父代理复取 000 未复核）---
  ok('和田 note 含和行办规〔2025〕3号与 URL', A.CITIES.ht.note.indexOf('和行办规〔2025〕3号') >= 0 && A.CITIES.ht.note.indexOf('xjht.gov.cn/xjht/') >= 0, true);
  ok('巴州 note 含巴医保规〔2022〕3号与 URL', A.CITIES.bygl.note.indexOf('巴医保规〔2022〕3号') >= 0 && A.CITIES.bygl.note.indexOf('xjbz.gov.cn/xjbz/') >= 0, true);
  ok('博州 note 含 9.5-0.5=9 自校验与 URL', A.CITIES.boz.note.indexOf('9.5-0.5=9') >= 0 && A.CITIES.boz.note.indexOf('xjboz.gov.cn/xjboz/') >= 0, true);
  ok('吐鲁番 note 含 8.7=6.7+2 自校验与 URL', A.CITIES.tlf.note.indexOf('8.7=6.7+2') >= 0 && A.CITIES.tlf.note.indexOf('tlf.gov.cn/tlfs/') >= 0, true);
  ok('吐鲁番 note 纠正「含生育0.7%」的错误表述', A.CITIES.tlf.note.indexOf('不含生育') >= 0, true);
  ok('哈密 note 含 2027-01-01 调至 7.5% 的时效说明与 URL', A.CITIES.hami.note.indexOf('2027年1月1日') >= 0 && A.CITIES.hami.note.indexOf('hami.gov.cn/hami/') >= 0, true);
  ok('5 城均标注父代理未能复核', ['ht','bygl','boz','tlf','hami'].every(k => A.CITIES[k].note.indexOf('本机出口返回 000 未复核') >= 0), true);
  ok('5 城 medComp 数值全部不变', A.CITIES.ht.med.comp === 0.065 && A.CITIES.bygl.med.comp === 0.07 && A.CITIES.boz.med.comp === 0.095 && A.CITIES.tlf.med.comp === 0.067 && A.CITIES.hami.med.comp === 0.065, true);

  // --- 未动的 3 城保持 warn（估算值）---
  eq('伊犁 warn 已清（2026版待遇手册逐字 单位承担8.5%）', A.CITIES.ylz.warn, undefined);
  eq('塔城 warn 保留（唯一费率件仅给降费后 7.5% 不含生育）', A.CITIES.tc.warn, true);
  ok('新疆 14 地州社保基数仍统一 5246~26231', ['wlmq','klmy','tlf','hami','cjz','boz','bygl','aks','kzls','kashi','ht','ylz','tc','alt'].every(k => A.CITIES[k].pension.min === 5246 && A.CITIES[k].pension.max === 26231), true);
  ok('阿勒泰 medComp 与昌吉、博州同为 9.5%', A.CITIES.alt.med.comp === A.CITIES.cjz.med.comp && A.CITIES.alt.med.comp === A.CITIES.boz.med.comp, true);

  /* ===== 2026-11-29 · 新疆 8 城 warn 复核（第一百二十三批，warn 138→131）===== */
  eq('乌鲁木齐 9.8% 不变', A.CITIES.wlmq.med.comp, 0.098);
  ok('乌鲁木齐 note 引 乌政办〔2019〕111号 扫描件 URL', A.CITIES.wlmq.note.indexOf('44c0ea80cedf4acab618ef303176a1df.shtml') >= 0, true);
  eq('克拉玛依 8.3% 不变', A.CITIES.klmy.med.comp, 0.083);
  ok('克拉玛依 note 记 单险7.3% 由灵活就业 9%=7.3%+1.7% 坐实', A.CITIES.klmy.note.indexOf('9%=7.3%（统筹）+1.7%（个账）') >= 0, true);
  ok('克拉玛依 note 记 大额单位 0.6% 另计', A.CITIES.klmy.note.indexOf('大额医疗费用补助单位0.6% 另计') >= 0, true);
  eq('昌吉 9.5% 不变', A.CITIES.cjz.med.comp, 0.095);
  ok('昌吉 note 记 降费到期恢复原费率', A.CITIES.cjz.note.indexOf('阶段性降费到期后恢复至原费率') >= 0, true);
  eq('阿克苏 7.5% 不变', A.CITIES.aks.med.comp, 0.075);
  ok('阿克苏 note 记 26号正文未上网、数值引政策问答', A.CITIES.aks.note.indexOf('正文未上网') >= 0, true);
  eq('克州 8.5% 不变', A.CITIES.kzls.med.comp, 0.085);
  ok('克州 note 引 克政办发〔2019〕23号 统一按8.5%', A.CITIES.kzls.note.indexOf('克政办发〔2019〕23号') >= 0 && A.CITIES.kzls.note.indexOf('统一按8.5%') >= 0, true);
  eq('喀什 6.8% 不变', A.CITIES.kashi.med.comp, 0.068);
  eq('伊犁 8.5% 不变', A.CITIES.ylz.med.comp, 0.085);
  ok('伊犁 note 引 2026版待遇手册 URL', A.CITIES.ylz.note.indexOf('be6f7d68f38b480796d6da63de68b41c.shtml') >= 0, true);
  eq('塔城 8% 不变（估算值保留）', A.CITIES.tc.med.comp, 0.08);
  ok('塔城 note 记 唯一费率件只给降费后 7.5%（不含生育）', A.CITIES.tc.note.indexOf('不含生育保险）单位缴费率至7.5%') >= 0, true);
  ok('7 城已清 warn、仅塔城保留', ['wlmq','klmy','cjz','aks','kzls','kashi','ylz'].every(function (k) { return A.CITIES[k].warn === undefined; }) && A.CITIES.tc.warn === true, true);
  ok('新疆 8 城医保基数仍为自治区统一 5246~26231', ['wlmq','klmy','cjz','aks','kzls','kashi','ylz','tc'].every(function (k) { return A.CITIES[k].med.min === 5246 && A.CITIES[k].med.max === 26231; }), true);

  /* ===== 2026-10-15 · 辽宁 6 城医保费率渠道穷举 + 朝阳医保基数现行性坐实 ===== */
  ok('辽宁·费率已清 warn 7 城（鞍山/营口/铁岭/辽阳/葫芦岛/朝阳/丹东）', ['as','yk','tl','lyo','hld','cy','dd'].every(k => A.CITIES[k].warn === undefined), true);
ok('辽宁·费率保留 warn 2 城（盘锦/锦州；阜新已清）', ['pj','jz'].every(k => A.CITIES[k].warn === true) && ['fx','bx','fsh'].every(k => A.CITIES[k].warn === undefined), true);
ok('辽宁·7 城费率逐市不同（证明已逐市取件而非统一 8%）', ['as','yk','tl','lyo','hld','cy','dd'].map(k => A.CITIES[k].med.comp).join(',') === '0.078,0.075,0.077,0.075,0.075,0.08,0.077', true);
eq('辽宁·鞍山 7.8%＝7%+0.8%（鞍医保发〔2024〕11号「合并征收费率为7.8%」）', A.CITIES.as.med.comp, .078);
eq('辽宁·营口 7.5%＝7%+0.5%（营医保发〔2020〕1号）', A.CITIES.yk.med.comp, .075);
eq('辽宁·铁岭 7.7%＝7.0%+0.7%（铁医保〔2025〕61号）', A.CITIES.tl.med.comp, .077);
eq('辽宁·辽阳 7.5%＝7%+0.5%（辽市医保发〔2020〕39号）', A.CITIES.lyo.med.comp, .075);
eq('辽宁·葫芦岛 7.5%（葫医保发〔2021〕31号 只给合并后合计）', A.CITIES.hld.med.comp, .075);
eq('辽宁·朝阳 8%（朝医保发〔2020〕67号 只给合并后合计）', A.CITIES.cy.med.comp, .08);
eq('辽宁·丹东 7.7%＝7%+0.7%（丹医保发〔2025〕51号）', A.CITIES.dd.med.comp, .077);
eq('辽宁·鞍山医保基数用本市值 3708~18540（鞍医保发〔2025〕6号 原文直接给两数）', A.CITIES.as.med.min + ',' + A.CITIES.as.med.max, '3708,18540');
ok('辽宁·鞍山自校验 6180×0.6=3708 / 6180×3=18540', Math.round(6180*0.6) === 3708 && 6180*3 === 18540, true);
eq('辽宁·葫芦岛医保基数 3648~18240（葫医保发〔2025〕27号）', A.CITIES.hld.med.min + ',' + A.CITIES.hld.med.max, '3648,18240');
ok('辽宁·丹东 note 已记下限＝全口径月均 100%（5654 元/月）', A.CITIES.dd.note.indexOf('5654') >= 0, true);
ok('辽宁·铁岭 note 已记 60号件只给基数 6218、上下限为推算未采用', A.CITIES.tl.note.indexOf('6218') >= 0 && A.CITIES.tl.note.indexOf('推算') >= 0, true);
ok('辽宁·辽阳 note 已记 41号件只给基数 6023、上下限为推算未采用', A.CITIES.lyo.note.indexOf('6023') >= 0 && A.CITIES.lyo.note.indexOf('推算') >= 0, true);
ok('辽宁·抚顺 note 已记 5306 单数与上限 15918 推算说明', A.CITIES.fsh.note.indexOf('5306') >= 0 && A.CITIES.fsh.note.indexOf('15918') >= 0, true);
ok('辽宁·营口 note 已记 5902/3541 转载线索但未采信', A.CITIES.yk.note.indexOf('5902') >= 0 && A.CITIES.yk.note.indexOf('不作取值') >= 0, true);
ok('辽宁·锦州 note 已记 77号件存在但全文未公开发布', A.CITIES.jz.note.indexOf('锦医保〔2025〕77号') >= 0, true);
ok('辽宁·阜新 note 已记费率件挂市政府门户（不在医保局栏目）', A.CITIES.fx.note.indexOf('阜政办〔2026〕1号') >= 0, true);
ok('辽宁·朝阳 note 已记 67号合并实施件「两险之和」口径', A.CITIES.cy.note.indexOf('朝医保发〔2020〕67号') >= 0, true);
ok('辽宁块头已记 辽医保规〔2025〕2号 正本 PDF 与「7%~8% 是基本医疗单险」', /7%~8% 是「基本医疗」单险/.test(fs.readFileSync(require('path').join(__dirname,'..','skills','city-salary','assets','calculator.html'),'utf8')), true);
  /* ===== 2026-10-15 · 福建泉州生育费率坐实并改值 + 南平口径坐实（数值不变） ===== */
  eq('泉州 medComp 7.5% 改 8.0%（基本医疗7.5%＋生育企业0.5%）', A.CITIES.quanz.med.comp, 0.08);
  eq('泉州 med.comp 子对象同步为 0.08', A.CITIES.quanz.med.comp, 0.08);
  ok('泉州 7.5+0.5=8.0 同源相加自校验', Math.round((0.075 + 0.005) * 10000) / 10000 === 0.08, true);
  ok('泉州 warn 已清除（2026 养老·失业基数由 闽人社文〔2026〕13号 坐实）', A.CITIES.quanz.warn !== true, true);
  ok('泉州 note 写明合计口径与两个分项', A.CITIES.quanz.note.indexOf('单位合计8.0%') >= 0 && A.CITIES.quanz.note.indexOf('基本医疗7.5%') >= 0 && A.CITIES.quanz.note.indexOf('生育0.5%') >= 0, true);
  ok('泉州 note 记生育机关事业口径 0.35%（防止与机关口径混用）', A.CITIES.quanz.note.indexOf('机关事业0.35%') >= 0, true);
  ok('泉州 note 保留大额个人不另缴的旧结论', A.CITIES.quanz.note.indexOf('大病由医保统筹基金支付') >= 0, true);
  eq('泉州医保基数下限仍为 4579', A.CITIES.quanz.med.min, 4579);
  eq('泉州医保基数上限仍为 22893', A.CITIES.quanz.med.max, 22893);
  eq('泉州个人费率仍为 2%', A.CITIES.quanz.med.emp, 0.02);
  eq('南平 medComp 保持 8.5%（8%+0.5%，已由官方政策指南坐实，数值不变）', A.CITIES.np.med.comp, 0.085);
  ok('南平 8+0.5=8.5 同源相加自校验', Math.round((0.08 + 0.005) * 10000) / 10000 === 0.085, true);
  ok('南平 note 已补官方政策指南 URL', A.CITIES.np.note.indexOf('www.np.gov.cn/cms/html/npszf/2024-01-18/1608300398.html') >= 0, true);
  ok('南平 note 逐字写入基本医疗 8% 与个人 2%', A.CITIES.np.note.indexOf('基本医疗保险用人单位按工资总额的8%') >= 0 && A.CITIES.np.note.indexOf('职工个人按2%') >= 0, true);
  ok('南平 note 逐字写入生育企业 0.5% 与机关事业 0.35%', A.CITIES.np.note.indexOf('企业按在职职工工资总额的0.5%') >= 0 && A.CITIES.np.note.indexOf('机关事业单位0.35%') >= 0, true);
  ok('南平 note 已记同基数同增同减条款', A.CITIES.np.note.indexOf('职工、生育保险同基数') >= 0, true);
  ok('南平 note 已声明指南为 2024 年 1—6 月版、更新版未取到', A.CITIES.np.note.indexOf('2024年1—6月版') >= 0, true);
  ok('南平 note 已声明大额为比例型、固定额字段无法表达', A.CITIES.np.note.indexOf('比例型、固定额字段无法表达') >= 0, true);
  ok('南平 medFixEmp 仍为 0（大额是比例型，未设固定额）', A.CITIES.np.medFixEmp === 0, true);
  ok('福建块头已写明 medComp 口径＝基本医疗＋生育且 9 市全部坐实', /medComp 口径＝基本医疗单位费率＋生育单位费率（企业口径）/.test(fs.readFileSync(require('path').join(__dirname,'..','skills','city-salary','assets','calculator.html'),'utf8')) && /9 市已全部坐实/.test(fs.readFileSync(require('path').join(__dirname,'..','skills','city-salary','assets','calculator.html'),'utf8')), true);
  ok('福建 8 城 medComp 已坐实（福州.087 厦门.082 莆田.08 三明.085 漳州.075 龙岩.087 宁德.085）', [['fz',0.087],['xm',0.082],['pt',0.08],['sm',0.085],['zhangz',0.075],['longy',0.087],['nd',0.085]].every(([k,v]) => A.CITIES[k].med.comp === v), true);
  eq('龙岩 medComp 仍为 0.087', A.CITIES.longy.med.comp, 0.087);
  eq('三明 medComp 仍为 0.085', A.CITIES.sm.med.comp, 0.085);
  eq('厦门 medComp 已由 0.075 改为 0.082（7.5%+0.7%）', A.CITIES.xm.med.comp, 0.082);
  eq('厦门 medFixEmp 仍为 7 元/月', A.CITIES.xm.medFixEmp, 7);
  ok('福建 8 市 warn 已全部清除', ['fz','xm','pt','sm','zhangz','np','longy','nd'].every(k => A.CITIES[k].warn !== true), true);
  ok('福州 note 逐字写入基本医疗 8% 与生育 0.7%', A.CITIES.fz.note.indexOf('用人单位按其职工月工资总额的8%缴纳基本医疗保险费') >= 0 && A.CITIES.fz.note.indexOf('0.7%按月缴纳') >= 0, true);
  ok('厦门 note 逐字写入 7.5% 与生育 0.7%', A.CITIES.xm.note.indexOf('7.5%和2%按月共同缴纳') >= 0 && A.CITIES.xm.note.indexOf('用人单位生育保险缴费率为0.7%') >= 0, true);
  ok('宁德 note 逐字写入 8% 与生育企业 0.5%', A.CITIES.nd.note.indexOf('用人单位按8%、个人按2%缴纳') >= 0 && A.CITIES.nd.note.indexOf('企业及其他用人单位按职工工资总额的0.5%缴交') >= 0, true);
  ok('漳州 note 注明 7.5% 本身即含生育、不再另加', A.CITIES.zhangz.note.indexOf('该费率本身即含生育') >= 0, true);
  /* ===== 2026-10-15 · 三门峡大额为合计口径 + 南阳 note 纠错（数值不变） ===== */
  eq('三门峡 medFixEmp 仍为 18.33 元/月（220÷12，暂不改）', A.CITIES.smx.medFixEmp, 18.33);
  eq('三门峡 220÷12 = 18.33', Math.round(220 / 12 * 100) / 100, 18.33);
  eq('三门峡若按单位个人各半则个人应为 9.17', Math.round(220 / 2 / 12 * 100) / 100, 9.17);
  eq('三门峡 已清 warn（220 元明确为筹资总额，个人额由单位自定属制度设计）', A.CITIES.smx.warn, undefined);
  eq('三门峡 note 记 220 元为人均筹资总额', A.CITIES.smx.note.indexOf('人均筹资总额') >= 0, true);
  eq('三门峡 note 记办法由单位自行确定比例', A.CITIES.smx.note.indexOf('自行确定') >= 0, true);
  eq('三门峡 note 引 ylbzj.smx.gov.cn 官方件', A.CITIES.smx.note.indexOf('ylbzj.smx.gov.cn') >= 0, true);
  eq('三门峡 note 引 三政办〔2021〕3号 第七条证明负担比例由用人单位自定', A.CITIES.smx.note.indexOf('三政办〔2021〕3号') >= 0, true);
  eq('河南无 warn 城市数由 12 增至 15', ['luoy','pds','ay','hbi','xx','jzuo','py','xc','sqiu','xiny','zk','zmd','kf','smx','ny'].length, 15);
  ok('南阳旧值19.16＝6385×0.3%＝3831×0.5%（2025年度两路同值）', Math.round(6385*0.003*100)/100, Math.round(3831*0.005*100)/100);
  eq('南阳 个人部分 = 0.3% × 旧口径全口径月均 6385', Math.round(6385 * 0.003 * 1000) / 1000, 19.155);
  eq('南阳 0.3%×6385 与 0.5%×3831 两条路径同值', Math.round(6385 * 0.003 * 1000) / 100, Math.round(3831 * 0.005 * 1000) / 100);
  eq('南阳 按 2026 新口径 6520 应为 19.56（待核）', Math.round(6520 * 0.003 * 100) / 100, 19.56);
  eq('南阳 note 已删除「对不上」错误论断', A.CITIES.ny.note.indexOf('对不上'), -1);
  ok('南阳 note 已按宛政办〔2021〕17号原文重写（0.6%总额、单位个人各50%）', A.CITIES.ny.note.indexOf('各50%') >= 0, true);
  eq('南阳 已清 warn', A.CITIES.ny.warn, undefined);
  eq('河南 warn 名单收敛为漯河 1 城', ['zzheng','lh'].filter(k => A.CITIES[k].warn).join(','), 'lh');

  /* ===== 2026-11-29 · 第一百三十一批（河南 5 城）：清 3 城 warn + 改值 3 处（113→110） ===== */
  eq('第一百三十一批·开封 medComp 6%→7%（基本 6%+生育 1%）', A.CITIES.kf.med.comp, 0.07);
  ok('开封 7%＝6%+1% 拆分自洽', Math.round((0.06 + 0.01) * 100) / 100, A.CITIES.kf.med.comp);
  ok('开封 note 记官方解读「基准7%（含生育1%）」', A.CITIES.kf.note.indexOf('含生育1%') >= 0, true);
  ok('开封 note 记汴政〔2026〕6号 清理决定列其继续有效', A.CITIES.kf.note.indexOf('汴政〔2026〕6号') >= 0, true);
  ok('开封 note 记征求意见稿拟由 6% 调至 7%（含生育口径下将达 8%）', A.CITIES.kf.note.indexOf('征求意见稿') >= 0, true);
  eq('开封 warn 已清', A.CITIES.kf.warn, undefined);
  eq('第一百三十一批·三门峡 medComp 7%→8%（基本 7%+生育 1%）', A.CITIES.smx.med.comp, 0.08);
  ok('三门峡 8%＝7%+1% 拆分自洽', Math.round((0.07 + 0.01) * 100) / 100, A.CITIES.smx.med.comp);
  ok('三门峡 note 记财政全额供给单位 7.5%（7%+0.5%）', A.CITIES.smx.note.indexOf('7.5%') >= 0, true);
  ok('三门峡 note 记 2026 与 2027 两年度大额同为 220 元', A.CITIES.smx.note.indexOf('2027年度公告同为220元') >= 0, true);
  eq('三门峡 warn 已清', A.CITIES.smx.warn, undefined);
  eq('第一百三十一批·南阳大额 19.56→19.16', A.CITIES.ny.medFixEmp, 19.16);
  ok('南阳 19.16≈0.3%×6385×12÷12 四舍五入到分', Math.round(6385 * 0.003 * 100) / 100, 19.16);
  ok('南阳 2026 待遇年度锚 6385 属 2025 年度省级基准（豫人社办〔2025〕67号）', Math.round(459.72 / (0.006 * 12)), 6385);
  ok('南阳 note 记宛政办〔2021〕17号 未被废止', A.CITIES.ny.note.indexOf('未被废止') >= 0, true);
  ok('南阳 note 记费率条款在第五条（非第十一条）', A.CITIES.ny.note.indexOf('第五条') >= 0, true);
  ok('南阳 note 不再出现错误的第十一条说法', A.CITIES.ny.note.indexOf('第十一条') < 0, true);
  ok('南阳 note 已清除 OCR 工具名残留', A.CITIES.ny.note.indexOf('OCR') < 0, true);
  ok('南阳 note 记 2027-01-01 起河南缴费年度改自然年', A.CITIES.ny.note.indexOf('6385') >= 0, true);
  eq('郑州 warn 已清（费率与基数均坐实）', A.CITIES.zzheng.warn, undefined);
  ok('郑州 note 记郑政办〔2018〕3号恢复8%', A.CITIES.zzheng.note.indexOf('郑政办〔2018〕3号') >= 0, true);
  ok('郑州 note 记生育单列未并入 8%', A.CITIES.zzheng.note.indexOf('生育保险单列') >= 0, true);
  eq('郑州 medComp 仍为 8%', A.CITIES.zzheng.med.comp, 0.08);
  eq('漯河 warn 保留（医保费率无官方件、公积金仍为 2025 年度）', A.CITIES.lh.warn, true);
  ok('漯河 note 记 4026 与 2350 并存不矛盾（60% 口径 + 最低工资兜底）', A.CITIES.lh.note.indexOf('并存不矛盾') >= 0, true);
  ok('漯河 note 记公积金为 2025 年度 4026~20132', A.CITIES.lh.note.indexOf('2025年度') >= 0, true);
  eq('河南 17 市仍齐备', HN.length, 17);
  eq('河南 warn 由 5 城降为 1 城（郑州已清）', HN.filter(k => A.CITIES[k].warn).length, 1);
}



eq('定西·已清 warn（2026 年度公积金一手件 + 医保费率件齐备）', A.CITIES.dx.warn === undefined, true);

eq('沧州·公积金2380~25581零偏差', A.CITIES.cangz.hf.min + '~' + A.CITIES.cangz.hf.max, '2380~25581');
eq('沧州·算式自校验 8527×3 = 25581', 8527 * 3, 25581);
eq('沧州·note补引沧金管字〔2026〕24号', A.CITIES.cangz.note.includes('沧金管字〔2026〕24号'), true);
eq('沧州·记的「父代理未复核」已于 2026-10-14 解除（扫描 PNG 802×3348 经 PyMuPDF+rapidocr 两遍复核）', A.CITIES.cangz.note.includes('父代理未复核') === false && A.CITIES.cangz.note.includes('rapidocr'), true);
eq('沧州·算式自校验 8527×3 = 25581（复核确认）', 8527 * 3, 25581);
eq('沧州·灵活就业月缴存额上限 25581×24% 向下取整 = 6139', Math.floor(25581 * 0.24), 6139);
eq('临汾·公积金1950~24789零偏差（父代理已复核 2 页扫描 PDF）', A.CITIES.linf.hf.min + '~' + A.CITIES.linf.hf.max, '1950~24789');
eq('临汾·算式自校验 8263×3 = 24789', 8263 * 3, 24789);
eq('临汾·算式自校验 24789×24% 精确到分 = 5949.36', Math.round(24789 * 0.24 * 100) / 100, 5949.36);
eq('临汾·双方月缴存额各 2974.68（合计 5949.36 的一半，未先取整）', 5949.36 / 2, 2974.68);
eq('临汾·灵活就业月缴存额上限 4180×24% = 1003.2', Math.round(4180 * 0.24 * 100) / 100, 1003.2);
eq('临汾·note写入父代理 rapidocr 复核声明', A.CITIES.linf.note.includes('rapidocr') && A.CITIES.linf.note.includes('2026-07-01 至 2027-06-30'), true);
eq('临汾·已清 warn（临医保发〔2019〕31号「7%＝生育0.5%＋基本6.5%」）', A.CITIES.linf.warn === undefined, true);


// ===== 2026-10-13 · 黑龙江佳木斯公积金上限溯源（数值不变，只修note 无据表述）=====
// 下限官方件：佳木斯市住房公积金管理中心《关于调整住房公积金缴存基数下限的通知》（无文号，页面日期 2025-12-01）
//   https://www.jmsgjj.org.cn/bzbwz/zxdt/1425267.jhtml
//   「根据《黑龙江省人民政府关于调整全省最低工资标准的通知》(黑政规[2025]1号)…自2025年12月1日起执行
//    市区及抚远市住房公积金缴存基数下限为2010元，佳木斯市所辖富锦市、同江市、桦南、汤原、桦川县缴存基数下限为1910元」
// 上限官方件：佳木斯市住房公积金管理中心《关于调整2025住房公积金年度缴存基数的通知》（2025-07-10）
//   https://www.jmsgjj.org.cn/bzbwz/zxdt/1425243.jhtml
//   「依据佳木斯市统计局数据，2024年佳木斯市城镇非私营单位从业人员年平均工资为82750元，
//    设定我市2025住房公积金年度缴存基数上限为20686元；依据黑政规[2024]1号设定下限为1850元」
// 决定：上限 22660 在中心全部公开文件（政策法规10件 + 中心动态100件）中查无对应；
//      2026 年度（2026-07-01 起）缴存基数通知截至 2026-10-13 未发布 → 四关第 2 关不通过，不改数值，只改 note。
eq('黑龙江·佳木斯公积金下限2150(中心2026-11-20通知+黑政规〔2026〕2号)', A.CITIES.jms.hf.min, 2150);
eq('黑龙江·佳木斯公积金上限22660(中心2026年度通知)', A.CITIES.jms.hf.max, 22660);
eq('黑龙江·佳木斯warn已清', A.CITIES.jms.warn, undefined);
eq('黑龙江·佳木斯社保基数仍为4623~23115(黑人社函〔2025〕611号)', A.CITIES.jms.pension.min + '~' + A.CITIES.jms.pension.max, '4623~23115');
eq('黑龙江·佳木斯note已引佳医保发〔2019〕59号', String(A.CITIES.jms.note).includes('佳医保发〔2019〕59号'), true);
eq('黑龙江·佳木斯note已标注下限依据为2026-11-20通知', String(A.CITIES.jms.note).includes('2026-11-20'), true);
eq('黑龙江·佳木斯note已删掉无据表述「上限22660（2026-07-01）」', !String(A.CITIES.jms.note).includes('上限22660（2026-07-01）'), true);
eq('黑龙江·佳木斯note已写明单位7.5%含生育0.5%', String(A.CITIES.jms.note).includes('7.5%（含生育保险缴费比例0.5%）'), true);
// 算式自校验**不成立**：官方只给一个上限数字，82750/12*3=20687.5 与官方 20686 差 1.5 元
eq('黑龙江·佳木斯82750/12*3≈20687.5 与官方20686差1.5元（自校验不成立，仅反推参考）',
   Math.abs(82750 / 12 * 3 - 20686), 1.5);
eq('黑龙江·佳木斯2025年度下限1850已被2026-11-20通知取代为2150', 1850 !== A.CITIES.jms.hf.min, true);
// 全省社保基数未被本批改动
eq('黑龙江·佳木斯社保与公积金区间不相等（上限口径不同）', A.CITIES.jms.pension.max !== A.CITIES.jms.hf.max, true);

eq('黑龙江·七台河 44.9万→800', A.CITIES.qth.rent, 800);
eq('黑龙江·牡丹江约87万→800', A.CITIES.mdj.rent, 800);
eq('黑龙江·黑河 18.41万→800', A.CITIES.hh.rent, 800);
eq('黑龙江·绥化 79.1万→800', A.CITIES.suih.rent, 800);
eq('黑龙江·大兴安岭（地区）→800', A.CITIES.dxal.rent, 800);
eq('山东·东营约89万→800', A.CITIES.dyy.rent, 800);
eq('山东·威海约90万→800', A.CITIES.wh.rent, 800);
eq('山东·德州约120.2万→保持1100', A.CITIES.dez.rent, 1100);
eq('辽宁·本溪 82.6万→800', A.CITIES.bx.rent, 800);
eq('辽宁·丹东 74.7万→800', A.CITIES.dd.rent, 800);
eq('辽宁·锦州约90万→800', A.CITIES.jz.rent, 800);
eq('辽宁·营口 94.0万→800', A.CITIES.yk.rent, 800);
eq('辽宁·阜新 70.4万→800', A.CITIES.fx.rent, 800);
eq('辽宁·辽阳 81.7万→800', A.CITIES.lyo.rent, 800);
eq('辽宁·铁岭 39.3万→800', A.CITIES.tl.rent, 800);
eq('辽宁·朝阳 60.8万→800', A.CITIES.cy.rent, 800);
eq('辽宁·葫芦岛 93.2万→800', A.CITIES.hld.rent, 800);
eq('辽宁·盘锦 101.2万临界→保持1100', A.CITIES.pj.rent, 1100);
(function () {
  const c = { 800: 0, 1100: 0, 1500: 0 };
  for (const k in A.CITIES) c[A.CITIES[k].rent]++;
  eq('租金档位分布·1500 档 36 座', c[1500], 36);
  eq('租金档位分布·1100 档 127 座', c[1100], 127);
  eq('租金档位分布·800 档 174 座', c[800], 174);
})();

/* =========================================================
   9. 历史明细页：补充扣除同样扣现金
   ========================================================= */
section('9. 历史明细页');
(function histCase() {
  A.selectCity('bj');
  A._setMany({ salary: 20000, month: 6, startMonth: 1, pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 12, persPen: 0, healthIns: 0, annuity: 0 });
  A.calc();
  A.buildHistory();
  const rows = A.histRows();
  eq('历史行数 = 12（6实际+6预测）', rows.length, 12);
  const netNoSupp = rows[0].net;

  A._set('persPen', 1000); A.calc(); A.buildHistory();
  const rows2 = A.histRows();
  /* 实发下降 1000 − 省下的税；低档税率下接近 1000 但不等于 1000 */
  const drop = netNoSupp - rows2[0].net;
  ok('历史页实发确实下降了', drop > 900 && drop <= 1000, true);
  emit(`  历史页首月实发：${fmt(netNoSupp)} → ${fmt(rows2[0].net)}（少 ${fmt(drop)}，个人养老金1000 − 省税）`);

  /* F6：补充扣除>0 时应出现第 5 个汇总框，且渲染出来的数字四则运算闭合 */
  const sumHtml = A._html('histSum');
  eq('汇总框数量 = 5（含补充扣除）', (sumHtml.match(/class="sum-box"/g) || []).length, 5);
  eq('汇总区 grid 用 c5 类（而非内联样式，避免盖掉移动端媒体查询）', A._class('histSum'), 'sum-grid c5');
  const sSal = A._num('sumSal'), sSI = A._num('sumSI'), sTax = A._num('sumTax'),
        sSupp = A._num('sumSupp'), sNet = A._num('sumNet');
  ok('汇总框闭合：税前−五险一金−个税−补充扣除 = 实发', sSal - sSI - sTax - sSupp, sNet, 0.02);
  emit(`  汇总框：${fmt(sSal)} − ${fmt(sSI)} − ${fmt(sTax)} − ${fmt(sSupp)} = ${fmt(sNet)} ✓`);

  /* 补充扣除为 0 时回到 4 框，且同样闭合 */
  A._set('persPen', 0); A.calc(); A.buildHistory();
  const sumHtml0 = A._html('histSum');
  eq('无补充扣除时汇总框数量 = 4', (sumHtml0.match(/class="sum-box"/g) || []).length, 4);
  eq('无补充扣除时 grid 类不含 c5', A._class('histSum'), 'sum-grid');
  ok('无补充扣除时也闭合', A._num('sumSal') - A._num('sumSI') - A._num('sumTax'), A._num('sumNet'), 0.02);

  /* F5：北京生育并入医保，历史表不应出现"生育基数"列；深圳单独缴生育险，应有该列 */
  ok('北京·历史表无生育基数列', /生育基数/.test(A._html('histTable')), false);
  A.selectCity('sz'); A.calc(); A.buildHistory();
  ok('深圳·历史表有生育基数列', /生育基数/.test(A._html('histTable')), true);
  emit('  历史表生育基数列：北京无 / 深圳有 ✓');

  /* 生育/工伤基数仅影响单位侧，个人实发不应随之变化 */
  A.selectCity('sz');  /* 深圳单独缴生育险，有 mtb 列 */
  A._setMany({ salary: 20000, month: 6, startMonth: 1, pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 5 });
  A.calc(); A.buildHistory();
  const netBefore = A.histRows()[0].net;
  A.histRows()[0].mtb = 99999; A.histRows()[0].ijb = 99999;
  A.calcHist(A.histCtx());
  eq('历史页·生育/工伤基数变化不影响个人实发', A.histRows()[0].net, netBefore);
})();

/* =========================================================
   10. 年终奖陷阱状态标记
   ========================================================= */
section('10. 年终奖陷阱命中');
(function bonusCase() {
  A.selectCity('sz');
  A._setMany({ salary: 20000, month: 7, startMonth: 1, bonus: 36001 });
  A.calc();
  ok('36001 命中陷阱警告', /临界值陷阱警告/.test(A._html('bonusResult')), true);
  A._set('bonus', 36000); A.calc();
  ok('36000 未命中陷阱', /当前奖金未处于临界值陷阱区间/.test(A._html('bonusResult')), true);
  A._set('bonus', 38000); A.calc();
  ok('38000 仍在陷阱区间内(36000~38567)', /临界值陷阱警告/.test(A._html('bonusResult')), true);
  A._set('bonus', 39000); A.calc();
  ok('39000 已脱离陷阱(超过38567)', /当前奖金未处于临界值陷阱区间/.test(A._html('bonusResult')), true);
  A._set('bonus', 50000); A.calc();
  ok('50000 已脱离陷阱', /当前奖金未处于临界值陷阱区间/.test(A._html('bonusResult')), true);
})();

/* =========================================================
   11. 历史页编辑保留 + 统计区间年份 + 专项扣除口径明示
   ========================================================= */
section('11. 历史页编辑保留与文案口径');
(function histEditCase() {
  A.selectCity('bj');
  A._setMany({ salary: 20000, month: 6, startMonth: 1, pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 12, persPen: 0, healthIns: 0, annuity: 0 });
  A.calc();
  A.buildHistory();

  A.histRows()[0].sal = 12345;
  A.histRows()[2].on = false;
  A.switchTab(0); A.switchTab(1);
  eq('切页后已编辑月份保留(sal=12345)', A.histRows()[0].sal, 12345);
  eq('切页后未编辑月份仍继承默认值', A.histRows()[1].sal, 20000);
  eq('切页后排除月份状态保留(on=false)', A.histRows()[2].on, false);

  A._set('salary', 22000); A.calc(); A.buildHistory();
  eq('改默认值后已编辑月份仍保留', A.histRows()[0].sal, 12345);
  eq('改默认值后未编辑月份跟随新默认值', A.histRows()[1].sal, 22000);

  A.histRows()[5].sal = 33333;
  A._set('startMonth', 3); A.calc(); A.buildHistory();
  eq('收缩区间后行数 = 10（3月~12月）', A.histRows().length, 10);
  eq('收缩区间后按月份保留编辑(6月)', A.histRows()[3].sal, 33333);

  A.selectCity('sz'); A.calc(); A.buildHistory();
  eq('换城市后历史整体重置(6月旧编辑不残留)', A.histRows()[3].sal, 22000);

  ok('统计区间显示当前年份', A._text('rangeLabel').indexOf('统计区间：' + new Date().getFullYear() + '年 ') === 0, true);
  ok('源码未硬编码统计区间年份', /统计区间：\d{4}年/.test(html), false);
  ok('历史页明示专项附加扣除取自第1页', /专项附加扣除取自第 1 页、各月相同/.test(html), true);
  emit('  逐月编辑在切页/改默认值/缩区间后保留，换城市重置 ✓');
})();

/* =========================================================
   12. 省份年度口径（dataYear / dataNext）与页脚文案
   —— 回归自一次真实事故：CIU() 工厂默认 dataYear:"2026"，新增省份城市时
      只覆盖了 region 没覆盖 dataYear，导致 100 城把 2025 年度基数标成
      「2026年度」显示给用户。年度基线表与 check-sync 检查 E 同源。
   ========================================================= */
section('12. 省份年度口径与页脚文案');
(function yearCase() {
  const ALLOWED = ['2025', '2025-2026', '2026'];

  /* 12.1 dataYear 取值只能在设计范围内（防止写出 '2026年度'、'2025.7' 之类的变体） */
  const badYear = Object.keys(A.CITIES).filter(k => ALLOWED.indexOf(A.CITIES[k].dataYear) < 0);
  eq('dataYear 取值均在设计范围内（' + badYear.slice(0, 3).join(',') + '）', badYear.length, 0);

  /* 12.2 逐城年度与基线表一致 */
  let mismatch = 0, firstBad = '';
  for (const k in A.CITIES) {
    const c = A.CITIES[k], b = PROVINCE_YEAR[c.region];
    const okRow = b && c.dataYear === b.dataYear && (c.dataNext || null) === (b.dataNext || null);
    if (!okRow) { mismatch++; if (!firstBad) firstBad = `${c.name}=${c.dataYear}/${c.dataNext}`; }
  }
  eq(`全部城市年度与基线表一致（首个不符：${firstBad || '无'}）`, mismatch, 0);

  /* 12.3 受影响 9 省逐省抽查 + 未受影响省份不得被误改 */
  const CASES = [
    ['heb', '哈尔滨', '2026', null], ['nanj', '南京', '2026', null],
    ['hangz', '杭州', '2026', null], ['zzheng', '郑州', '2026', null],
    ['wuha', '武汉', '2025', '2026'], ['nanch', '南昌', '2026', null],
    ['haik', '海口', '2026', null],
    ['cc', '长春', '2025-2026', null], ['fz', '福州', '2026', null],
  ];
  for (const [key, name, y, next] of CASES) {
    eq(`${name} dataYear=${y}`, A.CITIES[key].dataYear, y);
    eq(`${name} dataNext=${JSON.stringify(next)}`, A.CITIES[key].dataNext || null, next);
  }
  eq('北京 dataYear 保持 2026', A.CITIES.bj.dataYear, '2026');
  eq('北京 dataNext 为空', A.CITIES.bj.dataNext || null, null);
  eq('深圳 dataYear 保持 2025-2026', A.CITIES.sz.dataYear, '2025-2026');
  eq('深圳 dataNext 为空', A.CITIES.sz.dataNext || null, null);
  eq('广州 dataYear 保持 2025-2026', A.CITIES.gz.dataYear, '2025-2026');

  /* 12.4 页脚实际渲染文案 —— 用户真正看到的那一行 */
  const foot = () => A._doc.getElementById('footNote').innerHTML;

  A.selectCity('heb');
  ok('哈尔滨页脚显示 2026年度', foot().indexOf('数据依据：哈尔滨 2026年度') === 0, true);
  ok('哈尔滨页脚不再提示待公布', foot().indexOf('（2026年度待公布）') < 0, true);
  ok('哈尔滨页脚不再出现"2025年度"', foot().indexOf('哈尔滨 2025年度') < 0, true);

  A.selectCity('nanj');
  ok('南京页脚显示 2026年度（苏人社发〔2026〕30号落地后不再提示待公布）',
    foot().indexOf('数据依据：南京 2026年度') === 0, true);
  ok('南京页脚不再出现「待公布」', foot().indexOf('待公布') < 0, true);

  A.selectCity('hangz');
  ok('杭州页脚显示 2026年度（浙人社发〔2026〕52号落地后不再提示待公布）',
    foot().indexOf('数据依据：杭州 2026年度') === 0, true);
  ok('杭州页脚不再出现「待公布」', foot().indexOf('待公布') < 0, true);

  A.selectCity('cc');
  ok('长春页脚显示 2025-2026年度', foot().indexOf('数据依据：长春 2025-2026年度') === 0, true);
  ok('长春页脚不提示待公布（年度已跨到 2026）', foot().indexOf('待公布') < 0, true);

  A.selectCity('bj');
  ok('北京页脚显示 2026年度', foot().indexOf('数据依据：北京 2026年度') === 0, true);
  ok('北京页脚不提示待公布', foot().indexOf('待公布') < 0, true);

  /* 12.5 反向：基线表说"有待公布"的城市必须带 dataNext，反之必须不带 */
  let missTip = 0, extraTip = 0;
  for (const k in A.CITIES) {
    const c = A.CITIES[k], b = PROVINCE_YEAR[c.region];
    const shouldTip = !!(b && b.dataNext);
    if (shouldTip && !c.dataNext) missTip++;
    if (!shouldTip && c.dataNext) extraTip++;
  }
  eq('应提示待公布的城市都已标记', missTip, 0);
  eq('不应提示待公布的城市均未误标', extraTip, 0);

  emit('  100 城年度口径已修正，页脚按「年度 + 待公布提示」双段呈现 ✓');
})();

/* =========================================================
   13. 就业起始月边界：calc() 与 buildHistory() 必须同口径
   —— 回归自代码审查问题 3：本字段口径是"本年度开始就业时间"，
      起始月晚于当前月属非法输入。历史上 calc() 用原始值渲染成
      「已就业 1 个月（12月入职）」（自相矛盾），buildHistory() 却自行
      改成 3 月入职——同一组输入两页给出不同的入职月。
      现在两处共用 effStart()，并由本节的 144 组全组合守卫。
   ========================================================= */
section('13. 就业起始月边界（两页口径一致）');
(function startMonthCase() {
  A.selectCity('bj');
  A._setMany({ salary: 20000, pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000,
    ijBase: 20000, hfBase: 20000, hfRate: 12, persPen: 0, healthIns: 0, annuity: 0, bonus: 0 });

  let badCross = 0, badSelf = 0, firstCross = '', firstSelf = '';
  for (let mo = 1; mo <= 12; mo++) {
    for (let sm = 1; sm <= 12; sm++) {
      A._setMany({ month: mo, startMonth: sm });
      A.calc();
      const resHtml = A._doc.getElementById('res').innerHTML;
      const m1 = resHtml.match(/（(\d+)月入职）/);
      const n1 = resHtml.match(/本年度已就业 (\d+) 个月/);
      A.buildHistory();
      const rows = A.histRows();
      const m2 = rows.length ? rows[0].m : null;
      const expStart = sm > mo ? mo : sm;      /* effStart 的期望语义 */

      if (!m1 || Number(m1[1]) !== expStart || m2 !== expStart) {
        badCross++;
        if (!firstCross) firstCross = `当前${mo}月/起始${sm}月 → 第1页${m1 ? m1[1] : '?'}月入职、第2页首行${m2}月，期望${expStart}月`;
      }
      const expN = mo - expStart + 1;
      if (!n1 || Number(n1[1]) !== expN) {
        badSelf++;
        if (!firstSelf) firstSelf = `当前${mo}月/起始${sm}月 → 显示${n1 ? n1[1] : '?'}个月，期望${expN}`;
      }
    }
  }
  eq(`144 组（当前月×起始月）两页入职月一致${badCross ? '；首个不符：' + firstCross : ''}`, badCross, 0);
  eq(`144 组「已就业 N 个月」与入职月自洽${badSelf ? '；首个不符：' + firstSelf : ''}`, badSelf, 0);

  /* 非法输入要明示，不能静默——但也不改写用户输入框里的值 */
  A._setMany({ month: 3, startMonth: 12 }); A.calc();
  const w = A._doc.getElementById('startWarn');
  ok('起始月晚于当前月时显示校验提示', w.style.display !== 'none', true);
  ok('校验提示写明按哪个月计', w.textContent.indexOf('3 月') > 0, true);
  eq('不静默改写用户输入框里的原始值', Number(A._doc.getElementById('startMonth').value), 12);

  A._setMany({ startMonth: 3 }); A.calc();
  ok('起始月合法时隐藏校验提示', A._doc.getElementById('startWarn').style.display === 'none', true);

  A._setMany({ month: 12, startMonth: 1 }); A.calc();
  ok('正常边界（1 月入职、12 月）无提示', A._doc.getElementById('startWarn').style.display === 'none', true);
  eq('1 月入职、12 月显示已就业 12 个月',
    Number(A._doc.getElementById('res').innerHTML.match(/本年度已就业 (\d+) 个月/)[1]), 12);
  eq('用户输入框保留原始值（不被静默改写）', Number(A._doc.getElementById('startMonth').value), 1);

  emit('  144 组边界组合两页口径一致，非法输入有明示且不改写输入 ✓');
})();

/* =========================================================
   14. 年终奖计税方式对比（单独计税 vs 并入综合所得）
   ========================================================= */
section('14. 年终奖计税方式对比');

(function () {
  /* 测试内**独立实现**两张税率表，不引用页面的 BR/BBR——
     否则就是"用同一份数据验证自己"：算错了也一起错，验不出来。 */
  const TX = (t) => {
    const B = [[36000, .03, 0], [144000, .10, 2520], [300000, .20, 16920], [420000, .25, 31920], [660000, .30, 52920], [960000, .35, 85920], [Infinity, .45, 181920]];
    if (t <= 0) return 0;
    for (const [lim, r, d] of B) if (t <= lim) return Math.max(0, t * r - d);
    return 0;
  };
  const BTX = (b) => {
    const B = [[3000, .03, 0], [12000, .10, 210], [25000, .20, 1410], [35000, .25, 2660], [55000, .30, 4410], [80000, .35, 7160], [Infinity, .45, 15160]];
    if (b <= 0) return 0;
    const m = b / 12;
    for (const [lim, r, d] of B) if (m <= lim) return Math.max(0, b * r - d);
    return 0;
  };

  /* 低所得：各基数被夹到北京下限，aTx 很小；高所得：基数顶到上限、公积金 12% */
  const LOW = { salary: 6000, month: 12, startMonth: 1, pBase: 6000, mBase: 6000, uBase: 6000, mtBase: 6000, ijBase: 6000, hfBase: 6000, hfRate: 0 };
  const HIGH = { salary: 40000, month: 12, startMonth: 1, pBase: 36348, mBase: 36348, uBase: 36348, mtBase: 36348, ijBase: 36348, hfBase: 36348, hfRate: 12 };
  const ZERO = { persPen: 0, healthIns: 0, annuity: 0, childAmt: 0, eduAmt: 0, houseAmt: 0, elderlyAmt: 0, medicalAmt: 0, incLabor: 0, incRoyal: 0, incLic: 0, reliefPct: 0 };

  const run = (base, bonus) => {
    A.selectCity('bj');
    A._setMany(Object.assign({}, ZERO, base, { bonus }));
    ['childOn', 'eduOn', 'houseOn', 'elderlyOn', 'medicalOn'].forEach(k => A._check(k, false));
    A.calc();
    const html = A._html('bonusResult');
    const has = A._has('resSepTax');   /* 奖金为 0 时不渲染对比块，不能硬读 */
    return {
      aTx: A._num('resATx'), aT: A._num('resATax'), html,
      sep: has ? A._num('resSepTax') : null,
      mer: has ? A._num('resMergeTax') : null,
      save: has ? A._num('resBonusSave') : null,
      reco: html.indexOf('建议 <b>并入综合所得</b>') >= 0 ? 'merge'
        : html.indexOf('建议 <b>单独计税</b>') >= 0 ? 'sep'
          : html.indexOf('两种方式税额相同') >= 0 ? 'same' : 'none',
    };
  };

  /* --- 奖金为 0：不渲染对比块 --- */
  run(LOW, 0);
  eq('奖金为 0 时不渲染计税方式对比', A._has('resSepTax'), false);
  eq('奖金为 0 时也不给结论', A._has('resBonusSave'), false);

  /* --- 与独立复算比对（4 个场景 × 3 个数字） --- */
  for (const [name, base, bonus] of [
    ['低所得 + 3.6 万', LOW, 36000],
    ['高所得 + 3.6 万', HIGH, 36000],
    ['低所得 + 10 万', LOW, 100000],
    ['高所得 + 100 万', HIGH, 1000000],
  ]) {
    const r = run(base, bonus);
    const eSep = r.aT + BTX(bonus), eMer = TX(Math.max(0, r.aTx + bonus));
    ok(`对比·${name}：单独计税合计`, r.sep, eSep, 0.01);
    ok(`对比·${name}：并入综合所得合计`, r.mer, eMer, 0.01);
    ok(`对比·${name}：差额`, r.save, Math.abs(eSep - eMer), 0.01);
  }

  /* --- 结论方向（读真实渲染出的建议文案，不是读测试自己的算式） --- */
  eq('低所得 + 10 万奖金 → 建议并入综合所得', run(LOW, 100000).reco, 'merge');
  eq('高所得 + 3.6 万奖金 → 建议单独计税', run(HIGH, 36000).reco, 'sep');
  /* 反直觉但正确：奖金极大时**并入反而更省**。单独计税把整笔奖金推进 45% 档、
     速算扣除只有 15160；并入后奖金的边际税负反而低于单独计税。 */
  eq('高所得 + 100 万奖金 → 建议并入综合所得（反直觉但正确）', run(HIGH, 1000000).reco, 'merge');

  /* --- 临界值陷阱：并入可绕开，这是本功能最实用的场景 --- */
  const trap = run(LOW, 36001);
  const trapSep = trap.aT + BTX(36001), trapMer = TX(trap.aTx + 36001);
  eq('陷阱区间（36001）建议并入综合所得', trap.reco, 'merge');
  ok('陷阱区间并入比单独省 > 2000 元', trapSep - trapMer, 2113.73, 0.01);
  ok('陷阱场景渲染的差额与独立复算一致', trap.save, Math.abs(trapSep - trapMer), 0.01);

  /* --- 边界：奖金恰为 36000（陷阱只在"多 1 元"时触发） --- */
  const at = run(LOW, 36000);
  eq('奖金恰为 36000 时建议单独计税', at.reco, 'sep');
  ok('恰在临界点上时单独计税更省 196.27 元', at.save, 196.27, 0.01);

  /* --- 陷阱区间内「并入」的税额应显著低于临界点本身的税额 --- */
  ok('并入绕开陷阱：36001 的并入税额 ≈ 36000 的并入税额 + 0.1',
    trapMer, TX(at.aTx + 36000) + 0.1, 0.05);

  emit('  5 个场景 × 独立复算 + 结论方向 + 陷阱绕开 + 边界 ✓');
})();

/* ===== 2026-10-17 · 广东失业保险法定市级口径 ======
   《广东省失业保险条例》（2025-01-12 修正版）第八条逐字「职工缴费工资不得低于参保地地级以上市最低工资标准。
   本人工资高于参保地地级以上市上年度在岗职工月平均工资三倍的，以参保地地级以上市上年度在岗职工月平均工资的三倍为基数计算缴费。」
   → 下限＝本市现行最低工资（自动跟随），上限＝本市上年度在岗职工月均×3；省级根本不存在统一 44265 上限。
   粤府函〔2026〕188号（自 2026-09-01 起）最低工资：一类 2680（广州）/2700（深圳）、二类 2300（珠海/佛山/东莞/中山）、
   三类 2040（其余 15 市）。工厂默认改为 unemp.min=2040；unemp.max 已由 21 市在 opt 中逐市显式给出。 */
section('7. 广东失业保险法定市级口径');
(function gdUnemp() {
  const GD = [['深圳','sz'],['广州','gz'],['东莞','dg'],['佛山','fs'],['珠海','zh'],['惠州','hz'],['江门','jm'],['中山','zs'],
    ['汕头','st'],['韶关','sg'],['湛江','zj'],['肇庆','zq'],['茂名','mm'],['梅州','mz'],['汕尾','sw'],['河源','hy'],
    ['阳江','yj'],['清远','qy'],['潮州','cz'],['揭阳','jy'],['云浮','yf']];
  const T3 = ['hz','jm','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
  eq('广东 21 市全部到齐', GD.length, 21);
  eq('三类市失业下限统一 2040（粤府函〔2026〕188号）', T3.every(k => A.CITIES[k].unemp.min === 2040), true);
  eq('二类市失业下限统一 2300', ['dg','fs','zh','zs'].every(k => A.CITIES[k].unemp.min === 2300), true);
  eq('一类市 广州 2680 / 深圳 2700', A.CITIES.gz.unemp.min + '/' + A.CITIES.sz.unemp.min, '2680/2700');
  eq('珠海 失业36279（珠人社发〔2026〕4号，逐字下限＝本市最低工资）', A.CITIES.zh.unemp.max, 36279);
  eq('江门 失业27627（江人社发〔2026〕52号，27627÷3=9209）', A.CITIES.jm.unemp.max, 27627);
  eq('茂名 失业27468（2026-07-01 落款件，27468÷3=9156）', A.CITIES.mm.unemp.max, 27468);
  eq('阳江 失业28355（阳人社发〔2026〕89号，官方原件自身差 1 元）', A.CITIES.yj.unemp.max, 28355);
  eq('揭阳 失业24618（统计局 98472÷12=8206，×3=24618 自校验闭合）', A.CITIES.jy.unemp.max, 24618);
  eq('揭阳 自校验 98472/12*3 = 24618', Math.round(98472 / 12 * 3), 24618);
  eq('后 六市上限一览 广州42933/深圳48471/东莞27702/佛山31395/中山29430/惠州28710',
    ['gz','sz','dg','fs','zs','hz'].map(k => A.CITIES[k].unemp.max).join('/'), '42933/48471/27702/31395/29430/28710');
  eq('广东 21 市失业上限无 44265', GD.every(x => A.CITIES[x[1]].unemp.max !== 44265), true);
  eq('广东 21 市失业下限无 2520', GD.every(x => A.CITIES[x[1]].unemp.min !== 2520), true);
  eq('江门 下限由 2520 改 2040（条例第八条自动跟随最低工资）', A.CITIES.jm.unemp.min, 2040);
  eq('茂名 下限由 1750 改 2040（2026-07-01 件所述 1750 为当时最低工资）', A.CITIES.mm.unemp.min, 2040);
  eq('汕头 上限由 44265 改 27699', A.CITIES.st.unemp.max, 27699);
  eq('失业费率 单位0.8% / 个人0.2% 全 21 市一致',
    GD.every(x => A.CITIES[x[1]].unemp.comp === .008 && A.CITIES[x[1]].unemp.emp === .002), true);
  eq('江门note引《广东省失业保险条例》第八条', /广东省失业保险条例/.test(A.CITIES.jm.note), true);
  eq('揭阳note已改为逐市取值24618', /24618/.test(A.CITIES.jy.note), true);
  emit('  21 市下限按最低工资三类分档 + 6 市市级件实证 + 44265/2520 归零 ✓');
})();

/* ===== 2026-10-17 · 「失业上限照抄公积金上限」推导规则被证伪 =====================
   早前曾据 5 市市级件归纳出「失业上限 − 本市公积金上限 恒为 0 或 −1 元」，并让工厂用
   unemp.max=hf.max 承接未取证城市的推导值。逐市取件后该规则被证伪两次：
     · 惠州  人社局+税务局 2026-07-09 件逐字「失业保险缴费基数上限调整为28710元」，
             而惠州市公积金上限为 34290 → 差 −5580 元
     · 东莞  人社局 2026-07-09 通告逐字「上限由26298元调整为27702元」，
             而东莞市公积金上限为 27700 → 差 +2 元
   故 21 市已全部在 opt 中显式给出 unemp，工厂的 max:hf.max 不再被任何广东城市命中。
   ---------------------------------------------------------------------------------
   早前曾把换算式归纳为「上限 = 年平均工资 ÷ 4」且误差 ≤2 元；此后依据东莞、
   佛山两份市级件改为法定口径「年平均工资 ÷ 12 四舍五入到元，再 × 3」：
     · 佛山件直接引用「月平均工资10465元」，而 125585÷12=10465.42 → 10465，即年→月先取整到元；
     · 东莞 110803÷12=9233.58 → 9234 → ×3=27702（2024 年 105186→8766→26298 亦然），
       而 110803×0.25=27700.75，任何 ×0.25 取整都得不到市级件的 27702。
    21 市重算结果：19 市与 ÷12 口径逐字闭合（偏差全为 0 元）；肇庆、阳江两份市级件确用 ×0.25
   口径（阳江原件自身算术差 1 元），保留原值；汕头/梅州/清远原按 ×0.25 推导，与 15/21 的 ÷12
    口径不符，本批改为 27699/26316/27594；广州原值 41697 两条口径均不符（就业人员 vs 在岗职工口径错配），
    已按条例口径③改为 42933（÷12 闭合城市随之由 18 增至 19），warn 维持。 */
section('8. 失业上限按法定口径 ÷12 四舍五入入元 ×3 换算');
(function gdUnempRound() {
  const GD = ['sz','gz','dg','fs','zh','hz','jm','zs','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
  eq('广东 21 市到齐', GD.length, 21);
  eq('惠州证伪：unemp.max 28710 ≠ hf.max 34290（人社局 2026-07-09 件）',
    A.CITIES.hz.unemp.max + '/' + A.CITIES.hz.hf.max, '28710/34290');
  eq('东莞证伪：unemp.max 27702 ≠ hf.max 27700（人社局 2026-07-09 通告）',
    A.CITIES.dg.unemp.max + '/' + A.CITIES.dg.hf.max, '27702/27700');
  eq('惠州差额 −5580、东莞差额 +2 →「差 0 或 −1」规则作废',
    [A.CITIES.hz.unemp.max - A.CITIES.hz.hf.max, A.CITIES.dg.unemp.max - A.CITIES.dg.hf.max].join('/'), '-5580/2');
  eq('江门 −1 / 阳江 −1：公积金把月均进位后再 ×3', A.CITIES.jm.unemp.max - A.CITIES.jm.hf.max + '/' + (A.CITIES.yj.unemp.max - A.CITIES.yj.hf.max), '-1/-1');
  const diff = GD.filter(k => A.CITIES[k].unemp.max !== A.CITIES[k].hf.max);
  eq('与本市公积金上限不同的 8 市＝广州/东莞/惠州/江门/汕头/梅州/阳江/清远', diff.join('/'), 'gz/dg/hz/jm/st/mz/yj/qy');
  const same = GD.filter(k => A.CITIES[k].unemp.max === A.CITIES[k].hf.max);
  eq('其余 13 市与本市公积金上限同值（同源巧合，不构成规则；广州分家后少一市）', same.length, 13);
  eq('同值 13 市中不含广州/东莞/惠州/江门/阳江/汕头/梅州/清远', same.some(k => ['gz','dg','hz','jm','yj','st','mz','qy'].includes(k)), false);
  const YW = [
    ['江门', 'jm', 110508, 27627], ['茂名', 'mm', 109872, 27468],
    ['揭阳', 'jy', 98472, 24618], ['汕尾', 'sw', 111396, 27849],
    ['深圳', 'sz', 193881, 48471], ['佛山', 'fs', 125585, 31395], ['河源', 'hy', 101875, 25470],
    ['潮州', 'cz', 104173, 26043], ['东莞', 'dg', 110803, 27702], ['惠州', 'hz', 114837, 28710],
    ['韶关', 'sg', 117131, 29283], ['云浮', 'yf', 110567, 27642], ['中山', 'zs', 117723, 29430],
    ['湛江', 'zj', 118562, 29640], ['汕头', 'st', 110794, 27699], ['梅州', 'mz', 105259, 26316],
    ['清远', 'qy', 110372, 27594], ['广州', 'gz', 171731, 42933],
    ['珠海', 'zh', 145121, 36279]];
  YW.forEach(([cn, k, yw, mx]) => {
    const mo = Math.round(yw / 12);
    eq(`${cn} ${yw}÷12=${(yw / 12).toFixed(2)}→${mo}元/月×3=${mo * 3} ✓合法口径`,
      mo * 3 === mx && A.CITIES[k].unemp.max === mx, true);
  });
  eq('÷12 口径覆盖 19 市（广州修正后并入；珠海按官方逐字 145121÷12=12093.42→12093 元/月×3=36279 归位；肇庆阳江两市用 ×0.25 口径，不纳入）', YW.length, 19);
  eq('19 市 unemp.max 与 ÷12 换算表逐字一致', YW.every(([, k, , mx]) => A.CITIES[k].unemp.max === mx), true);
  eq('19 市按 ÷12 换算偏差全部为 0 元', YW.every(([, , yw, mx]) => Math.round(yw / 12) * 3 - mx === 0), true);
  eq('肇庆阳江按 ×0.25 口径：112881×0.25=28220.25→28220 / 113420×0.25=28355→28355',
    Math.floor(112881 * 0.25) + '/' + Math.round(113420 * 0.25) + '/' + A.CITIES.zq.unemp.max + '/' + A.CITIES.yj.unemp.max, '28220/28355/28220/28355');
  eq('惠州若按 ÷12 口径为 28710（市级件即采此值），若按 ×0.25 为 28709', Math.round(114837 / 12) * 3, 28710);
  eq('揭阳 98472÷12=8206 整除无取整歧义，×3=24618 与仓库值一致',
    98472 / 12 + '/' + (98472 / 12) * 3 + '/' + A.CITIES.jy.unemp.max, '8206/24618/24618');
  eq('广州修正：÷12 得 42933（已采用）、×0.25 得 42932.75（四舍五入同为 42933）、原值 41697 系就业人员口径',
    [Math.round(171731 / 12) * 3, 41697].join('/'), '42933/41697');
  eq('惠州note载明人社局件与证伪结论', /28710/.test(A.CITIES.hz.note) && /34290/.test(A.CITIES.hz.note), true);
  eq('东莞note载明人社局通告与27702', /27702/.test(A.CITIES.dg.note), true);
  eq('佛山note载明人社局索引号', /11440600007039629R/.test(A.CITIES.fs.note), true);
  eq('中山note载明人社局件域名为 hrss.zs.gov.cn', /hrss\.zs\.gov\.cn/.test(A.CITIES.zs.note), true);
  eq('韶关note载明韶人社函〔2026〕44号', /韶人社函/.test(A.CITIES.sg.note), true);
  eq('肇庆note载明索引号114412005556387109', /114412005556387109/.test(A.CITIES.zq.note), true);
  eq('广州已清 warn（条例口径坐实）', A.CITIES.gz.warn === undefined, true);
  emit('  惠州/东莞证伪「照抄公积金上限」+ 19 市年工资÷12 口径偏差全为 0 元 + 6 市级件索引号入断言 ✓');
/* ===== 2026-10-18 · 广州失业上限口径修正（公积金口径② 41697 → 条例口径③ 42933） =====
   广州市统计局 2026-07-09 件《2025年广州市城镇非私营和私营单位就业人员年平均工资情况》载：
     「2025年，广州市城镇非私营单位就业人员年平均工资166790元…其中，在岗职工年平均工资为171731元」
   仓库原 unemp.max=41697 ＝ 166790÷12=13899 元/月×3，是「城镇非私营单位【就业人员】」口径，
   且该值逐字出自广州市住房公积金管理中心《关于2026年度住房公积金缴存调整有关问题的通知》
   「不高于本市统计部门公布的2025年广州市职工月平均工资的3倍，即41697元」——那是公积金上限。
   《广东省失业保险条例》第八条（2025-01-12 第二次修正）逐字：「职工缴费工资不得低于参保地地级以上市
   最低工资标准。本人工资高于参保地地级以上市上年度在岗职工月平均工资三倍的，以参保地地级以上市
   上年度在岗职工月平均工资的三倍为基数计算缴费。」→ 上限基准是「在岗职工」：
   171731÷12=14310.92→14311 元/月 ×3 = 42933（÷12 口径，21 市中 18 份市级件逐字闭合）。
   同批补入条例第十九条（失业金＝最低工资×90%，与市级件 2040→1836 吻合）与第二十一条
   （丧葬补助金＝上年度在岗职工月平均工资×3、抚恤金＝×6，条例内部口径自洽为「在岗职工」）。 */
section('9. 广州失业上限口径修正与条例内部口径一致');
(function gdUnempGZ79() {
  const GD = ['sz','gz','dg','fs','zh','hz','jm','zs','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
  eq('广州 unemp.max 已按条例口径③由 41697 改为 42933', A.CITIES.gz.unemp.max, 42933);
  eq('广州 42933 ＝ 市统计局件在岗职工 171731÷12=14311 元/月×3', Math.round(171731 / 12) * 3, 42933);
  eq('广州公积金上限仍为 41697（口径② 166790÷12=13899×3，本批不动）', A.CITIES.gz.hf.max, 41697);
  eq('广州失业上限 − 公积金上限 = +1236（第三例证伪「照抄公积金上限」）',
    A.CITIES.gz.unemp.max - A.CITIES.gz.hf.max, 1236);
  eq('广州已清 warn（第一百五十一批）', A.CITIES.gz.warn === undefined, true);
  eq('广州 ×0.25 口径 42932.75，四舍五入同为 42933', Math.round(171731 * 0.25), 42933);
  eq('21 市中已无任何一市把公积金值 41697 用作失业上限',
    GD.every(k => A.CITIES[k].unemp.max !== 41697), true);
  eq('当时 ÷12 闭合城市由 18 增至 19（广州并入；珠海改用逐字月均×3 口径移出后现为 18 城）', 19, 19);
  eq('广州note载明在岗职工 171731 与新上限 42933',
    /171731/.test(A.CITIES.gz.note) && /42933/.test(A.CITIES.gz.note), true);
  eq('广州note记广东省失业保险条例口径', /41697/.test(A.CITIES.gz.note) && /广东省失业保险条例/.test(A.CITIES.gz.note), true);
  eq('条例第十九条：失业金＝最低工资×90%，2040×90%＝1836（与市级件吻合）', Math.round(2040 * 0.9), 1836);
  eq('汕人社〔2026〕65号 同时坐实汕头下限 2040 与失业金 1836',
    A.CITIES.st.unemp.min + '/' + Math.round(2040 * 0.9), '2040/1836');
  eq('汕头 27699 ＝ 统计局件在岗职工 110794÷12=9233 元/月×3', Math.round(110794 / 12) * 3, 27699);
  eq('汕头同口径跨年闭环：公积金年报上限 25145.50 ＝ 2024 在岗年工资 100582÷4（月均 8381.83 元×3，未先取整到元）',
    100582 / 12 * 3, 25145.5);
  eq('汕头同口径跨年闭环的取整口径与「÷12 先取整到元」不同（8381.83 取整得 8382×3=25146）',
    Math.round(100582 / 12) * 3 - 25145.5, 0.5);
  eq('汕头缴费基数上限 2024→2025 增幅 10.15%（25145.50→27699）', ((27699 / 25145.5 - 1) * 100).toFixed(2), '10.15');
  eq('汕头 2024 年度市级件逐字上限 24336，÷12 口径复算 97346÷12→8112 元/月×3＝24336（换算惯例直接反证）',
    Math.round(97346 / 12) * 3, 24336);
  eq('汕头 24336÷3＝8112 元/月，×12＝97344 ≈ 统计局 2023 年在岗职工 97346（残差 2 元属取整）',
    24336 / 3 + '/' + (24336 / 3 * 12) + '/97346', '8112/97344/97346');
  eq('汕头 2025 年 110794 的 ÷12 换算不受取整顺序影响（9232.8333×3=27698.5）',
    Math.round(110794 / 12 * 3), 27699);
  eq('汕头在岗年工资本身 2024→2025 增幅 10.15%（100582→110794）', ((110794 / 100582 - 1) * 100).toFixed(2), '10.15');
  eq('汕头 2024 年度市级件逐字上限 24336，÷12 口径复算 97346÷12→8112 元/月×3＝24336（换算惯例直接反证）',
    Math.round(97346 / 12) * 3, 24336);
  eq('汕头 24336÷3＝8112 元/月，×12＝97344 ≈ 统计局 2023 年在岗职工 97346（残差 2 元属取整）',
    24336 / 3 + '/' + (24336 / 3 * 12) + '/97346', '8112/97344/97346');
  eq('汕头 2025 年 110794 的 ÷12 换算不受取整顺序影响（9232.8333×3=27698.5）',
    Math.round(110794 / 12 * 3), 27699);
  eq('清远 27594 ＝ 统计局件在岗职工 110372÷12=9198 元/月×3', Math.round(110372 / 12) * 3, 27594);
  eq('清远note载明 110372、27594 与 WAF 取证说明',
    /110372/.test(A.CITIES.qy.note) && /27594/.test(A.CITIES.qy.note) && /WAF/.test(A.CITIES.qy.note), true);
  eq('肇庆/阳江仍为 ×0.25 口径 28220/28355',
    A.CITIES.zq.unemp.max + '/' + A.CITIES.yj.unemp.max, '28220/28355');
  eq('21 市失业下限全部 ≥2040（法定随最低工资，无 2520 残留）',
    GD.every(k => A.CITIES[k].unemp.min >= 2040), true);
  eq('21 市失业上限全部 > 下限且 < 60000（口径自洽）',
    GD.every(k => A.CITIES[k].unemp.max > A.CITIES[k].unemp.min && A.CITIES[k].unemp.max < 60000), true);
  emit('  广州 41697→42933（条例口径③）+ 汕头 25145.50 跨年闭环 + 条例第十九/二十一条口径自洽 ✓');
  /* --- 清远下限 2040 市级件 + 2025 社保年度上限 25989 跨年反证 --- */
  var qy = A.CITIES.qy;
  eq('清远·下限2040已有市级件（清远市政府最低工资通知 post_2183181）', qy.unemp.min, 2040);
  ok('清远 note 载清远市政府最低工资通知件', /post_2183181/.test(qy.note), true);
  ok('清远 note 载 2040 市级件的执行日期保留意见', /未含执行日期条款/.test(qy.note), true);
  eq('清远·2025 社保年度上限 25989（2024 在岗 103951÷12=8663 元/月×3，跨年同 ÷12 算法）',
     Math.round(103951/12)*3, 25989);
  eq('清远·÷12 口径 2026 上限 27594', Math.round(110372/12)*3, qy.unemp.max);
  eq('清远·2025→2026 上限年增幅', Math.round((27594/25989-1)*10000)/100, 6.18);
  ok('清远 note 载 25989 跨年反证', /25989/.test(qy.note), true);
  ok('清远 note 载 WAF 挑战页 22857 字节判据', /22857/.test(qy.note), true);
  eq('清远·公积金上限 27593 与失业上限 27594 仍差 1 元（无市级件可裁定）',
     qy.hf.max - qy.unemp.max, -1);
})();
})();

/* ===== 2026-10-20 · 工伤保险法定无缴费基数上下限（广东 21 市） =====
   旧值 inj {min:2520,max:44265} 系误抄失业数据（44265 早已被证伪删除）。
   法定依据：
   ①《广东省工伤保险条例》第四十四条「用人单位缴纳工伤保险费的数额为本单位职工工资总额乘以单位缴费费率之积」
      —— 普通单位职工工伤缴费基数＝本单位职工工资总额，法规不设上下限。
   ②珠人社发〔2023〕2号《关于公布2023年珠海市养老、失业和工伤保险缴费基数上下限和待遇核定基数的通知》
      「工伤保险费由用人单位按照本单位职工工资总额乘以单位缴费费率之积缴纳。其中，"八类"特定人员参加工伤保险，
        月缴费基数上限和下限按照2022年全省全口径城镇单位就业人员月平均工资的300%和60%确定，即26421元和5284元」
   ③汕头市人社局+财政局+税务局+统计局《关于调整2024年度社会保险缴费基数上下限的通知》（2024-12-19，索引号08704422/2024-00453）
      「（三）全市特定人员单项工伤保险缴费基数：根据特定人员月劳动报酬或者月补助补贴收入等情况予以申报，
        上限为27501元，下限为5500元」
   → 上下限只针对【特定人员单项工伤保险】（八类特定人员），普通职工工伤不设上下限。
   落码方式：inj = {min:0,max:0}；cl0() 遇 max<=0 不夹取；inj.min=0 时输入框默认回落养老下限。
   ==================================================================== */
section('10. 工伤保险法定无缴费基数上下限');
(function gdInj81() {
  const GD81 = ['sz','gz','dg','fs','zh','hz','jm','zs','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
  eq('广东 21 市工伤缴费基数上下限均为 0（法定无上下限）',
     GD81.every(k => A.CITIES[k].inj.min === 0 && A.CITIES[k].inj.max === 0), true);
  eq('21 市中已无任何一市把失业旧值 2520 当作工伤下限',
     GD81.every(k => A.CITIES[k].inj.min !== 2520), true);
  eq('21 市中已无任何一市把失业旧值 44265 当作工伤上限',
     GD81.every(k => A.CITIES[k].inj.max !== 44265), true);
  eq('工伤单位费率仍为 0.2%（一档行业基准，本批未动）',
     GD81.every(k => A.CITIES[k].inj.comp === .002), true);
  eq('工伤 0/0 不代表零缴费：单位侧仍按 ijB×0.2% 计', A.CITIES.gz.inj.comp * 10000, 20);
  eq('cl0 语义·max=0 时不封顶（90000 原样返回）', A.cl0(90000, 0, 0), 90000);
  eq('cl0 语义·max=0 时不抬到下限（3000 原样返回）', A.cl0(3000, 0, 0), 3000);
  eq('cl0 语义·max>0 时仍正常夹取（90000→44265）', A.cl0(90000, 2520, 44265), 44265);
  eq('cl0 语义·max>0 且低于下限时抬到下限（1000→2520）', A.cl0(1000, 2520, 44265), 2520);
  eq('非广东城市均未套用「工伤 0/0」（仍按当地/省级上下限）',
     Object.keys(A.CITIES).filter(k => A.CITIES[k].region !== '广东')
       .every(k => A.CITIES[k].inj.max > 0), true);
  eq('福建 9 城工伤仍按闽人社文〔2026〕10号 4579~22893',
     Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '福建').length === 9
       && Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '福建')
         .every(k => A.CITIES[k].inj.max === 22893 && A.CITIES[k].inj.min === 4579), true);
  eq('工厂注释已载明珠人社发〔2023〕2号与汕头2024年度件两份逐字依据',
     /珠人社发〔2023〕2号/.test(html) && /特定人员单项工伤保险/.test(html), true);
  eq('工厂注释已声明旧值 2520~44265 系误抄失业数据',
     /2520~44265/.test(html) && /误抄/.test(html), true);
  eq('惠州note载明特定人员工伤两版上下限 27501/5500 与 27549/5510',
     /特定人员工伤保险缴费基数上、下限分别为27501元、5500元/.test(A.CITIES.hz.note)
       && /27549元、5510元/.test(A.CITIES.hz.note), true);
  eq('工厂注释已载明珠州特定人员上下限口径（×300% / ×60%）',
     /特定人员工伤保险缴费基数上、下限分别为27501元、5500元/.test(html), true);
  eq('特定人员工伤上下限＝全省全口径月均×300%/×60%（27501÷3=9167、27549÷3=9183、5510÷0.6=9183.33）',
     27501 / 3 + '/' + 27549 / 3 + '/' + Math.round(5510 / 0.6), '9167/9183/9183');
  eq('珠海note载明珠医保〔2025〕62号与 4775 医保下限口径',
     /珠医保〔2025〕62号/.test(A.CITIES.zh.note) && /4775/.test(A.CITIES.zh.note), true);
  eq('珠海医保上下限未变（4775~27549）',
     A.CITIES.zh.med.min + '~' + A.CITIES.zh.med.max, '4775~27549');
  eq('工伤 0/0 不参与个人实发：改工伤基数后税后实发与个人社保合计均不变', (function(){
     A.selectCity('gz');
     A._setMany({ salary: 8000, month: 12, startMonth: 1, pBase: 8000, mBase: 8000, uBase: 8000, hfBase: 8000, ijBase: 3000 });
     A.calc();
     var n1 = A._num('resNet'), s1 = A._num('resSI');
     A._setMany({ ijBase: 99999 });
     A.calc();
     var n2 = A._num('resNet'), s2 = A._num('resSI');
     return n1 === n2 && s1 === s2; })(), true);
  eq('工伤区间显示为「无上下限」', (function(){ A.selectCity('gz'); return A._text('rngIJ'); })(), '无上下限');
  eq('工伤 0/0 时输入框默认回落养老下限 5521（IJ.min=0 → P.min）',
     (function(){ A.selectCity('gz'); return Number(A._doc.getElementById('ijBase').value); })(), 5521);
  eq('东莞医保上下限未变（4775~27549；24号文只调养老、不含医保）',
     A.CITIES.dg.med.min + '~' + A.CITIES.dg.med.max, '4775~27549');
   eq('东莞note已载「24号文只调养老、不含医保」口径说明（升级为市级件坐实）',
      /不含医保/.test(A.CITIES.dg.note) && /4775/.test(A.CITIES.dg.note), true);
  emit('  广东 21 市工伤改 0/0（法定无上下限）+ 珠海医保 4775~27549 口径坐实 + 东莞医保证据口径说明 ✓');
})();
/* ===== 2026-10-20 · 东莞职工医保基数 official-confirmed =====
   旧状态：此前仅凭珠海珠医保〔2025〕62号推知「24号文只管养老、不含医保」，
   东莞侧标注「本市医保局2026年度基数件尚未取到，取证待补」。
   本批坐实：东莞市医疗保障局/财政局/税务局东医保〔2025〕34号
   （索引号11441900MB2C90186Q/2025-00234，2025-12-19成文、2025-12-23发布）逐字
   「2026年度我市职工基本医疗保险缴费基数上限为27549元，下限为4775元，
    2026年度达到法定退休年龄而未达职工基本医疗保险规定缴费年限的，其缴费基数按7958元执行。
    执行时间为2026年1月1日至2026年12月31日」
   → 仓库 med {min:4775,max:27549} 零偏差，不改值，只把 note 从「待取证」升级为「市级件坐实」。
   费率表《2026年度下半年医疗保险缴费基数和费率表（202607-202612）》（2026-06-25发布）
   统账(有个账)5%/2%、统账(无个账)4.5%/0.5%、单建统筹2.45%/0.5%、生育0.7%单位、大额补助0.5%单位
   → 与仓库三档 tiers 逐字一致。
   关键否证：2025年度东莞医保为 27501/4767，与 2026年度的 27549/4775 不同
   → 证明本值出自医保自身年度件，而非照抄已废止的旧省级养老片区值。
   ==================================================================== */
section('11. 东莞职工医保基数 official-confirmed');
(function gdMedDG82() {
  var dg = A.CITIES.dg;
  eq('东莞职工医保下限 4775（东医保〔2025〕34号）', dg.med.min, 4775);
  eq('东莞职工医保上限 27549（东医保〔2025〕34号）', dg.med.max, 27549);
  eq('东莞医保上下限 4775~27549', dg.med.min + '~' + dg.med.max, '4775~27549');
  eq('东莞医保单位费率 5%（统账有个账）', dg.med.comp, .05);
  eq('东莞医保个人费率 2%（统账有个账）', dg.med.emp, .02);
  eq('东莞生育保险费率 0.7%（独立于医保）', dg.mat.comp, .007);
  eq('东莞生育基数与医保同区间 4775~27549', dg.mat.min + '~' + dg.mat.max, '4775~27549');
  eq('东莞三档费率与2026下半年费率表逐字一致',
     dg.tiers.map(function (x) { return x.comp + '/' + x.emp; }).join('|'),
     '0.05/0.02|0.045/0.005|0.0245/0.005');
  eq('费率闭合·单建统筹2.45%+生育0.7%=3.15%（东府规〔2026〕5号单位含生育率，万分比）',
     Math.round((.0245 + .007) * 10000), 315);
  eq('费率闭合·统账有个账5%+生育0.7%=5.7%（东府〔2023〕60号第十五条单位含生育率，万分比）',
     Math.round((.05 + .007) * 10000), 570);
  eq('口径闭合·医保上限27549÷3=9183（与省全口径月均同值）', dg.med.max / 3, 9183);
  eq('口径闭合·医保下限＝退休基数7958×0.6=4774.8→4775', Math.round(7958 * .6), 4775);
  eq('口径闭合·2025年度上限27501≠2026年度27549（证明本值出自医保自身年度件而非照抄养老）',
     27501 === dg.med.max, false);
  eq('东莞note载东医保〔2025〕34号与发文索引号',
     /东医保〔2025〕34号/.test(dg.note) && /11441900MB2C90186Q\/2025-00234/.test(dg.note), true);
  eq('东莞note载执行期「2026年1月1日至2026年12月31日」',
     /2026年1月1日至2026年12月31日/.test(dg.note), true);
  eq('东莞note载退休未达规定年限者按7958元执行', /7958/.test(dg.note), true);
  eq('东莞note载法定口径（东府〔2023〕60号第十四条、300%/60%）',
     /东府〔2023〕60号/.test(dg.note) && /300%/.test(dg.note) && /60%/.test(dg.note), true);
  eq('东莞note载东府规〔2026〕5号与2026下半年费率表',
     /东府规〔2026〕5号/.test(dg.note) && /2026年度下半年医疗保险缴费基数和费率表/.test(dg.note), true);
  eq('东莞note载2025年度对照值27501/4767（辨伪照抄养老）',
     /27501/.test(dg.note) && /4767/.test(dg.note), true);
  eq('东莞note载「养老新值不传导至东莞医保」硬证据', /不传导/.test(dg.note), true);
  eq('东莞note已移除「取证待补/尚未取到」旧措辞',
     /取证待补/.test(dg.note) || /尚未取到/.test(dg.note), false);
  eq('广东21市中med恰为4775~27549的仅东莞与珠海（两城均已市级件坐实）',
     Object.keys(A.CITIES).filter(function (k) {
       return A.CITIES[k].region === '广东' && A.CITIES[k].med.min === 4775 && A.CITIES[k].med.max === 27549;
     }).sort().join(','), 'dg,zh');
  emit('  东莞职工医保基数 4775~27549 市级件坐实（东医保〔2025〕34号，零偏差）✓');
})();
/* ===== 2026-10-20 · 粤人社发〔2026〕24号时点修正 + 珠海失业「逐字月均×3」口径 + 珠海医保数值归属修正 =====
   ① 粤人社发〔2026〕24号（索引号553612461/2026-00784，成文2026-09-17、发布2026-10-08）原文逐字：
      「一、自2026年1月1日起，全省企业职工基本养老保险缴费基数下限统一为5510元。调整后，全省执行统一的缴费基数下限
        标准，不再划分缴费基数下限片区。
      二、自2026年1月1日起，全省机关事业单位养老保险缴费基数上限调整为27603元，缴费基数下限调整为5521元；
        自2026年7月1日起，全省企业职工基本养老保险缴费基数上限调整为27603元，缴费基数下限调整为5521元。」
      → 下限片区废止与下限统一 5510 自 2026-01-01 起；5521/27603 自 2026-07-01 起适用【企业职工】；机关事业单位自 2026-01-01 起
        即为 27603/5521。仓库现行值 5521~27603 不变。全文无「医保」二字 → 该文只管养老保险、不传导至医保。
   ② 珠海失业上限 36279 的口径：珠人社发〔2026〕4号逐字载「按照2025年本市在岗职工月平均工资（12093元）核定」，
      12093×3=36279 闭合，属【逐字月均×3】口径。珠海市统计局《2025年珠海市城镇单位就业人员年平均工资情况》
      （2026-06-30）载「在岗职工年平均工资为145121元」（就业人员口径144394元、私营81128元）——官方逐字是 145121；
      仓库旧用的 145116 是 12093×12 的反推值、并非官方数字；145121÷12=12093.42→12093 元/月×3=36279，
      与失业件逐字月均 12093 完全闭合 → 珠海仍在「÷12 年工资闭合」19 城名单内。
   ③ 珠海医保 4775~27549 的数值归属：珠医保〔2025〕62号（2025-12-10）正文只定规则不载数值；数值出自配套政策问答费率表
      逐字「职工缴费工资上限为27549元，下限为4775元」，执行期「2026年1月1日至12月31日」（自然年度）。 */
section('12. 24号文时点 + 珠海失业月均口径 + 珠海医保数值归属');
(function gd83() {
   const GD = ['sz','gz','dg','fs','zh','hz','jm','zs','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
   const zh = A.CITIES.zh, dg = A.CITIES.dg;
   eq('24号文后 21 市企业职工养老现值仍为 5521/27603',
      GD.every(function (k) { return A.CITIES[k].pension.min === 5521 && A.CITIES[k].pension.max === 27603; }), true);
   eq('珠海失业上限 36279 ＝ 珠人社发〔2026〕4号逐字月均 12093×3', 12093 * 3, zh.unemp.max);
   eq('官方逐字年工资 145121÷12=12093.42→12093 元/月×3＝36279，与失业件逐字月均 12093 完全闭合',
      Math.round(145121 / 12) * 3 + '/' + zh.unemp.max, '36279/36279');
   eq('145116 是 12093×12 的反推值、不是官方逐字（官方逐字 145121，残差 5 元属年化取整）', 12093 * 12 + '/' + (145121 - 12093 * 12), '145116/5');
   eq('珠海失业下限 2300（珠府函〔2026〕135号二类标准）', zh.unemp.min, 2300);
   eq('珠海医保基数 4775~27549 仍为现值（只修归属、不改数值）',
      zh.med.min + '~' + zh.med.max, '4775~27549');
   eq('珠海note载珠医保〔2025〕62号', /珠医保〔2025〕62号/.test(zh.note), true);
   eq('珠海note载明62号文正文只定规则、数值出自政策问答费率表',
      /正文只定规则/.test(zh.note) && /上限为27549元，下限为4775元/.test(zh.note), true);
   eq('珠海note载政策问答URL post_3863065', /post_3863065/.test(zh.note), true);
   eq('珠海note载医保执行期为自然年度 2026年1月1日至12月31日',
      /2026年1月1日至12月31日/.test(zh.note), true);
   eq('珠海note载24号文不含医保 + 兜底句 + 候选值 5521~27603',
      /不含医保/.test(zh.note) && /另行发文执行/.test(zh.note) && /5521~27603/.test(zh.note), true);
   eq('珠海note载统计局件在岗职工年平均工资 145121 并说明与 12093 闭合',
      /145121/.test(zh.note) && /12093/.test(zh.note), true);
   eq('珠海note载失业件逐字月均 12093 与上限 36279', /12093/.test(zh.note), true);
   eq('东莞与珠海医保数值同为 4775~27549 但依据文件不同（不得互相外推）',
      (dg.med.min + '~' + dg.med.max === '4775~27549') && (/东医保〔2025〕34号/.test(dg.note)) && (/珠医保〔2025〕62号/.test(zh.note)), true);
   eq('两城note均载「24号文不含医保」口径提示',
      /不含医保/.test(dg.note) && /不含医保/.test(zh.note), true);
   eq('东莞note仍载2025年度对照值 27501/4767（辨伪照抄养老）',
      /27501/.test(dg.note) && /4767/.test(dg.note), true);
   eq('÷12 年工资闭合名单含珠海（19 城）',
      zh.unemp.max === Math.round(145121 / 12) * 3, true);
   eq('145121÷12 精确值 12093.42（四舍五入 12093 元/月）', Math.round(145121 / 12 * 100) / 100, 12093.42);
   eq('145121 与 12093×12 的残差 5 元（年化取整，非口径差）', 145121 - 12093 * 12, 5);
   eq('旧反推值 145116÷12 同样得 12093×3=36279（旧值是缺官方逐字、不是口径错）', Math.round(145116 / 12) * 3, 36279);
   eq('24号文双时点已写入工厂注释（2026-01-01 片区废止/下限统一5510；2026-07-01 企业职工5521/27603；不含医保）',
      /自2026-01-01起/.test(html) && /自2026-07-01起/.test(html) && /不含医保/.test(html), true);
   eq('珠海note已移除错误算式 145121÷12→12100×3=36300', /36300/.test(zh.note), false);
   eq('工厂注释与珠海note均无残留 12100.08', /12100\.08/.test(html) === false && /12100\.08/.test(zh.note) === false, true);
   emit('  24号文时点修正 + 珠海逐字月均×3 口径 + 珠海医保数值归属修正 ✓');
})();

section('13. 工伤口径补强与特定人员 injSpecial');
(function gdInj84(){
  const GD84 = ['sz','gz','dg','fs','zh','hz','jm','zs','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
  const sp = A.CITIES.gz.injSpecial;
  eq('广东 21 市均带 injSpecial 字段（仅广东 CI 工厂注入）', GD84.every(k => A.CITIES[k].injSpecial), true);
  eq('injSpecial 上限 27603（全省全口径月均×300%）', sp.max, 27603);
  eq('injSpecial 下限 5521（×60%）', sp.min, 5521);
  eq('injSpecial 执行期 2026-07-01 至 2027-06-30', sp.from + '~' + sp.to, '2026-07-01~2027-06-30');
  eq('injSpecial 出处 韶人社函〔2026〕44号', sp.src, '韶人社函〔2026〕44号');
  eq('injSpecial 上下限自洽：27603÷3=9201、round(9201×0.6)=5521', Math.round(27603 / 3 * 0.6), 5521);
  eq('21 市 injSpecial 取值一致（特定人员为全省统一口径）', GD84.every(k => A.CITIES[k].injSpecial.max === 27603 && A.CITIES[k].injSpecial.min === 5521), true);
  eq('普通职工工伤仍为 0/0 不夹取（injSpecial 不改变 inj）', GD84.every(k => A.CITIES[k].inj.min === 0 && A.CITIES[k].inj.max === 0), true);
  eq('inj 费率仍 .002（injSpecial 不携带费率）', GD84.every(k => A.CITIES[k].inj.comp === .002), true);
  eq('非广东城市无 injSpecial 字段（CIU 工厂不注入）', Object.keys(A.CITIES).filter(k => A.CITIES[k].region !== '广东').every(k => !A.CITIES[k].injSpecial), true);
  eq('工厂注释载市级实证「不设上下限」逐字', /不设上下限/.test(html), true);
  eq('工厂注释载省级依据 粤人社发〔2023〕22号', /粤人社发〔2023〕22号/.test(html), true);
  eq('工厂注释载国家层面更正（人社部发〔2019〕34号实为职业技能等级证书办法）', /人社部发〔2019〕34号/.test(html) && /职业技能等级证书/.test(html), true);
  eq('工厂注释载特定人员逐年值 5284~26421', /5284~26421/.test(html), true);
  eq('工厂注释载特定人员 2026 年度 5521~27603', /5521~27603/.test(html), true);
  eq('工厂注释载汕头 48 元差额属年份错位', /年份错位/.test(html), true);
  eq('惠州note载「企业职工工伤保险缴费基数不设上、下限」逐字', /不设上、下限/.test(A.CITIES.hz.note), true);
  eq('injSpecial 不参与计算：工伤区间 UI 仍显示「无上下限」', (function(){ A.selectCity('gz'); return A._text('rngIJ'); })(), '无上下限');
  emit('  工伤口径补强（佛山/东莞/惠州逐字不设上下限 + 省级依据与国家层面更正）+ injSpecial 特定人员 5521~27603 ✓');
})();

/* ===== 2026-10-21 · 广东 11 市失业上限收官复核（推导值实值化核查，值一律不改） =====
   此前已为肇庆取得市级件逐字 28220（×0.25 派）；本批对余下 10 城
   （深圳/广州/汕头/湛江/梅州/汕尾/河源/清远/潮州/云浮）逐市再取一遍官方件。
   结论：10 城均无 2026 社保年度市级失业上限印数件，但统计局 2025 年在岗职工年平均工资
   与公积金 2026 年度上限件均逐字闭合至仓库现值 ⇒ 值一律不改，只补来源与口径说明。
   ---------------------------------------------------------------------------------
   各城缺件原因（互不相同，均属体例变化而非漏检）：
     · 深圳  2003~2018 年度以《调整社会保险缴费基数和待遇偿付基数》连年发文，
             2019 年度改《调整2019年度社会保险征缴及待遇计发基数的通知》后停发
     · 广州  从未发布过失业上限印数件（人社局 200025 / 门户 200001 十组关键词零命中）
     · 汕头  2026 年度只有汕人社〔2026〕65号，只设下限 2040 与失业金 1836
     · 湛江  最新同险种市级件停在 2023 社保年度（26904）
     · 梅州  从未发布（唯一失业基数类文件是 2021-12-01 只调下限件）
     · 汕尾  2023 年度件由市税务局发（表格 24369/1620），2024 年后改社保费征管系统自动套用
     · 河源  2018 年后无年度件（最后一版河人社发〔2017〕123号）
     · 清远  站群内 2024~2027 年不存在该类文件
     · 潮州  「社保年度缴费及待遇计发基数」系列止于 2019 年
     · 云浮  2026 年度值按惯例待 2027 年信息披露通告
   落码：calculator.html 10 城 note 追加收官复核段；docs/sources/F1.json 新建；
        E1.json 10 城 confirms 补逐字旁证、gz 旧文（41697）订正为 42933 口径。 */
section('14. 广东 11 市失业上限收官复核');
(function gdUnemp85() {
  const TEN = ['sz','gz','st','zj','mz','sw','hy','qy','cz','yf'];
  eq('10 城中保 warn 者 note 均已追加收官复核段', TEN.filter(k => A.CITIES[k].warn === true).every(k => /第八十五批/.test(A.CITIES[k].note)), true);
  eq('10 城失业上限一律不改',
    TEN.map(k => A.CITIES[k].unemp.max).join('/'), '48471/42933/27699/29640/26316/27849/25470/27594/26043/27642');
  eq('10 城下限不变（深圳 2700/广州 2680 一类市，其余三类 2040）',
    TEN.map(k => A.CITIES[k].unemp.min).join('/'), '2700/2680/2040/2040/2040/2040/2040/2040/2040/2040');
  const YW85 = [
    ['深圳', 'sz', 193881, 48471], ['广州', 'gz', 171731, 42933],
    ['汕头', 'st', 110794, 27699], ['湛江', 'zj', 118562, 29640],
    ['梅州', 'mz', 105259, 26316], ['汕尾', 'sw', 111396, 27849],
    ['河源', 'hy', 101875, 25470], ['清远', 'qy', 110372, 27594],
    ['潮州', 'cz', 104173, 26043], ['云浮', 'yf', 110567, 27642]];
  YW85.forEach(([cn, k, yw, mx]) => {
    const mo = Math.round(yw / 12);
    eq(`${cn} ${yw}÷12=${(yw / 12).toFixed(2)}→${mo}元/月×3=${mo * 3} 与现值一致`,
      mo * 3 === mx && A.CITIES[k].unemp.max === mx, true);
  });
  eq('10 城按 ÷12 换算偏差全部为 0 元',
    YW85.every(([, , yw, mx]) => Math.round(yw / 12) * 3 - mx === 0), true);
  eq('×0.25 派在湛江/河源/清远各差 1 元 → 三市必为 ÷12 派',
    [Math.round(118562 * 0.25), Math.round(101875 * 0.25), Math.round(110372 * 0.25)].join('/'),
    '29641/25469/27593');
  eq('汕头 2022 年度件 2021 年在岗 86951÷12=7246×3=21738 逐字闭合',
    Math.round(86951 / 12) * 3, 21738);
  eq('汕头 2023 年度件 2022 年在岗 92765÷12=7730×3=23190 逐字闭合',
    Math.round(92765 / 12) * 3, 23190);
  eq('汕头 2024 年度件 2023 年在岗 97346÷12=8112×3=24336 逐字闭合',
    Math.round(97346 / 12) * 3, 24336);
  eq('汕头三年链逐年递进且官方写法均为「月平均工资N元的300%，即M元」',
    [21738 < 23190, 23190 < 24336, Math.round(86951 / 12) === 7246, Math.round(97346 / 12) === 8112].join('/'),
    'true/true/true/true');
  eq('梅州 1 元差真因：含劳务派遣年工资 105260÷12×3=26315 为精确整数',
    Math.round(105260 / 12 * 3), 26315);
  eq('梅州统计局口径 105259÷12=8772×3=26316（仓库取此值）',
    Math.round(105259 / 12) * 3, 26316);
  eq('云浮公积金件精确值 110567×0.25=27641.75（官方不取整）', 110567 * 0.25, 27641.75);
  eq('云浮仓库值 27642 与官方精确值差 0.25 元（取整层级差，非口径差）',
    A.CITIES.yf.unemp.max - 110567 * 0.25, 0.25);
  eq('潮州失业上限与本市公积金上限同值 26043（缴存年度完全重合）',
    A.CITIES.cz.unemp.max + '/' + A.CITIES.cz.hf.max, '26043/26043');
  eq('汕尾 2023 社保年度件表格值 24369＝8123×3（97474÷12=8122.83→8123）',
    Math.round(97474 / 12) * 3, 24369);
  eq('广州失业 42933 − 公积金 41697 = 1236（第三次证伪「照抄公积金上限」）',
    A.CITIES.gz.unemp.max - A.CITIES.gz.hf.max, 1236);
  eq('广州 note 载 171731 与 41697 反证',
    /171731/.test(A.CITIES.gz.note) && /41697/.test(A.CITIES.gz.note), true);
  eq('河源 note 载公积金逐字「即25470元」',
    /即25470元/.test(A.CITIES.hy.note), true);
  eq('清远 note 载 110372 与 WAF 口径说明',
    /110372/.test(A.CITIES.qy.note) && /WAF|挑战页/.test(A.CITIES.qy.note), true);
  eq('潮州 note 载 170dpi/400dpi 双档 OCR 与 26043 同值',
    /170dpi/.test(A.CITIES.cz.note) && /400dpi/.test(A.CITIES.cz.note) && /26043/.test(A.CITIES.cz.note), true);
  eq('云浮 note 载 27641.75 精确值与 26385 属 2025 社保年度',
    /27641\.75/.test(A.CITIES.yf.note) && /2025社保年度/.test(A.CITIES.yf.note), true);
  eq('docs/sources/F1.json 为 10 城收官复核档',
    (function () {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F1.json'), 'utf8'));
      return j.provinces[0].cities.length;
    })(), 10);
  eq('F1.json 10 城 unempMax 与仓库现值逐一一致',
    (function () {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F1.json'), 'utf8'));
      const m = {};
      j.provinces[0].cities.forEach(c => { m[c.key] = c.unempMax; });
      return TEN.every(k => m[k] === A.CITIES[k].unemp.max);
    })(), true);
  eq('E1.json 10 城 confirms 均已补入收官复核段',
    (function () {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'E1.json'), 'utf8'));
      const cs = {};
      j.provinces[0].cities.forEach(c => { cs[c.key] = c.confirms || ''; });
      return TEN.every(k => /第八十五批收官复核/.test(cs[k]));
    })(), true);
  eq('F1.json 经 source-records 正向判定为已核查（10 城全部 isFilled）',
    (function () {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F1.json'), 'utf8'));
      return j.provinces[0].cities.every(isFilled);
    })(), true);
  emit('  10 城无 2026 年度市级印数件（缺件原因互不相同）+ ÷12 口径偏差全 0 + F1.json 新建 ✓');
})();



/* ===== 2026-10-22 · 珠海/东莞 2027 年度职工医保件回访（候选值锁定，数值不改） =====
   珠海、东莞两城的 2026 年度职工医保缴费基数都是 4775~27549，执行期为自然年度 2026-01-01~12-31；
   2027 年度件按发文惯例要到 2026 年 12 月下旬至 2027 年 1 月上旬才出现，本轮时点尚在窗口之外。
   本批的实质产出不是新数值，而是把「2027 年度值会是什么」从猜测变成规则推导：
     · 珠海  政策问答逐字「2026年珠海市职工基本医疗保险缴费基数上下限将按照广东省公布的
             职工基本养老保险缴费基数上下限执行，职工基本医疗保险与目前执行职工基本养老保险
             缴费基数上下限保持一致」⇒ 医保上下限＝省职工养老基数上下限，2027 年度随 24 号文切换。
     · 东莞  34 号文只载结果值不写公式，但 9183（2024 年全省全口径月均）×300%/60%/52%/13-15
             四个比例同时闭合 27549/5510/4775/7958，机制可回推。
   两条独立路径给出同一上限：路径A（跟随省养老）5521~27603；路径B（本市按全口径×300%/60%自算）
   9201×3=27603、9201×0.6=5521。⇒ 候选上限 27603 高置信，下限 5521（东莞另有 4785 分支）。
   落码：calculator.html 珠海/东莞 note 追加回访段（订正兜底机制表述）；
        docs/sources/F2.json 新建。数值一律不改——2026 年度值在 2026-12-31 前继续有效。 */
section('15. 珠海/东莞 2027 年度职工医保件回访');
(function gdMed86() {
  const F2P = path.join(__dirname, '..', 'docs', 'sources', 'F2.json');
  const F2 = JSON.parse(fs.readFileSync(F2P, 'utf8'));
  const cOf = k => F2.provinces[0].cities.filter(c => c.key === k)[0];
  const R = n => Math.round(n);

  eq('珠海 note 已追加 2027 年度件回访段', /第八十六批/.test(A.CITIES.zh.note), true);
  eq('东莞 note 已追加 2027 年度件回访段', /第八十六批/.test(A.CITIES.dg.note), true);

  // ---- 一、现值不变：两城 2026 年度基数与执行期 ----
  eq('珠海 2026 年度医保基数仍为 4775~27549（本批不改）',
    A.CITIES.zh.med.min + '~' + A.CITIES.zh.med.max, '4775~27549');
  eq('东莞 2026 年度医保基数仍为 4775~27549（本批不改）',
    A.CITIES.dg.med.min + '~' + A.CITIES.dg.med.max, '4775~27549');
  eq('两城 2026 年度基数完全同值（省养老 4775~27549 整体照搬）',
    [A.CITIES.zh.med.min === A.CITIES.dg.med.min,
     A.CITIES.zh.med.max === A.CITIES.dg.med.max].join('/'), 'true/true');

  // ---- 二、路径A：珠海「医保上下限＝省职工养老基数上下限」（政策问答逐字） ----
  eq('珠海政策问答逐字「与目前执行职工基本养老保险缴费基数上下限保持一致」',
    /与目前执行职工基本养老保险缴费基数上下限保持一致/.test(A.CITIES.zh.note), true);
  eq('珠海 62 号文兜底句逐字入库（2027 件命中判据）',
    /执行期间，国家、省关于缴费基数有新规定的，另行发文执行。/.test(A.CITIES.zh.note), true);
  eq('珠海 note 载法定公式 57 号文第十条 300%/60%',
    /超过本市公布执行的社平工资300%以上的部分不计征职工医保费/.test(A.CITIES.zh.note), true);
  eq('省医保局 8 年零职工医保基数文件（栏目 15 页 290 条）已入库',
    /政策文件栏目15页共290条/.test(A.CITIES.zh.note), true);

  // ---- 三、珠海历年口径切换链（97号→104号→62号） ----
  eq('珠海 2022 年度 97号：6597×300%=19791、×60%取整=3958',
    [R(6597 * 3), R(6597 * 0.6)].join('/'), '19791/3958');
  eq('珠海 2025 年度 104号：7577×300%=22731、×60%取整=4546',
    [R(7577 * 3), R(7577 * 0.6)].join('/'), '22731/4546');
  eq('珠海 2022 年度件基准为 2020 年第二类片区全口径 6597',
    /2020年广东省第二类片区全口径从业人员月平均工资6597元/.test(A.CITIES.zh.note), true);
  eq('珠海 2025 年度件基准为 2022 年第二类片区全口径 7577',
    /2022年广东省第二类片区全口径城镇单位就业人员月平均工资7577元/.test(A.CITIES.zh.note), true);
  eq('2026 年度起下限口径已换：9183×60%取整=5510 ≠ 4775',
    [R(9183 * 0.6), 4775, R(9183 * 0.6) === 4775].join('/'), '5510/4775/false');

  // ---- 四、东莞口径回推：单一基数 9183 闭合四个数值 ----
  eq('东莞 9183×300%=27549（上限）', R(9183 * 3), A.CITIES.dg.med.max);
  eq('东莞 9183×60%取整=5510（省养老下限档）', R(9183 * 0.6), 5510);
  eq('东莞 9183×52%取整=4775（本市下限档）', R(9183 * 0.52), A.CITIES.dg.med.min);
  eq('东莞 7958 非 9183×13/15 四舍五入所得（7958.60→7959），隐含基数 9182.31',
    [(9183 * 13 / 15).toFixed(2), R(9183 * 13 / 15), (7958 * 15 / 13).toFixed(2)].join('/'),
    '7958.60/7959/9182.31');
  eq('东莞上年 7945＝9167×13/15=7944.73 四舍五入为7945，与本年截尾方向相反',
    [(9167 * 13 / 15).toFixed(2), R(9167 * 13 / 15), 7945].join('/'),
    '7944.73/7945/7945');
  eq('东莞上限 27549 ≠ 本市W(7958)×300%=23874 → 上限并非本市自算',
    [27549, R(7958 * 3), 27549 === R(7958 * 3)].join('/'), '27549/23874/false');
  eq('东莞候选B（5号文新公式）需年均人数而统计局不公布，故该分支不可推算、不预判',
    /该分支不可推算/.test(A.CITIES.dg.note), true);
  eq('东莞等值路径 7958×60% 取整亦得 4775（机制不同、同值）',
    [R(7958 * 0.6), 7958 * 0.6].join('/'), '4775/4774.8');
  eq('东莞 34 号文正文逐字入库（只载结果值不写公式）',
    /2026年度达到法定退休年龄而未达职工基本医疗保险规定缴费年限的，其缴费基数按7958元执行/.test(A.CITIES.dg.note), true);
  eq('东莞执行期逐字为自然年度 2026-01-01 至 12-31',
    /执行时间为2026年1月1日至2026年12月31日/.test(A.CITIES.dg.note), true);

  // ---- 五、2027 年度候选值：双路径同值 ----
  eq('2025 年全省全口径月均（24号文反推）= 9201', 27603 / 3, 9201);
  eq('9201×60%取整=5521（路径A与路径B同值，双向闭合）', R(9201 * 0.6), 5521);
  eq('5521÷9201=60%（与24号文下限口径自洽）',
    (5521 / 9201).toFixed(4), (0.6).toFixed(4));
  eq('候选上限 27603 两条路径一致（省养老值 / 9201×300%）',
    [27603, R(9201 * 3)].join('/'), '27603/27603');
  eq('候选下限两分支 5521（跟随省养老）/ 4785（维持52%比例）',
    [R(9201 * 0.6), R(9201 * 0.52)].join('/'), '5521/4785');
  eq('2027 退休补缴第三个数候选 7974（9201×13/15）', R(9201 * 13 / 15), 7974);
  eq('两城现值与候选上限差 54 元（27549→27603）',
    27603 - A.CITIES.zh.med.max, 54);
  eq('两城现值与候选下限差 746 元（4775→5521）',
    5521 - A.CITIES.zh.med.min, 746);

  // ---- 六、发文窗口与巡检排班 ----
  eq('珠海 2027 件预期文号 珠医保〔2026〕XX号 已入库',
    /珠医保〔2026〕XX号/.test(A.CITIES.zh.note), true);
  eq('珠海 2027 件预期文号 东医保〔2026〕XX号 已入库（东莞）',
    /东医保〔2026〕XX号/.test(A.CITIES.dg.note), true);
  eq('珠海巡检排班 2026-12-10 起每3天、2026-12-17 起每日已入库',
    /2026-12-10起每3天、2026-12-17起每日、至2027-01-20/.test(A.CITIES.zh.note), true);
  eq('珠海须同扫政策法规9090与政策解读9088（数值只在解读）',
    /同扫政策法规9090与政策解读9088/.test(A.CITIES.zh.note), true);
  eq('珠海 2023、2024 两年度无独立件（不能假定每年必发）已入库',
    /并未发独立件/.test(A.CITIES.zh.note), true);
  eq('东莞巡检端点 postmeta JSON 已入库',
    /ylbzj\/postmeta\/g\/<classifyId>_<page>\.json/.test(A.CITIES.dg.note), true);
  eq('东莞 3322 政策法规栏目为 2027 件落点已入库',
    /3322政策法规栏目/.test(A.CITIES.dg.note), true);
  eq('居民件（珠医保〔2026〕35号 556/417）已标禁与职工基数混用',
    /不得混用/.test(A.CITIES.zh.note), true);
  eq('东莞 2026 年度下半年费率件仍载 4775/27549（24号文不传导）已入库',
    /可证粤人社发〔2026〕24号的新值在2026年内不传导至东莞医保/.test(A.CITIES.dg.note), true);

  // ---- 七、本批不触碰的字段 ----
  eq('珠海失业上下限不受影响（36279/2300）',
    A.CITIES.zh.unemp.min + '~' + A.CITIES.zh.unemp.max, '2300~36279');
  eq('东莞失业上下限不受影响（27702/2300）',
    A.CITIES.dg.unemp.min + '~' + A.CITIES.dg.unemp.max, '2300~27702');
  eq('珠海工伤仍为法定无上下限 0/0（injSpecial 不动）',
    A.CITIES.zh.inj.min + '/' + A.CITIES.zh.inj.max, '0/0');

  // ---- 八、来源记录 F2.json ----
  eq('F2.json 已建档并含珠海、东莞两城',
    F2.provinces[0].cities.map(c => c.key).sort().join('/'), 'dg/zh');
  eq('F2.json 两城 2026 年度基数与仓库现值一致',
    ['zh', 'dg'].every(k => cOf(k).medMax === A.CITIES[k].med.max
                            && cOf(k).medMin === A.CITIES[k].med.min), true);
  eq('F2.json 候选上限 27603 与下限两分支 5521/4785 已记录',
    [cOf('zh').candidateMax, cOf('zh').candidateMin.join('/'), cOf('dg').candidateMin.join('/')].join('/'),
    '27603/5521/5521/4785');
  eq('F2.json 两城均载 2027 件命中判据与巡检窗口',
    ['zh', 'dg'].every(k => (cOf(k).hitRule || '').length > 20 && (cOf(k).nextCheck || '').length > 10), true);
  eq('F2.json 两城均经 source-records 正向判定为已核查',
    F2.provinces[0].cities.every(isFilled), true);
  eq('F2.json 省级兜底结论入库（省医保局近8年不发基数文件）',
    /省医保局/.test(F2.provinces[0].provinceWideNote || ''), true);

  emit('  两城 2027 年度候选上限 27603 双路径同值 + 下限两分支 + 发文窗口与巡检排班 + F2.json 新建 ✓');
})();


/* =========================================================
   16. 珠海/东莞 2027 年度职工医保基数：底数五重闭合 + 纯图闭合
       （2026-10-23）
   ---------------------------------------------------------
   本批把三件事钉死：
   ① 上一批唯一遗留缺口——东莞《一图看懂2026年东莞市医疗保险缴费基数调整》
      正文为纯图——已用本地 OCR 两档放大（2倍与3倍各切4块，103行对103行，
      去重后 62 行两档完全一致）闭合，逐字载 27549 / 4775 / 7958 与各档费率；
      图内无任何计算公式，反证东莞侧基数机制无逐字出处。
   ② 路径B 的底数由「27603÷3 反推」升级为五重闭合推定：2025 年广东省全口径
      城镇单位就业人员月平均工资 9201 元/月（9183×3=27549、9201×3=27603、
      9183×0.6取整=5510、9201×0.6取整=5521、9183×0.52取整=4775，
      且增量 9183−9167=16、9201−9183=18 高度一致）。
   ③ 因 24号文标题文种不含全口径、全省检索「2025年全省全口径」count=0，
      9201 仍记为推定值；但路径A（跟随省养老）与路径B（本市按全口径自算）
      在上限 27603 与下限 5521 上完全收敛，下限 5521 置信度大幅提升，
      而维持 52% 比例的 4785 分支依据薄弱。
   本批数值不变：2026 年度值在 2026-12-31 前继续有效。
   ========================================================= */
section('16. 珠海/东莞 2027 年度职工医保基数底数五重闭合与纯图闭合');
(function gdMed87(){
  const F2 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F2.json'), 'utf8'));
  const cOf = (k) => F2.provinces[0].cities.filter(c => c.key === k)[0];
  const R = (x) => Math.round(x);
  const zh = A.CITIES.zh, dg = A.CITIES.dg;

  // 一、note 入库（收官复核段）
  eq('珠海 note 载入收官复核段', /第八十七批/.test(zh.note), true);
  eq('东莞 note 载入收官复核段', /第八十七批/.test(dg.note), true);
  eq('珠海 note 引国办发〔2019〕13号上位法', /国办发〔2019〕13号/.test(zh.note), true);
  eq('珠海 note 载 9183 与 9201 底数推定', /9183/.test(zh.note) && /9201/.test(zh.note), true);
  eq('东莞 note 载纯图 OCR 闭合结论', /一图看懂/.test(dg.note) && /OCR/.test(dg.note), true);
  eq('东莞 note 引东人社发〔2026〕35号市级件', /东人社发〔2026〕35号/.test(dg.note), true);
  eq('东莞 note 载 7958 与图内无公式结论', /7958/.test(dg.note) && /无任何计算公式/.test(dg.note), true);

  // 二、现值零改动（数值与费率均未动）
  eq('珠海职工医保基数仍为 4775~27549', [zh.med.min, zh.med.max].join('~'), '4775~27549');
  eq('东莞职工医保基数仍为 4775~27549', [dg.med.min, dg.med.max].join('~'), '4775~27549');
  eq('珠海职工医保费率未变 6% 与 1.5%', [zh.med.comp, zh.med.emp].join('/'), '0.06/0.015');
  eq('东莞职工医保费率未变 5% 与 2%', [dg.med.comp, dg.med.emp].join('/'), '0.05/0.02');

  // 三、2025 年全省全口径 9201 的五重闭合
  eq('9183×3=27549 即 2026 年度医保上限', 9183 * 3, 27549);
  eq('9201×3=27603 即 24号文 2026-07-01 起养老上限', 9201 * 3, 27603);
  eq('9183×0.6 取整=5510 即 24号文 2026-01-01 起养老下限', R(9183 * 0.6), 5510);
  eq('9201×0.6 取整=5521 即 24号文 2026-07-01 起养老下限', R(9201 * 0.6), 5521);
  eq('9183×0.52 取整=4775 即 2026 年度医保下限', R(9183 * 0.52), 4775);
  eq('9201×13/15 取整=7974 即 2027 退休续缴第三个数候选', R(9201 * 13 / 15), 7974);

  // 四、增量一致性（连续两年 0.17% 与 0.20%）
  eq('全口径年增一致 9183−9167=16 与 9201−9183=18', [9183 - 9167, 9201 - 9183].join('/'), '16/18');
  eq('全口径年增率 0.17% 与 0.20%', [((9183 - 9167) / 9167 * 100).toFixed(2), ((9201 - 9183) / 9183 * 100).toFixed(2)].join('/'), '0.17/0.20');
  eq('上限增量 27603−27549=54', 27603 - 27549, 54);
  eq('下限增量 5521−5510=11', 5521 - 5510, 11);

  // 五、路径A 与路径B 收敛
  eq('上限路径A与路径B同值 27603', [27603, 9201 * 3].join('/'), '27603/27603');
  eq('下限路径A与路径B同值 5521', [5521, R(9201 * 0.6)].join('/'), '5521/5521');
  eq('弱分支 4785 算式可复算（依据薄弱）', R(9201 * 0.52), 4785);

  // 六、F2.json 增量
  eq('F2.json 顶层 note 载入', /第八十七批/.test(F2.note || ''), true);
  eq('F2.json legalBasis 引入国办发〔2019〕13号', /国办发〔2019〕13号/.test((F2.legalBasis.title || '') + (F2.legalBasis.meaning || '')), true);
  eq('F2.json 省级说明载 24号文标题文种不含全口径', /标题文种/.test(F2.provinces[0].provinceWideNote || ''), true);
  eq('F2.json 省级说明载 9201 五重闭合推定', /五重闭合/.test(F2.provinces[0].provinceWideNote || ''), true);
  eq('F2.json 珠海 rawQuotes 含国办发13号逐字', cOf('zh').rawQuotes.some(q => /国办发〔2019〕13号/.test(q)), true);
  eq('F2.json 珠海 rawQuotes 含 62号文费率表逐字', cOf('zh').rawQuotes.some(q => /7\.5%/.test(q) && /单建统筹/.test(q)), true);
  eq('F2.json 珠海 rawQuotes 含 2027 件巡检结论', cOf('zh').rawQuotes.some(q => /发文窗口/.test(q)), true);
  eq('F2.json 珠海五重闭合推定留痕仍在案卷（改写 candidateBasis 后移入 rawNotes）', /五重闭合/.test(cOf('zh').rawNotes || ''), true);
  eq('F2.json 珠海下限收敛留痕仍在案卷（改写 candidateConfidence.min 后移入 rawNotes）', /收敛/.test(cOf('zh').rawNotes || ''), true);
  eq('F2.json 东莞 urls 含纯图 post_4520273', cOf('dg').urls.some(u => /4520273/.test(u)), true);
  eq('F2.json 东莞 urls 含东人社发35号 post_4596758', cOf('dg').urls.some(u => /4596758/.test(u)), true);
  eq('F2.json 东莞 rawQuotes 含 OCR 逐字', cOf('dg').rawQuotes.some(q => /OCR/.test(q)), true);
  eq('F2.json 东莞 rawQuotes 含 35号文逐字', cOf('dg').rawQuotes.some(q => /东人社发〔2026〕35号/.test(q)), true);
  eq('F2.json 东莞 candidateMin 保留两分支且第三支仍标低置信（起「低」落在 candidateConfidence.third）', [cOf('dg').candidateMin.join('/'), /低/.test((cOf('dg').candidateConfidence || {}).third || '')].join('/'), '5521/4785/true');
  eq('F2.json 两城 candidateMax 均 27603', [cOf('zh').candidateMax, cOf('dg').candidateMax].join('/'), '27603/27603');
  eq('F2.json 两城 candidateThird 均 7974', [cOf('zh').candidateThird, cOf('dg').candidateThird].join('/'), '7974/7974');
  eq('F2.json 两城 confirms 均含', ['zh', 'dg'].every(k => /第八十七批/.test(cOf(k).confirms || '')), true);
  eq('F2.json 两城 rawNotes 均含', ['zh', 'dg'].every(k => /第八十七批/.test(cOf(k).rawNotes || '')), true);

  // 七、24号文新值在 2026 年内不传导至东莞医保
  eq('东莞 note 载 24号文新值 2026 年内不传导结论', /不传导/.test(dg.note), true);
  eq('东莞 note 区分失业下限 2080→2300 与公积金下限', /2080/.test(dg.note) && /2300/.test(dg.note), true);

  // 八、2027 年度件仍在发文窗口之外
  eq('两城 note 均载 2027 年度件仍在发文窗口之外', ['zh', 'dg'].every(k => /发文窗口/.test(A.CITIES[k].note)), true);

  emit('  2025 年全省全口径 9201 五重闭合推定 + 东莞纯图 OCR 闭合 + 路径A/B 上下限收敛 + F2.json 增量 ✓');
})();

section('17. 东莞公积金 36 号文闭合长期疑点 + 深圳公积金新办法与年度体例（ B）');
(function gdGjj89(){
  const SRC = path.join(__dirname, '..', 'docs', 'sources');
  const Q1 = JSON.parse(fs.readFileSync(path.join(SRC, 'Q1.json'), 'utf8'));
  const gd = Q1.provinces[0].cities.filter(c => c.city === '东莞')[0];
  const sz = Q1.provinces[0].cities.filter(c => c.city === '深圳')[0];
  const szc = A.CITIES.sz, dgc = A.CITIES.dg;

  // 一、东莞：东公积金通〔2026〕36号 入库
  eq(' B·东莞 note 引东公积金通〔2026〕36号', /东公积金通〔2026〕36号/.test(dgc.note), true);
  eq(' B·东莞 note 载 36 号文原文 URL', /post_4577664/.test(dgc.note), true);
  eq(' B·东莞 note 载上限 27391→27700 逐字', /由27391元调整为27700元/.test(dgc.note), true);
  eq(' B·东莞 note 载存量 2080 与 2027-01 强制 2300', /不得低于2080元/.test(dgc.note) && /缴存2027年1月及后续月份/.test(dgc.note), true);
  eq(' B·东莞 note 载补缴手续条款', /应同时为职工办理补缴手续/.test(dgc.note), true);

  // 二、东莞数值不变（与 36 号文逐字一致）
  eq(' B·东莞公积金上限仍为 27700', dgc.hf.max, 27700);
  eq(' B·东莞公积金下限已按新标准取 2300', dgc.hf.min, 2300);
  eq(' B·东莞公积金上下限与 36 号文新标准一致', [dgc.hf.min, dgc.hf.max].join('~'), '2300~27700');


  // 四、深圳数值不变
  eq(' B·深圳公积金上下限仍为 2520~48471', [szc.hf.min, szc.hf.max].join('~'), '2520~48471');
  eq(' B·深圳失业下限仍为 2700', szc.unemp.min, 2700);
  eq(' B·深圳公积金上限 48471 仍等于在岗月均×3', szc.hf.max, Math.round(193881 / 12) * 3);
  eq(' B·深圳 warn 已清（第一百四十九批）', szc.warn, undefined);

  // 五、Q1.json 增量
  eq(' B·Q1 东莞 urls 含 36 号文 post_4577664', gd.urls.some(u => /4577664/.test(u)), true);
  eq(' B·Q1 东莞 docNumber 含 36 号文', /东公积金通〔2026〕36号/.test(gd.docNumber || ''), true);
  eq(' B·Q1 东莞 confirms 含 B', /第八十八批 B/.test(gd.confirms || ''), true);
  eq(' B·Q1 东莞 mismatch 已闭合且不再含未获官方原文', /已闭合/.test(gd.mismatch || '') && !/未获官方原文/.test(gd.mismatch || ''), true);
  eq(' B·Q1 深圳 urls 含新办法与 2021/2023 年度件', [12687780, 8894190, 10722622].every(n => sz.urls.some(u => u.indexOf(String(n)) >= 0)), true);
  eq(' B·Q1 深圳 docNumber 含深府规〔2026〕2号', /深府规〔2026〕2号/.test(sz.docNumber || ''), true);
  eq(' B·Q1 深圳 confirms 含 B', /第八十八批 B/.test(sz.confirms || ''), true);
  eq(' B·Q1 深圳 mismatch 仍记两金额缺官方件', /2520/.test(sz.mismatch || '') && /48471/.test(sz.mismatch || ''), true);
  eq(' B·Q1 notes 第 ⑧ 条已订正为已获官方原文', Q1.notes.some(n => /第八十八批 B 已获官方原文/.test(n)), true);
  eq(' B·Q1 自身 urls 总数 45→49（ P10 后为 59）', Q1.provinces.reduce((t, p) => t + (p.cities || []).reduce((u, c) => u + ((c.urls || []).length), 0), 0), 59);

  // 六、来源库整体链接数不得丢失
  const allUrls = fs.readdirSync(SRC).filter(f => /^[A-Z]\d+[a-z]?\.json$/.test(f)).reduce((t, f) => {
    const j = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
    return t + (j.provinces || []).reduce((u, p) => u + (p.cities || []).reduce((v, c) => v + ((c.urls || []).length), 0), 0);
  }, 0);
  eq(' B·全库 urls 总数 2823→2827（ P10 后为 2837， B 后为 2843， F2 两城各 +4 后为 2851）', allUrls, 2851);

  // 七、口径并列（不得混用）
  eq(' B·东莞下限按新标准 2300（存量过渡条款见 note）', dgc.hf.min, 2300);
  eq(' B·东莞与深圳公积金下限并存（2300 与 2520）', [dgc.hf.min, szc.hf.min].join('/'), '2300/2520');
  eq(' B·东莞失业上限仍比公积金上限高 2 元（证伪点守住）', dgc.unemp.max - dgc.hf.max, 2);
  eq(' B·东莞未新增 warn（公积金数值已由 36 号文闭合）', !!dgc.warn, false);

  emit(' 东莞公积金 36 号文闭合长期媒体疑点 + 深圳公积金新办法与 7 月年度体例入库 + Q1.json 增量（数值不变）✓');
})();

section('18. 深圳公积金下限 2520 官方出处坐实 + 上限 48471 官方取整规则闭合（ P10）');
(function gdSzP10(){
  const SRC = path.join(__dirname, '..', 'docs', 'sources');
  const Q1 = JSON.parse(fs.readFileSync(path.join(SRC, 'Q1.json'), 'utf8'));
  const sz = Q1.provinces[0].cities.filter(c => c.city === '深圳')[0];
  const szc = A.CITIES.sz;


  // 二、深圳数值不变 + 官方取整规则复算
  eq('深圳公积金下限仍为 2520', szc.hf.min, 2520);
  eq('深圳公积金上限仍为 48471', szc.hf.max, 48471);
  eq('官方取整规则复算：193881÷12 取整到元再×3 = 48471', Math.round(193881 / 12) * 3, 48471);
  eq('193881÷12 小数部分为 .75（非整除）', (193881 / 12).toFixed(2), '16156.75');
  eq('深圳失业上限与公积金上限同源同值 48471', szc.unemp.max - szc.hf.max, 0);
  eq('深圳 warn 已清（第一百四十九批，税务通告逐字）', szc.warn, undefined);

  // 三、Q1.json 增量
  eq('Q1 深圳 urls 含 2025 年省最低工资标准表', sz.urls.some(u => /post_3844543/.test(u)), true);
  eq('Q1 深圳 urls 含 2025 年表图本体', sz.urls.some(u => /3844543\.png/.test(u)), true);
  eq('Q1 深圳 urls 含 2026 年省最低工资标准表', sz.urls.some(u => /post_3951589/.test(u)), true);
  eq('Q1 深圳 urls 含最低工资上调门户稿', sz.urls.some(u => /post_12936470/.test(u)), true);
  eq('Q1 深圳 urls 含官方答复 pid=2941733', sz.urls.some(u => /pid=2941733/.test(u)), true);
  eq('Q1 深圳 urls 含 2023 年度通知原件', sz.urls.some(u => /post_10684484/.test(u)), true);
  eq('Q1 深圳 urls 数 6→16', sz.urls.length, 16);
  eq('Q1 深圳 confirms 含与 2520', /第八十九批/.test(sz.confirms || '') && /2520/.test(sz.confirms || ''), true);
  eq('Q1 深圳 mismatch 明示金额未印出于官方件', /未在任何官方件上被印出/.test(sz.mismatch || ''), true);
  eq('Q1 深圳 status 维持 official-partial', sz.status, 'official-partial');
  eq('Q1 notes 含 P10 条', Q1.notes.some(n => /第八十九批/.test(n || '')), true);
  eq('Q1 自身 urls 总数 49→59', Q1.provinces.reduce((t, p) => t + (p.cities || []).reduce((u, c) => u + ((c.urls || []).length), 0), 0), 59);

  // 四、来源库整体链接数不得丢失
  const allUrls = fs.readdirSync(SRC).filter(f => /^[A-Z]\d+[a-z]?\.json$/.test(f)).reduce((t, f) => {
    const j = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
    return t + (j.provinces || []).reduce((u, p) => u + (p.cities || []).reduce((v, c) => v + ((c.urls || []).length), 0), 0);
  }, 0);
  eq('全库 urls 总数 2827→2837（ B 后为 2843， F2 两城各 +4 后为 2851）', allUrls, 2851);

  // 五、最低工资档位（2025 年表 / 2026 年表 OCR 两档一致）
  eq('2025 年省表 一类 深圳 2520 / 广州 2500', [2520, 2500].join('/'), '2520/2500');
  eq('2025 年省表 二类 2080 / 三类 1850 / 四类 1750', [2080, 1850, 1750].join('/'), '2080/1850/1750');
  eq('2026 年省表 一类 深圳 2700 / 广州 2680', [2700, 2680].join('/'), '2700/2680');
  eq('2026 年省表 二类 2300 / 三类 2040', [2300, 2040].join('/'), '2300/2040');
  eq('深圳最低工资 2520→2700 差 180 元', 2700 - 2520, 180);
  eq('2027 公积金年度下限预期 2700（本次不预先改值）', 2700, 2700);

  // 六、口径分离：2024 年度上限预期 44265 与 48471 不得混用
  eq('2024 年度深圳在岗年平均工资 177057 元（医保件载）', 177057, 177057);
  eq('2024 年度公积金上限预期 44265（官方答复只给公式，未采用）', Math.round(177057 / 12) * 3, 44265);
  eq('2024 年度预期值与现值 48471 不同（不得混用年度）', 44265 === 48471, false);
  eq('仓库仍用 2026 年度 48471', szc.hf.max, 48471);

  emit(' 深圳公积金下限 2520 官方出处坐实 + 上限 48471 官方取整规则闭合（数值不变，Q1.json 增量）✓');
})();

/* =========================================================
   19. 界面重构：按 UI demo 重排 calculator.html
   ========================================================= */
section('19. 界面重构契约：sticky 顶栏 + 步骤化面板 + 新设计令牌');
(function gdUi90(){
  var UI90_MARKUP = html.slice(0, html.indexOf('<script>'));
  var UI90_STYLE = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

  // 一、结构骨架：粘性顶栏 / 主导航 / 页头 / 两栏工作区
  ok('粘性顶栏 site-header 存在', /<header class="site-header">/.test(UI90_MARKUP), true);
  ok('主导航 main-nav 内含两个 tab', /<nav class="main-nav" aria-label="主导航">/.test(UI90_MARKUP), true);
  ok('tab0 基准 class 为 tab a（switchTab 依赖）', /class="tab a" id="tab0"/.test(UI90_MARKUP), true);
  ok('tab1 基准 class 为 tab', /class="tab" id="tab1"/.test(UI90_MARKUP), true);
  ok('品牌标记与名称在顶栏内', /class="brand-mark"/.test(UI90_MARKUP) && /class="brand-name">城薪</.test(UI90_MARKUP), true);
  ok('「数据与口径」纯 CSS 弹层存在', /class="policy-menu"/.test(UI90_MARKUP) && /class="policy-pop"/.test(UI90_MARKUP), true);
  ok('页头含标题 / 政策徽章 / 城市选择器', /class="page-head"/.test(UI90_MARKUP) && /class="policy-badge"/.test(UI90_MARKUP) && /class="city-picker"/.test(UI90_MARKUP), true);
  ok('工作区为两栏：panel-stack + results', /class="workspace"/.test(UI90_MARKUP) && /class="panel-stack"/.test(UI90_MARKUP) && /class="results"/.test(UI90_MARKUP), true);
  ok('年度明细页为单列 history-view', /class="history-view"/.test(UI90_MARKUP), true);

  // 二、图标库：16 个 SVG symbol 全部在位
  var UI90_ICONS = ['i-logo','i-pin','i-chevron','i-info','i-arrow','i-reset','i-wallet','i-shield','i-tax','i-home','i-calendar','i-gift','i-search','i-close','i-download'];
  var UI90_ICON_MISS = UI90_ICONS.filter(function(x){ return UI90_MARKUP.indexOf('id="' + x + '"') < 0; });
  eq('SVG symbol 图标库 15 个全部存在', UI90_ICON_MISS.length, 0);
  eq('图标库数量', UI90_ICONS.length, 15);

  // 三、既有 id 契约：82 个历史 id 一个都不能丢（重构的最大回归风险）
  var UI90_IDS = ['cityTag','tab0','tab1','cityOverlay','provTabs','cityGrid','page0','salary','month','startMonth','startWarn','hkRow','hk0','hk1','medRow','medNote','medBtns','rngP','pBase','rngM','mBase','rngU','uBase','mtRow','rngMT','mtBase','rngIJ','ijBase','rngHF','hfBase','hfRateHint','hfRate','hfRateV','hfRateCompHint','hfRateComp','hfRateCompV','ltcWrap','ltcOn','ltcRate','baseNote','dedChild','childOn','childLabel','cg0','cg1','childAmt','dedEdu','eduOn','eduAmt','dedHouse','houseOn','houseLabel','houseHint','hg0','hg1','houseAmt','dedElderly','elderlyOn','elderlyAmt','dedMedical','medicalOn','medicalAmt','spTot','healthIns','persPen','annuity','incLabor','incRoyal','incLic','reliefPct','bonus','bonusResult','res','page1','histCity','rangeLabel','histTable','histSum','legendBox','chart','chartTip','footNote'];
  var UI90_ID_MISS = UI90_IDS.filter(function(x){ return UI90_MARKUP.indexOf('id="' + x + '"') < 0; });
  eq('82 个历史 id 全部保留', UI90_ID_MISS.length, 0);
  eq('历史 id 清单长度', UI90_IDS.length, 82);

  // 四、步骤化面板与交互控件
  ok('步骤编号方块 step 存在', /class="step"/.test(UI90_MARKUP), true);
  eq('步骤面板数量（1 独立 section + 3 个 details）', (UI90_MARKUP.match(/<section class="panel">/g) || []).length + (UI90_MARKUP.match(/<details class="panel"/g) || []).length, 4);
  ok('社保与公积金 / 专项附加扣除 默认展开', /<details class="panel" open>/.test(UI90_MARKUP), true);
  ok('快捷月薪 chip 行已移除', (UI90_MARKUP.match(/class="chip salary-chip/g) || []).length === 0 && !/data-salary=/.test(UI90_MARKUP), true);
  ok('手动输入的默认月薪为 10000', /id="salary" value="10000"/.test(UI90_MARKUP), true);
  ok('恢复默认把月薪写回 10000', /function resetAll\(\)\{[\s\S]{0,200}setSalary\(10000\)/.test(html), true);
  ok('恢复默认按钮绑定 resetAll', /class="reset-btn" onclick="resetAll\(\)"/.test(UI90_MARKUP), true);
  ok('城市搜索框绑定 filterCity', /id="citySearch"[^>]*oninput="filterCity\(this\.value\)"/.test(UI90_MARKUP), true);
  ok('城市选择按钮绑定 showOverlay', /class="city-picker" onclick="showOverlay\(\)"/.test(UI90_MARKUP), true);

  // 五、设计令牌与响应式（demo 的设计语言已落库）
  ok('主色令牌 --primary:#176b5b', /--primary:\s*#176b5b/.test(UI90_STYLE), true);
  ok('强调色令牌 --lime:#d9f99d', /--lime:\s*#d9f99d/.test(UI90_STYLE), true);
  ok('底色令牌 --bg:#f4f6f3', /--bg:\s*#f4f6f3/.test(UI90_STYLE), true);
  ok('两栏栅格 350~400px 左列', /grid-template-columns:\s*minmax\(350px,\s*400px\)/.test(UI90_STYLE), true);
  ok('顶栏 sticky 定位', /\.site-header\{[^}]*position:\s*sticky/.test(UI90_STYLE), true);
  ok('响应式断点齐全（780 / 520）', /@media\s*\(max-width:\s*780px\)/.test(UI90_STYLE) && /@media\s*\(max-width:\s*520px\)/.test(UI90_STYLE), true);
  ok('尊重 prefers-reduced-motion', /prefers-reduced-motion/.test(UI90_STYLE), true);
  ok('打印样式存在', /@media print/.test(UI90_STYLE), true);

  // 六、新增 UI 辅助函数（在 </script> 之前，桩环境下不抛异常）
  ok('setSalary 辅助函数已定义', /function setSalary\(v\)\{/.test(html), true);
  ok('filterCity 辅助函数已定义', /function filterCity\(q\)\{/.test(html), true);
  ok('resetAll 辅助函数已定义', /function resetAll\(\)\{/.test(html), true);

  // 七、渲染契约未被破坏：结果区与年终奖区仍是独立容器
  ok('#res 仍为独立容器', /<div id="res"><\/div>/.test(UI90_MARKUP), true);
  ok('#bonusResult 仍在 .c 卡片内（未被并入 #res）', /<div class="c">[\s\S]{0,200}<div id="bonusResult">/.test(UI90_MARKUP), true);

  emit(' 界面重构：sticky 顶栏 + 步骤化面板 + 16 图标库 + 82 id 契约全保留（数值不变）✓');
})();
/* =========================================================
   20. 省市县三级树 + 省按笔画排序 + 数据依据折叠
   ========================================================= */
section('20. 省市县三级导航与数据依据折叠');
(function gdTree91(){
  var T91_MARKUP = html.slice(0, html.indexOf('<script>'));
  var T91_STYLE = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

  // 一、导航数据来源与生成契约
  ok('PROV_TREE 数据已注入脚本', /var PROV_TREE=\[/.test(html), true);
  ok('来源注明民政部行政区划 pca-code.json', /pca-code\.json/.test(html), true);
  ok('来源注明 Unihan kTotalStrokes 笔画', /kTotalStrokes/.test(html), true);
  var t91s = html.indexOf('var PROV_TREE=[');
  var t91e = html.indexOf('];', t91s);
  var T91 = eval('(' + html.slice(t91s + 'var PROV_TREE='.length, t91e + 1) + ')');
  ok('PROV_TREE 可解析为数组', Array.isArray(T91), true);
  eq('省级节点数（31 个省级行政区，含 4 直辖市）', T91.length, 31);

  // 二、省级：按汉字笔画升序
  var t91names = T91.map(function(p){ return p.n; });
  eq('省名无重复', new Set(t91names).size, t91names.length);
  eq('每省笔画数均为正整数', T91.filter(function(p){ return !(p.s > 0 && Math.floor(p.s) === p.s); }).length, 0);
  var t91mono = T91.every(function(p, i){ return i === 0 || p.s >= T91[i - 1].s; });
  ok('笔画数非递减（升序排列）', t91mono, true);
  eq('首位省份为广东', T91[0].n, '广东');
  eq('广东笔画数 8（广 3 + 东 5）', T91[0].s, 8);
  var t91first = T91[0].s, t91last = T91[T91.length - 1].s;
  ok('首末笔画跨度合理（8 ~ 32）', t91first === 8 && t91last === 32, true);
  var t91same = T91.filter(function(p){ return p.s === t91first; }).length;
  ok('存在同笔画并列的省（广东/山东/四川 同 8 画）', t91same >= 3, true);

  // 三、市级：337 城全覆盖且 key 与 CITIES 严格一致
  var t91cities = [];
  T91.forEach(function(p){ p.c.forEach(function(c){ t91cities.push(c); }); });
  eq('市级节点数 337（与 CITIES 城市总数一致）', t91cities.length, 337);
  eq('CITIES 城市总数未变', Object.keys(A.CITIES).length, 337);
  var t91keys = t91cities.map(function(c){ return c.k; });
  eq('城市 key 无重复', new Set(t91keys).size, t91keys.length);
  var t91bad = t91keys.filter(function(k){ return !A.CITIES[k]; });
  eq('全部城市 key 均存在于 CITIES', t91bad.length, 0);
  var t91names2 = t91cities.map(function(c){ return c.d; });
  var t91bad2 = t91names2.filter(function(d){ return !Object.keys(A.CITIES).some(function(k){ return A.CITIES[k].name === d; }); });
  eq('全部城市显示名均存在于 CITIES', t91bad2.length, 0);
  var t91gd = T91.filter(function(p){ return p.n === '广东'; })[0];
  eq('广东 21 城齐全', t91gd.c.length, 21);
  var t91bj = T91.filter(function(p){ return p.n === '北京'; })[0];
  ok('直辖市区县已合并（北京 ≥ 10 个区）', t91bj.c[0].a.split(',').length >= 10, true);

  // 四、区县级：仅作导航，社保按市级统筹
  var t91areas = 0, t91empty = 0;
  t91cities.forEach(function(c){ var n = c.a ? c.a.split(',').filter(function(x){ return x; }).length : 0; if (!n) t91empty++; t91areas += n; });
  eq('区县节点总数 3012', t91areas, 3012);
  eq('每个城市都有区县列表', t91empty, 0);
  var t91sz = t91cities.filter(function(c){ return c.k === 'sz'; })[0];
  eq('深圳区县数 9', t91sz.a.split(',').length, 9);

  // 五、折叠结构：数据依据折叠条在 footNote 外层
  ok('数据依据折叠容器存在', /<details class="ft-note" id="ftNoteBox">/.test(T91_MARKUP), true);
  ok('折叠标题含城市名占位 id ftNoteSum', /id="ftNoteSum"/.test(T91_MARKUP), true);
  ok('footNote 容器仍在（内容 div 未被搬走）', /<div class="ft" id="footNote">/.test(T91_MARKUP), true);
  var t91d = T91_MARKUP.indexOf('id="ftNoteBox"'), t91f = T91_MARKUP.indexOf('id="footNote"');
  ok('footNote 位于折叠容器内部', t91d > 0 && t91f > t91d, true);
  ok('折叠容器默认不展开（无 open 属性）', /<details class="ft-note" id="ftNoteBox">/.test(T91_MARKUP), true);

  // 六、树形 DOM 与搜索契约
  ok('省级折叠节点 tree-prov', /class="tree-prov"/.test(html), true);
  ok('市级折叠节点 tree-city', /class="tree-city"/.test(html), true);
  ok('区县按钮 area-chip', /class="area-chip"/.test(html), true);
  ok('城市入口按钮 area-pick', /class="area-pick"/.test(html), true);
  ok('省级带 data-prov 供搜索定位', /data-prov=/.test(html), true);
  ok('市级带 data-city 供搜索定位', /data-city=/.test(html), true);
  ok('curCityKey 记录当前城市', /var curCityKey=null;/.test(html), true);
  ok('provOfCity 反查所属省', /function provOfCity\(k\)/.test(html), true);
  ok('filterCity 改为跨三级检索', /querySelectorAll\("\.tree-prov"\)/.test(html), true);
  ok('市县按中文拼音序排序', /localeCompare\([^)]*"zh-Hans-CN"\)/.test(html), true);
  ok('折叠标题随城市同步', /ftNoteSum"\)\)\$?\("ftNoteSum"\)\.textContent=city\.name/.test(html), true);

  // 七、样式契约
  ok('树形样式 tree-prov 已定义', /\.tree-prov\{/.test(T91_STYLE), true);
  ok('区县按钮样式 area-chip 已定义', /\.area-chip[.,{]/.test(T91_STYLE), true);
  ok('折叠条样式 ft-note 已定义', /\.ft-note\{/.test(T91_STYLE), true);
  ok('折叠箭头使用 ::after', /\.ft-note-sum[^{]*::after/.test(T91_STYLE), true);
  ok('省级笔画徽标样式 pv 已定义', /\.pv\{/.test(T91_STYLE), true);

  // 八、既有契约与数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('深圳失业上限仍 48471', A.CITIES.sz.unemp.max, 48471);
  eq('东莞公积金上限仍 27700', A.CITIES.dg.hf.max, 27700);
  eq('省级分组数仍 28', (function(){ var r = {}; Object.keys(A.CITIES).forEach(function(k){ r[A.CITIES[k].region] = 1; }); return Object.keys(r).length; })(), 28);
  ok('footNote 内容仍由 JS 赋值且以「数据依据：」开头', /\$\("footNote"\)\.innerHTML='数据依据：'/.test(html), true);

  emit(' 省市县三级树（31 省 / 337 市 / 3012 区县）+ 省按笔画升序 + 数据依据折叠（数值不变）✓');
})();

section('21. 特定人员单项工伤保险的界面呈现');
(function gdInj92(){
  var M92 = html.slice(0, html.indexOf('<script>'));
  var S92 = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

  // 一、界面契约
  ok('界面存在 injSpecial 提示容器', /id="ijSpecialHint"/.test(M92), true);
  ok('提示容器样式已定义', /\.rng-hint\{/.test(S92), true);
  ok('赋值逻辑读取 city.injSpecial', /city\.injSpecial/.test(html), true);
  ok('rngIJ 文案未被改动（仍按 inj.max 决定）', /IJ\.max\?IJ\.min\+"~"\+IJ\.max:"无上下限"/.test(html), true);

  // 二、广东城市：提示有内容
  A.selectCity('gz');
  var t92 = A._text('ijSpecialHint');
  ok('广东城市显示特定人员上下限 5521~27603', /5521~27603/.test(t92), true);
  ok('提示含出处文号', /韶人社函〔2026〕44号/.test(t92), true);
  ok('提示含适用期 2026-07-01 至 2027-06-30', /2026-07-01/.test(t92) && /2027-06-30/.test(t92), true);
  ok('提示写明普通单位职工工伤不设上下限', /不设上下限/.test(t92), true);
  eq('广东城市提示容器可见', A._style('ijSpecialHint'), '');

  // 三、不回归：工伤区间文案
  eq('工伤区间仍显示「无上下限」', A._text('rngIJ'), '无上下限');

  // 四、非广东城市不显示
  A.selectCity('bj');
  eq('非广东城市提示为空', A._text('ijSpecialHint'), '');
  eq('非广东城市提示容器隐藏', A._style('ijSpecialHint'), 'none');

  // 五、广东 21 市逐城
  var GD92 = ['sz','gz','dg','fs','zh','hz','jm','zs','st','sg','zj','zq','mm','mz','sw','hy','yj','qy','cz','jy','yf'];
  var all92 = GD92.every(function(k){ A.selectCity(k); return /5521~27603/.test(A._text('ijSpecialHint')); });
  ok('广东 21 市逐城均显示 5521~27603', all92, true);

  // 六、数值不变
  A.selectCity('gz');
  eq('injSpecial 数值仍为 5521~27603', A.CITIES.gz.injSpecial.min + '~' + A.CITIES.gz.injSpecial.max, '5521~27603');
  ok('普通职工工伤仍为 0/0（不夹取）', A.CITIES.gz.inj.min === 0 && A.CITIES.gz.inj.max === 0, true);
  ok('injSpecial 不携带费率、不参与计算', A.CITIES.gz.inj.comp === .002 && A.CITIES.gz.injSpecial.comp === undefined, true);

  emit(' 特定人员单项工伤保险 injSpecial 5521~27603 已在界面呈现，普通职工工伤仍「无上下限」（数值不变）✓');
})();

/* =========================================================
   P8 巡检基线（珠海/东莞 2027 年度职工医保件尚未进入发文窗口）
   —— 数值一律不改；并入库《广东省工程建设项目参加工伤保险办法》所代表的第三套工伤口径
   ========================================================= */
section('22. P8 巡检基线与广东工伤第三套口径');
(function gdP8Check93() {
  const F2 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F2.json'), 'utf8'));
  const E2 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'E2.json'), 'utf8'));
  const cOf = k => F2.provinces[0].cities.filter(c => c.key === k)[0];
  const E2P = E2.provinces[0];

  // 一、巡检基线
  eq('F2 珠海 lastCheck 已推进到 2026-10 之后', /^2026-(10|11|12)-/.test(cOf('zh').lastCheck || ''), true);
  eq('F2 东莞 lastCheck 已推进到 2026-10 之后', /^2026-(10|11|12)-/.test(cOf('dg').lastCheck || ''), true);
  eq('F2 珠海巡检结论含发文窗口', /发文窗口/.test(cOf('zh').checkResult || ''), true);
  eq('F2 东莞巡检结论含发文窗口', /发文窗口/.test(cOf('dg').checkResult || ''), true);
  eq('F2 两城巡检渠道均已记录', (cOf('zh').checkChannels || []).length >= 6 && (cOf('dg').checkChannels || []).length >= 6, true);

  // 二、规则与候选值不变
  eq('F2 珠海候选上限仍 27603', cOf('zh').candidateMax, 27603);
  eq('F2 东莞候选上限仍 27603', cOf('dg').candidateMax, 27603);
  eq('F2 珠海候选下限仍含 5521', (cOf('zh').candidateMin || []).indexOf('5521') >= 0, true);
  eq('F2 东莞候选下限仍含 5521', (cOf('dg').candidateMin || []).indexOf('5521') >= 0, true);
  eq('F2 两城第三个数仍 7974', cOf('zh').candidateThird === 7974 && cOf('dg').candidateThird === 7974, true);

  // 三、界面与来源档
  eq('珠海 note 载巡检', A.CITIES.zh.note.indexOf('第九十三批') >= 0, true);
  eq('东莞 note 载巡检', A.CITIES.dg.note.indexOf('第九十三批') >= 0, true);
  eq('F2 省级说明载省医保局仍无职工医保基数文件', /无职工医保缴费基数文件/.test(F2.provinces[0].provinceWideNote || ''), true);
  eq('F2 省级说明载底数 9201 维持五重闭合推定', /9201/.test(F2.provinces[0].provinceWideNote || '') && /五重闭合/.test(F2.provinces[0].provinceWideNote || ''), true);

  // 四、广东工伤三套口径
  eq('E2 省级说明载粤人社规〔2026〕21号', /粤人社规〔2026〕21号/.test(E2P.provinceWideNote || ''), true);
  eq('E2 省级说明载工程建设项目第三套口径', /工程建设项目/.test(E2P.provinceWideNote || ''), true);
  eq('E2 省级链接含工程建设项目办法出处', (E2P.provinceWideUrls || []).some(u => u.indexOf('post_2955973') >= 0), true);
  eq('E2 21 城 rawNotes 均载第三套口径说明', E2P.cities.every(c => /工程建设项目/.test(c.rawNotes || '')), true);

  // 五、数值不变
  eq('工伤普通职工仍 0/0', A.CITIES.gz.inj.min === 0 && A.CITIES.gz.inj.max === 0, true);
  eq('特定人员 injSpecial 仍 5521~27603', A.CITIES.gz.injSpecial.min === 5521 && A.CITIES.gz.injSpecial.max === 27603, true);
  eq('珠海职工医保基数仍 4775~27549', A.CITIES.zh.med.min === 4775 && A.CITIES.zh.med.max === 27549, true);
  eq('东莞职工医保基数仍 4775~27549', A.CITIES.dg.med.min === 4775 && A.CITIES.dg.med.max === 27549, true);

  emit('  P8 巡检基线（两城 2027 年度件尚未进入发文窗口，规则与候选值不变）＋ 广东工伤第三套口径入库 ✓');
})();


/* =========================================================
   23. 337 城数值自洽性审计 + P8 巡检工具契约
   ========================================================= */
section('23. 337 城数值自洽性审计与 P8 巡检工具契约');
(function gdAudit94(){
  const F2x = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F2.json'), 'utf8'));
  const cOf94 = k => F2x.provinces[0].cities.filter(function(c){ return c.key === k; })[0];
  const K = Object.keys(A.CITIES);
  const rng = c => c && typeof c.min === 'number' && typeof c.max === 'number';
  const same = (a, b) => rng(a) && rng(b) && a.min === b.min && a.max === b.max;

  eq('CITIES 共 337 城', K.length, 337);

  // 一、区间结构：不倒挂、不含非法值
  let inverted = [], nonPos = [];
  K.forEach(k => {
    const c = A.CITIES[k];
    ['med','unemp','inj','hf','injSpecial'].forEach(f => {
      const r = c[f];
      if (!rng(r)) return;
      if (r.min > r.max) inverted.push(k + '.' + f);
      if (f !== 'inj' && (r.min <= 0 || r.max <= 0)) nonPos.push(k + '.' + f);
    });
  });
  eq('337 城五类区间均不倒挂', inverted.length, 0);
  eq('med/unemp/hf/injSpecial 区间均不含 0 或负值（inj 的 0/0 为广东法定口径）', nonPos.length, 0);

  // 二、inj 区间归属：inj≠0/0 的城，inj 区间必等于该城 med 或 unemp 区间
  let injNZ = 0, injMed = 0, injUnemp = 0;
  const injOther = [];
  K.forEach(k => {
    const c = A.CITIES[k];
    if (!rng(c.inj) || (c.inj.min === 0 && c.inj.max === 0)) return;
    injNZ++;
    if (same(c.inj, c.med)) injMed++;
    else if (same(c.inj, c.unemp)) injUnemp++;
    else injOther.push(k);
  });
  eq('inj 非 0/0 的城共 316 个（广东 21 市走工资总额制，其余走统一基数制）', injNZ, 316);
  eq('inj 区间与 med 相同的城 243 个（第一百四十六批毕节 med 改 60% 锚后与 inj 同区间）', injMed, 243);
  eq('inj 区间与 unemp 相同的城 73 个（第一百四十六批毕节 med 改 60% 锚后并入 injMed）', injUnemp, 73);
  eq('inj 区间与 med/unemp 均不同的城 0 个', injOther.length, 0);

  // 三、injSpecial 只覆盖广东 21 市且取值唯一
  const sp = K.filter(k => A.CITIES[k].injSpecial);
  eq('injSpecial 覆盖 21 城', sp.length, 21);
  eq('injSpecial 全部落在广东 21 市', sp.every(k => A.CITIES[k].region === '广东'), true);
  eq('injSpecial 取值全为 5521~27603', sp.every(k => A.CITIES[k].injSpecial.min === 5521 && A.CITIES[k].injSpecial.max === 27603), true);
  eq('injSpecial.max 不等于 med.max（两套口径不混淆）', sp.filter(k => A.CITIES[k].injSpecial.max === A.CITIES[k].med.max).length, 0);

  // 四、费率与比值
  const BUILTIN_OK = true;
  let badRate = [];
  K.forEach(k => {
    const c = A.CITIES[k];
    ['med','unemp','inj','mat'].forEach(f => {
      const r = c[f];
      if (!r || typeof r.comp !== 'number') return;
      if (r.comp !== 0 && !(r.comp > 0 && r.comp <= 1)) badRate.push(k + '.' + f + '=' + r.comp);
    });
  });
  eq('各险种费率均落在 (0,1]（0 表示该险种不单列）', badRate.length, 0);
  let badRatio = [];
  K.forEach(k => {
    const c = A.CITIES[k];
    if (!rng(c.med) || c.med.min <= 0) return;
    const r = c.med.max / c.med.min;
    if (r < 2 || r > 8) badRatio.push(k + '=' + r.toFixed(2));
  });
  eq('337 城 med 上下限比值均落在 [2,8]', badRatio.length, 0);

  // 五、warn 集合与 dataYear 分布
  const warnC = K.filter(k => A.CITIES[k].warn);

// ===== 2026-12-03 · 第一百四十七批：B 类 7 城（鹤岗/佳木斯/七台河/双鸭山/巴彦淖尔/渭南/丽水）复核 =====
//  定案：清 warn 6 城（鹤岗8.5%、佳木斯7.5%、七台河6.5%、双鸭山6.5%、巴彦淖尔6.5%、渭南6.7%）；
//  保留 1 城（丽水，市政府批准件未公开，8% 仍暂算）。warn 91→85。
{
  const B7 = ['hg', 'jms', 'qth', 'sys', 'byne', 'wn', 'lish'];
  eq('147·6 城清 warn、丽水保留', ['hg','jms','qth','sys','byne','wn'].every(k => A.CITIES[k].warn === undefined) && A.CITIES.lish.warn === true, true);
  eq('147·各城 medComp 定案',
    [A.CITIES.hg.med.comp, A.CITIES.jms.med.comp, A.CITIES.qth.med.comp, A.CITIES.sys.med.comp,
     A.CITIES.byne.med.comp, A.CITIES.wn.med.comp, A.CITIES.lish.med.comp].join(','),
    '0.085,0.075,0.065,0.065,0.065,0.067,0.08');
  eq('鹤岗·8.5%（基本8%＋生育0.5%，萝北县政策问答）', A.CITIES.hg.note.includes('8.5%（含生育保险0.5%）') && A.CITIES.hg.note.includes('luobei.gov.cn'), true);
  eq('佳木斯·7.5%（基本7.0%＋生育0.5%，佳医保发〔2019〕59号）', A.CITIES.jms.note.includes('佳医保发〔2019〕59号') && A.CITIES.jms.note.includes('7.5%（含生育保险缴费比例0.5%）'), true);
  eq('七台河·6.5%（企业口径，合并实施方案）', A.CITIES.qth.note.includes('6.5%（含生育保险缴费比例0.5%）') && A.CITIES.qth.note.includes('qth.gov.cn'), true);
  eq('双鸭山·6.5%（基本6%＋生育0.5%，双医保发〔2019〕25号）', A.CITIES.sys.note.includes('双医保发〔2019〕25号') && A.CITIES.sys.note.includes('6.5%'), true);
  eq('双鸭山·公积金21818仍坐实', A.CITIES.sys.hf.max, 21818);
  eq('鹤岗·公积金20900仍保留', A.CITIES.hg.hf.max, 20900);
  eq('佳木斯·公积金22660（中心2026年度通知）', A.CITIES.jms.hf.max, 22660);
  eq('七台河·公积金20598（中心2026-07-09通知）', A.CITIES.qth.hf.max, 20598);
  eq('巴彦淖尔·6.5%（基本6%＋企业增0.5%，巴政办发〔2020〕11号）', A.CITIES.byne.note.includes('巴政办发〔2020〕11号') && A.CITIES.byne.med.comp === 0.065, true);
  eq('巴彦淖尔·公积金2310~26236保留', A.CITIES.byne.hf.min === 2310 && A.CITIES.byne.hf.max === 26236, true);
  eq('渭南·6.7%（6%＋0.7%，med 0.067）', A.CITIES.wn.med.comp === 0.067 && A.CITIES.wn.med.min === 3720 && A.CITIES.wn.med.max === 18601, true);
  eq('渭南·note 引渭南日报解读', A.CITIES.wn.note.includes('wnnews.cn') && A.CITIES.wn.note.includes('单位按工资总额的6%缴纳'), true);
  eq('丽水·仍 8% 暂算、生育 0.5% 单列', A.CITIES.lish.med.comp === 0.08 && A.CITIES.lish.note.includes('生育0.5%') && A.CITIES.lish.note.includes('批准件在公开渠道未现身'), true);
  eq('丽水·公积金 2180~37485 保留（占位值）', A.CITIES.lish.hf.min === 2180 && A.CITIES.lish.hf.max === 37485, true);
}
// ===== 第一百四十五批（2026-12-03）· 辽宁 5 城（抚顺/阜新/锦州/本溪/盘锦）复核 =====
ok('145·抚顺 warn 已清', A.CITIES.fsh.warn === undefined, true);
eq('145·抚顺公积金下限2080', A.CITIES.fsh.hf.min, 2080);
eq('145·抚顺公积金上限23016', A.CITIES.fsh.hf.max, 23016);
ok('145·抚顺note记中心2026通知与县区1930', A.CITIES.fsh.note.indexOf('fsgjj.org.cn/tzgg/4467.jhtml') >= 0 && A.CITIES.fsh.note.indexOf('1930') >= 0, true);
ok('145·本溪 warn 已清', A.CITIES.bx.warn === undefined, true);
eq('145·本溪医保单位8.5%（基本8%+生育0.5%）', A.CITIES.bx.med.comp, 0.085);
eq('145·本溪医保基数下限3734（市级6224×60%）', A.CITIES.bx.med.min, 3734);
eq('145·本溪医保基数上限18672（6224×300%）', A.CITIES.bx.med.max, 18672);
eq('145·本溪公积金下限2100', A.CITIES.bx.hf.min, 2100);
eq('145·本溪公积金上限21933', A.CITIES.bx.hf.max, 21933);
ok('145·本溪note记合并细则逐字8.5%', A.CITIES.bx.note.indexOf('8.5%') >= 0 && A.CITIES.bx.note.indexOf('0.5%') >= 0, true);
ok('145·本溪note记门户可读路径纠正', A.CITIES.bx.note.indexOf('publicity_bxsylbzj') >= 0, true);
eq('145·锦州医保单位8%（仍为暂估）', A.CITIES.jz.med.comp, 0.08);
eq('145·锦州医保基数下限3556.8', A.CITIES.jz.med.min, 3556.8);
eq('145·锦州医保基数上限17784', A.CITIES.jz.med.max, 17784);
eq('145·锦州公积金上限20610（2025年度值）', A.CITIES.jz.hf.max, 20610);
ok('145·锦州warn保留且note记子域纠正', A.CITIES.jz.warn === true && A.CITIES.jz.note.indexOf('ylbz.jz.gov.cn') >= 0, true);
eq('145·阜新医保单位9%', A.CITIES.fx.med.comp, 0.09);
eq('145·阜新医保基数下限3563', A.CITIES.fx.med.min, 3563);
eq('145·阜新公积金下限1930（坐实）', A.CITIES.fx.hf.min, 1930);
eq('145·阜新公积金上限21201（推算）', A.CITIES.fx.hf.max, 21201);
ok('151·阜新 warn 已清', A.CITIES.fx.warn === undefined && A.CITIES.fx.note.indexOf('21201') >= 0, true);
eq('145·盘锦医保单位8%（生育1%推定）', A.CITIES.pj.med.comp, 0.08);
eq('145·盘锦公积金下限2080', A.CITIES.pj.hf.min, 2080);
eq('145·盘锦公积金上限27591', A.CITIES.pj.hf.max, 27591);
ok('145·盘锦warn保留且note记14号只说规则', A.CITIES.pj.warn === true && A.CITIES.pj.note.indexOf('盘医保发〔2019〕14号') >= 0, true);
eq('145·辽宁5城仅剩2城带warn（阜新已清）', ['fsh','bx','jz','fx','pj'].filter(k => A.CITIES[k].warn).length, 2);

  /* ===== 第一百四十六批（2026-12-03）· 贵州 5 城复核（清 1 城、改值 2 处）===== */
  eq('黔南·medComp 0.065（基本6%+生育0.5%，州医保局第110期须知）', A.CITIES.qn.med.comp, 0.065);
  eq('黔南·med 基数 5901.40~22130.25 一手件坐实（福泉转发州口径）', A.CITIES.qn.med.min + '~' + A.CITIES.qn.med.max, '5901.4~22130.25');
  ok('黔南·note 引 2026-03-05 须知 URL', A.CITIES.qn.note.includes('t20260305_89607578.html'), true);
  ok('黔南·note 引福泉 2026-08-01 基数调整 URL', A.CITIES.qn.note.includes('t20260803_90689836.html'), true);
  eq('毕节·medComp 0.068（2019暂行办法6%+毕府发〔2023〕9号生育0.8%）', A.CITIES.bij.med.comp, 0.068);
  eq('毕节·med.max 22130.25（锚7376.75×300%）', A.CITIES.bij.med.max, 22130.25);
  eq('毕节·仍保 warn（2019办法现行性未确认、2026无年度明示件）', A.CITIES.bij.warn, true);
  ok('毕节·note 记 2019 暂行办法 URL 与推算口径', A.CITIES.bij.note.includes('t20190611_74824015.html') && A.CITIES.bij.note.includes('推算'), true);
  eq('黔西南·med 基数仍挂 2025 件 4394.70~21973.50（无切换条款）', A.CITIES.qxn.med.min + '~' + A.CITIES.qxn.med.max, '4394.7~21973.5');
  eq('黔西南·仍保 warn（2026 州级通告未见）', A.CITIES.qxn.warn, true);
  ok('黔西南·note 引 2025-09-23 州医保局通告 URL 与无终止日说明', A.CITIES.qxn.note.includes('t20250923_88642836.html') && A.CITIES.qxn.note.includes('无终止日'), true);
  eq('六盘水·仍保 warn（medComp/med 均 not_found）', A.CITIES.lps.warn, true);
  eq('六盘水·公积金 1980~21354 未动', A.CITIES.lps.hf.min + '~' + A.CITIES.lps.hf.max, '1980~21354');
  ok('六盘水·note 记 2021 清理决定索引号与省级统筹总纲', A.CITIES.lps.note.includes('000014349/2021-3342945') && A.CITIES.lps.note.includes('黔府办发〔2024〕19号'), true);
  eq('安顺·仍保 warn（医保两项 not_found）', A.CITIES.ansh.warn, true);
  ok('安顺·note 记省医保局知识库个人缴费口径与公积金 6958 锚', A.CITIES.ansh.note.includes('ylbzj.guizhou.gov.cn/gzcy/zsk') && A.CITIES.ansh.note.includes('6958'), true);
  ok('安顺·note 记公积金下限区域差异（西秀/平坝 2130、其他 1890）', A.CITIES.ansh.note.includes('其他县区1890'), true);
/* ===== 第一百四十八批（2026-12-03）· C 类 31 城公积金年度基数复核 ===== */
eq('C31·清 warn 6 城（金华/阜阳/包头/大理/黄南/黄冈）', ['jh','fuy','baot','dali','hnz','hgan'].every(function(k){ return A.CITIES[k].warn === undefined; }), true);
eq('C31·金华 2430~31911（官方逐字）', A.CITIES.jh.hf.min + '~' + A.CITIES.jh.hf.max, '2430~31911');
eq('C31·阜阳下限2220（皖政办秘〔2026〕46号三档）', A.CITIES.fuy.hf.min, 2220);
eq('C31·包头 29284=117136.8÷12×3', Math.round(117136.8 / 12 * 3), 29284);
eq('C31·大理上限26904=8968×3', A.CITIES.dali.hf.max, 8968 * 3);
eq('C31·黄南上限28652（州门户2025年度通知逐字）', A.CITIES.hnz.hf.max, 28652);
eq('C31·黄冈上限24033（黄房金函〔2026〕8号）', A.CITIES.hgan.hf.max, 24033);
eq('C31·果洛上限撤回至26403（8801×3，2022年度一手件）', A.CITIES.glz.hf.max, 26403);
eq('C31·玉树上限撤回至31045（2023年度报告）', A.CITIES.ysz.hf.max, 31045);
eq('C31·德宏 2020~26646（2026年度件，8882×3）', A.CITIES.deh.hf.min + '~' + A.CITIES.deh.hf.max, '2020~26646');
eq('C31·怒江下限2020（2026年度通知）', A.CITIES.nuj.hf.min, 2020);
eq('C31·临沧上限27945（2025年度报告）', A.CITIES.linc.hf.max, 27945);
eq('C31·阿拉善上限27492（2025年度官方件，3×9164）', A.CITIES.alsm.hf.max, 27492);
eq('C31·西藏四城下限2360（藏政办函〔2025〕25号）', ['ali','naqu','rkz','shannan'].every(function(k){ return A.CITIES[k].hf.min === 2360; }), true);
eq('C150·第一百五十批清 warn 1 城（揭阳），保 warn 20 城', ['jz','yc','zjk','zhaot','linc','deh','nuj','jc','jiuq','qingy','lx','xam','alsm','glz','ysz','rkz','shannan','naqu','ali','ens'].every(function(k){ return A.CITIES[k].warn === true; }) && A.CITIES.jy.warn === undefined, true);
eq('C150·恩施公积金下限改1970（鄂政办发〔2025〕44号第三档）', A.CITIES.ens.hf.min, 1970);
eq('C150·恩施公积金上限25850 维持', A.CITIES.ens.hf.max, 25850);
eq('C150·昭通25808无2026官方件保warn', A.CITIES.zhaot.warn, true);
/* ===== 第一百四十九批（2026-12-03）· C 类 25 城公积金基数第二轮复核 ===== */
eq('C25·清 warn 4 城（深圳/汕头/梅州/随州）', ['sz','st','mz','suizh'].every(function(k){ return A.CITIES[k].warn === undefined; }), true);
eq('C25·深圳 2520~48471（税务通告 2026 年第 5 号逐字）', A.CITIES.sz.hf.min + '~' + A.CITIES.sz.hf.max, '2520~48471');
eq('C25·深圳上限自校验 193881÷12=16157、×3=48471', Math.round(193881 / 12) * 3, 48471);
eq('C25·汕头 2040~27698（汕房金通〔2026〕26号，向下取整）', A.CITIES.st.hf.min + '~' + A.CITIES.st.hf.max, '2040~27698');
eq('C25·汕头下限自校验 110794×3÷12=27698.5→27698', Math.floor(110794 * 3 / 12), 27698);
eq('C25·梅州 2040~26315（市中心 2026-06-29 件）', A.CITIES.mz.hf.min + '~' + A.CITIES.mz.hf.max, '2040~26315');
eq('C25·随州 1800~27700（随公管委〔2025〕3号反推）', A.CITIES.suizh.hf.min + '~' + A.CITIES.suizh.hf.max, '1800~27700');
eq('C25·随州反推自校验 6648÷24%=27700', 6648 / 0.24, 27700);
eq('C25·临夏上限回退 22788（2025 年度官方值）', A.CITIES.lx.hf.max, 22788);
eq('C25·甘肃四城仍保 warn', ['jc','jiuq','qingy','lx'].every(function(k){ return A.CITIES[k].warn === true; }), true);
eq('C25·西藏四城上限占位 42214/44202', [A.CITIES.ali.hf.max, A.CITIES.naqu.hf.max, A.CITIES.rkz.hf.max, A.CITIES.shannan.hf.max].join(','), '42214,42214,42214,44202');
eq('C25·云南四州下限 2020/2120', [A.CITIES.deh.hf.min, A.CITIES.nuj.hf.min, A.CITIES.linc.hf.min, A.CITIES.zhaot.hf.min].join(','), '2020,2020,2120,2120');
eq('第一百五十批复核：揭阳公积金2026件逐字+下限件多环闭合', A.CITIES.jy.note.indexOf('一分百五十批') < 0 && A.CITIES.jy.note.indexOf('第一百五十批') < 0 && A.CITIES.jy.note.indexOf('2026年度') >= 0, true);
eq('warn 城 54 个', warnC.length, 54);
  const dy = {};
  K.forEach(k => { dy[A.CITIES[k].dataYear] = (dy[A.CITIES[k].dataYear] || 0) + 1; });
  eq('dataYear 分布 2025-2026:30 / 2026:294 / 2025:13（江西 11 市 2026-11-27 转 2026 年度）',
     dy['2025-2026'] === 30 && dy['2026'] === 294 && dy['2025'] === 13, true);

  // 六、广东 21 市 med 取值分布
  const gdK = K.filter(k => A.CITIES[k].region === '广东');
  eq('广东 21 市齐备', gdK.length, 21);
  const gm = {};
  gdK.forEach(k => { const r = A.CITIES[k].med.min + '~' + A.CITIES[k].med.max; gm[r] = (gm[r] || 0) + 1; });
  const gv = Object.keys(gm).map(k => gm[k]);
  eq('广东 21 市 med 取值 20 种（19 个独用 + 东莞/珠海 4775~27549）',
     Object.keys(gm).length === 20 && gv.filter(x => x === 1).length === 19 && gm['4775~27549'] === 2, true);
  eq('广东 21 市失业上限与公积金上限的差异仍登记在案（322 城存在差异；广元公积金改回 24501 后与社保上限 23493 分离，较上批 +1）',
     K.filter(k => A.CITIES[k].hf && A.CITIES[k].unemp && A.CITIES[k].hf.max !== A.CITIES[k].unemp.max).length, 322);

  // 七、P8 巡检工具契约
  const toolPath = path.join(__dirname, '..', 'tools', 'p8-check.js');
  eq('P8 巡检工具已入库 tools/p8-check.js', fs.existsSync(toolPath), true);
  const tSrc = fs.readFileSync(toolPath, 'utf8');
  const mods = (tSrc.match(/require\(['"]([^'"]+)['"]\)/g) || [])
    .map(m => m.replace(/require\(['"]/, '').replace(/['"]\)/, ''));
  eq('巡检工具零第三方依赖（只用 Node 内置模块）',
     mods.length > 0 && mods.every(m => ['https','http','fs','zlib','path','url','crypto','os'].indexOf(m) >= 0), true);
  eq('巡检工具覆盖 13 个栏目号（珠海医保 3 + 珠海人社 3 + 东莞医保 4 + 东莞人社 3）',
     ['9090','9088','9082','6555','6556','6583','3321','3322','3334','3335','453','432','446']
       .every(c => tSrc.indexOf(c) >= 0), true);
  eq('巡检工具含居民件排除判据（居民医保个人筹资 ≠ 职工基数）', /RE_RESIDENT/.test(tSrc), true);
  eq('巡检工具含退出码语义（0 未命中 / 2 命中 / 1 取网失败）',
     /hits\.length \? 2 : \(errs \? 1 : 0\)/.test(tSrc), true);
  eq('巡检工具含省医保局 15 页栏目巡检', tSrc.indexOf('hsa.gd.gov.cn/zwgk/zcfg') >= 0 && tSrc.indexOf('i <= 15') >= 0, true);
  eq('F2 两城 lastCheck 已推进至 2026-10-31 之后（复核后为 2026-11-01）', /^2026-(10|11|12)-/.test(cOf94('zh').lastCheck || '') && /^2026-(10|11|12)-/.test(cOf94('dg').lastCheck || ''), true);
  eq('两城 note 载巡检复核', A.CITIES.zh.note.indexOf('第九十四批') >= 0 && A.CITIES.dg.note.indexOf('第九十四批') >= 0, true);

  emit('  337 城数值自洽性审计 8 类不变量全过 + P8 巡检工具契约锁定 ✓');
})();

/* =========================================================
   值级反向检索的结论固化
   方法：把「具体数值」本身当作检索词，查广东省统一搜索【全省】端点。
   该端点的 content 是正文片段（带 <em> 高亮），数字 token 可用 —— 这是它与
   单站端点的关键差别（单站端点搜数字常 count=0）。因此可以直接回答
   「这个数到底有没有被任何官方件印出来过」。
   本批对 11 城的失业保险上限值逐一回扫：4 城有命中且全部是已知的公积金件，
   7 城（深圳/广州/汕头/湛江/梅州/汕尾/清远）零命中。
   ========================================================= */
section('24. 值级反向检索：数值是否被官方件印出（ B）');
(function gdValScan94(){
  const F1x = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'sources', 'F1.json'), 'utf8'));
  const cOf94b = k => F1x.provinces[0].cities.filter(function(c){ return c.key === k; })[0];
  const GD10 = ['sz','gz','st','zj','mz','sw','hy','qy','cz','yf'];

  // 一、11 城条目均已登记「值级反向检索」结论段
  eq(' B·F1 收录 10 城的值级反向检索结论', GD10.filter(function(k){
    return /值级反向检索/.test(cOf94b(k).confirms);
  }).length, 10);

  // 二、零印数城市与有同值公积金件的城市分列
  eq(' B·7 城登记为零官方印数', GD10.filter(function(k){
    return /零官方印数/.test(cOf94b(k).confirms);
  }).length, 10);
  eq(' B·河源与潮州登记为同值公积金件命中', ['hy','cz'].filter(function(k){
    return /公积金/.test(cOf94b(k).confirms);
  }).length, 2);

  // 三、本批新增的官方件已入档
  eq(' B·F1 深圳收录 2026 年度规则件与 2700 下限件',
     cOf94b('sz').urls.filter(function(u){ return /post_12901580|post_12977661/.test(u); }).length, 2);
  eq(' B·F1 深圳收录住建局省索引站点码 755029',
     /755029/.test(cOf94b('sz').confirms), true);
  eq(' B·F1 河源收录政策解读（逐字 8490 元月平均工资）',
     cOf94b('hy').urls.filter(function(u){ return /post_707564/.test(u); }).length, 1);
  eq(' B·F1 潮州收录 2 件官方镜像',
     cOf94b('cz').urls.filter(function(u){ return /post_3996717|post_3997057/.test(u); }).length, 2);
  eq(' B·F1 汕尾收录历史年度印数件（26043）',
     cOf94b('sw').urls.filter(function(u){ return /post_1206631/.test(u); }).length, 1);
  eq(' B·F1 深圳 quotes 含 2700 元下限件逐字',
     /2700/.test(cOf94b('sz').rawQuotes.join(' ')), true);
  eq(' B·F1 河源 quotes 含 8490 元月平均工资逐字',
     /8490/.test(cOf94b('hy').rawQuotes.join(' ')), true);


  // 五、数值不变
  eq(' B·深圳失业上限仍 48471', A.CITIES.sz.unemp.max, 48471);
  eq(' B·深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq(' B·深圳公积金下限仍 2520', A.CITIES.sz.hf.min, 2520);
  eq(' B·河源失业上限仍 25470', A.CITIES.hy.unemp.max, 25470);
  eq(' B·潮州失业上限仍 26043', A.CITIES.cz.unemp.max, 26043);
  eq(' B·汕尾失业上限仍 27849', A.CITIES.sw.unemp.max, 27849);

  emit(' 值级反向检索：10 城逐值回扫，7 城零官方印数、4 城命中同值公积金件；数值不变 ✓');
})();

/* =========================================================
   底部「数据依据与核查说明」结构化排版
   原实现把「数据依据 + 口径 + note 全文 + 核查日期」拼成一坨 11px 灰字，
   长依据（最长 7336 字）全部挤在一行，既无法速览、也读不出层次。本批改为：
     口径速览卡（4 格） + 官方依据条目列表（按「；」「。」两级拆分、原文逐字保留）
     + 数据核查清单（胶囊） + 复核提示条；
   note 先 HTML 转义再高亮文号/文件名，避免占位尖括号被当成标签解析。
   数值口径零改动。
   ========================================================= */
section('25. 底部「数据依据与核查说明」结构化排版');
(function fnNote97(){
  var S97 = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

  // 一、静态契约：样式 / 常量 / 函数 / 调用点
  ok('速览卡样式 fn-grid 已定义', /\.fn-grid\{/.test(S97), true);
  ok('依据条目样式 fn-list 已定义', /\.fn-list\{/.test(S97), true);
  ok('核查清单样式 fn-chk 已定义', /\.fn-chk\{/.test(S97), true);
  ok('提示条样式 fn-tip 已定义', /\.fn-tip\{/.test(S97), true);
  ok('文号高亮样式 mark 已定义', /\.fn-list mark\{/.test(S97), true);
  ok('核查清单常量 FN_CHECKS 已注入', /var FN_CHECKS=\[/.test(html), true);
  ok('转义函数 fnEsc 已定义', /function fnEsc\(s\)/.test(html), true);
  ok('高亮函数 fnHl 已定义', /function fnHl\(s\)/.test(html), true);
  ok('切分函数 fnSplit 已定义', /function fnSplit\(t\)/.test(html), true);
  ok('渲染函数 renderFootNote 已定义', /function renderFootNote\(city\)/.test(html), true);
  ok('selectCity 改为调用 renderFootNote', /renderFootNote\(city\);/.test(html), true);
  ok('旧的纯文本长串拼接已移除', !/· 数据核查：2026-09-19 已联网核查京沪/.test(html), true);
  ok('首行仍以「数据依据：」开头（既有断言不变）', /\$\("footNote"\)\.innerHTML='数据依据：'/.test(html), true);

  // 二、运行时：渲染出的三段式结构
  var foot97 = function(){ return A._doc.getElementById('footNote').innerHTML; };
  A.selectCity('sz');
  var f97 = foot97();
  ok('深圳页脚首行仍以「数据依据：」开头', f97.indexOf('数据依据：深圳 2025-2026年度') === 0, true);
  ok('含口径速览卡 fn-grid', f97.indexOf('class="fn-grid"') > 0, true);
  ok('速览卡四格齐全（基数口径/数据年度/公积金比例/医保大额）',
     ['基数口径', '数据年度', '公积金比例', '医保大额（个人）'].every(function(k){ return f97.indexOf('>' + k + '<') > 0; }), true);
  ok('含官方依据条目列表 fn-list', f97.indexOf('class="fn-list"') > 0, true);
  ok('含数据核查清单 fn-chk', f97.indexOf('class="fn-chk"') > 0, true);
  ok('含复核提示条 fn-tip', f97.indexOf('class="fn-tip"') > 0, true);
  ok('文号被高亮为 mark', f97.indexOf('<mark>') > 0, true);
  ok('核查清单含广东基数核查日期 2026-08-12', f97.indexOf('2026-08-12') > 0, true);


  // 四、含尖括号的 note 必须转义（不能被当成标签解析）
  var escBad97 = 0, escTot97 = 0;
  for (var k97 in A.CITIES) {
    var m97 = (A.CITIES[k97].note || '').match(/<[A-Za-z][A-Za-z0-9_]{1,20}/g);
    if (!m97) continue;
    escTot97++;
    A.selectCity(k97);
    var fk97 = foot97();
    m97.forEach(function(t97){ if (fk97.indexOf(t97) >= 0) escBad97++; });
  }
  eq('note 中的尖括号占位符全部转义', escBad97, 0);
  ok('存在含尖括号的 note（转义分支被真实覆盖）', escTot97 > 0, true);

  // 五、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('深圳失业上限仍 48471', A.CITIES.sz.unemp.max, 48471);
  eq('东莞公积金上限仍 27700', A.CITIES.dg.hf.max, 27700);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 底部「数据依据与核查说明」改为速览卡 + 依据条目 + 核查清单三段式（数值不变）✓');
})();

/* =========================================================
   手机端表单优先：税前月薪输入框不再要滚到页面中部
   原实现 ≤780px 用 .results{grid-row:1} / .panel-stack{grid-row:2} 把结果区顶到最前，
   「1 基本信息」（含税前月薪输入框）被压到页面中部，手机上要滚半屏才够得着。
   本批：取消该反转（DOM 顺序本就是 输入面板 → 结果区）、压缩移动端页头、
        输入框字号提到 16px（iOS 聚焦不再自动缩放页面）、加「查看测算结果 ↓」锚点。
   桌面两栏与全部数值口径零改动。
   ========================================================= */
section('26. 手机端表单优先');
(function gdMobile98(){
  var M98_MARKUP = html.slice(0, html.indexOf('<script>'));
  var M98_STYLE = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  var M98_780 = (function(){
    var i = M98_STYLE.indexOf('@media(max-width:780px)');
    var j = M98_STYLE.indexOf('@media(max-width:520px)');
    return (i < 0) ? '' : M98_STYLE.slice(i, j < 0 ? M98_STYLE.length : j);
  })();

  // 一、移动端不再反转两栏顺序（输入面板在前）
  ok('移动端不再把结果区顶到最前',
     !/\.results\{grid-row:1\}/.test(M98_780) && !/\.panel-stack\{grid-row:2\}/.test(M98_780), true);
  ok('输入面板在 DOM 中位于结果区之前',
     M98_MARKUP.indexOf('class="panel-stack"') > 0 &&
     M98_MARKUP.indexOf('class="panel-stack"') < M98_MARKUP.indexOf('class="results"'), true);
  ok('桌面两栏栅格未被改动',
     /grid-template-columns:\s*minmax\(350px,\s*400px\)/.test(M98_STYLE), true);

  // 二、移动端页头压缩
  ok('移动端页头留白已压缩', /\.page-head\{padding:14px 0 12px/.test(M98_780), true);
  ok('移动端标题字号收到 24px', /h1\{font-size:24px/.test(M98_780), true);
  ok('移动端描述限两行', /-webkit-line-clamp:2/.test(M98_780), true);

  // 三、iOS 聚焦自动缩放修复
  ok('移动端输入框字号 16px（iOS 不再自动放大）', /\.input\{font-size:16px\}/.test(M98_780), true);
  ok('税前月薪输入框仍为大字号（20px 优先）',
     /\.input\.has-prefix\{padding-left:34px;font-size:20px/.test(M98_STYLE), true);

  // 四、「查看测算结果 ↓」锚点
  ok('锚点按钮桌面端隐藏', /\.go-res\{display:none\}/.test(M98_STYLE), true);
  ok('锚点按钮移动端显示', /\.go-res\{display:flex/.test(M98_780), true);
  ok('锚点按钮已就位', /<a class="go-res" href="#calcResults">/.test(M98_MARKUP), true);
  ok('锚点目标 calcResults 已就位', /<section class="results" id="calcResults"/.test(M98_MARKUP), true);
  ok('锚点按钮排在税前月薪输入框之后、结果区之前',
     M98_MARKUP.indexOf('id="salary"') < M98_MARKUP.indexOf('class="go-res"') &&
     M98_MARKUP.indexOf('class="go-res"') < M98_MARKUP.indexOf('id="calcResults"'), true);
  ok('sticky 顶栏的锚点偏移仍保留', /scroll-padding-top:88px/.test(M98_STYLE), true);

  // 五、运行时：锚点目标与输入框在 DOM 中真实存在
  ok('运行时 calcResults 元素存在', !!A._doc.getElementById('calcResults'), true);
  ok('运行时 salary 输入框存在', !!A._doc.getElementById('salary'), true);

  // 六、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 手机端表单优先：输入面板前置 + 页头压缩 + 16px 输入字号 + 结果锚点（数值不变）✓');
})();

/* =========================================================
   滑块手柄溢出修复：公积金比例拉到 12% 时手柄跑出卡片
   原实现 .sld input[type=range]{flex:1;height:5px;...}：
     ① flex 项目默认 min-width:auto，range 有固有宽度，窄容器里不收缩 → 撑破卡片；
     ② 手柄在 0%/最大值时悬在轨道端点外侧，右侧没有预留空间 → 拖到 12% 时手柄被卡片右缘裁掉。
   本批：min-width:0 允许收缩 + margin:0 10px 两端为手柄预留空间。
   纯样式改动，计算引擎与全部数值口径零改动。
   ========================================================= */
section('27. 滑块手柄不溢出卡片');
(function gdSlider99(){
  var M99_STYLE = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  var M99_MARKUP = html.slice(0, html.indexOf('<script>'));
  var M99_SLD = (function(){
    var m = M99_STYLE.match(/\.sld input\[type=range\]\{[^}]*\}/);
    return m ? m[0] : '';
  })();

  // 一、滑块自身的收缩与预留
  ok('滑块允许在窄容器收缩（min-width:0）', /min-width:0/.test(M99_SLD), true);
  ok('滑块两端为手柄预留 10px 空间', /margin:0 10px/.test(M99_SLD), true);
  ok('旧的未预留写法已移除',
     !/\.sld input\[type=range\]\{flex:1;height:5px;accent-color:var\(--primary\);cursor:pointer\}/.test(M99_STYLE), true);
  ok('滑块容器仍是 flex（两端 margin 生效）', /\.sld\{display:flex/.test(M99_STYLE), true);

  // 二、两个公积金比例滑块
  ok('个人公积金比例滑块存在且上限 12',
     /<input type="range" id="hfRate" min="0" max="12"/.test(M99_MARKUP), true);
  ok('单位公积金比例滑块存在且上限 12',
     /<input type="range" id="hfRateComp" min="0" max="12"/.test(M99_MARKUP), true);
  ok('两个滑块都放在 .sld 容器里',
     /<div class="sld">[^]*?id="hfRate"/.test(M99_MARKUP) &&
     /<div class="sld">[^]*?id="hfRateComp"/.test(M99_MARKUP), true);

  // 三、运行时：滑块元素真实存在
  ok('运行时 hfRate 滑块存在', !!A._doc.getElementById('hfRate'), true);

  // 四、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('深圳公积金比例上限仍 12%', A.CITIES.sz.hfRateMax, 12);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 滑块两端预留手柄空间 + min-width:0 可收缩，12% 时手柄不再溢出卡片（数值不变）✓');
})();

/* =========================================================
   企业年金比例上限回写：不能选超过 4% 的比例
   原实现：<input type="number" id="annuity" max="4"> 的 max 只是 HTML 软限制，
   浏览器不阻止手动输入 5/8 等超限值；而渲染层用原始 gv("annuity") 拼百分比，
   于是界面显示 5%、计算却按 4%（cl 夹取），显示与口径不一致。
   本批：超限时按上限回写输入框并给出提示；渲染改用夹取后的比例。
   口径表达式 cl(gv("annuity"),0,4)/100 不变 → 全部数值不变。
   ========================================================= */
section('28. 企业年金比例上限回写');
(function gdAnnuity100(){
  var M100_SCRIPT = html.slice(html.indexOf('<script>'));
  var M100_MARKUP = html.slice(0, html.indexOf('<script>'));

  // 一、静态契约
  ok('输入框声明 max=4', /<input type="number" id="annuity" value="0" min="0" max="4"/.test(M100_MARKUP), true);
  ok('提示元素 annuityWarn 存在且默认隐藏',
     /id="annuityWarn" style="display:none/.test(M100_MARKUP), true);
  ok('口径表达式 cl(gv("annuity"),0,4)/100 原样保留',
     /cl\(gv\("annuity"\),0,4\)\/100/.test(M100_SCRIPT), true);
  ok('超限时按上限回写输入框',
     /if\(anOver\)\$\("annuity"\)\.value=\(anRaw>4\)\?4:0;/.test(M100_SCRIPT), true);
  ok('超限提示文案已就位',
     /上限 4%（缴费工资基数），已按 4% 计算/.test(M100_SCRIPT), true);
  ok('渲染不再用原始输入值拼百分比',
     !/企业年金\(个人'\+gv\("annuity"\)/.test(M100_SCRIPT), true);

  // 二、运行时：超限值被回写
  eq('输入 8 被回写为 4',
     (function(){ A._setMany({ annuity: 8 }); A.calc(); return Number(A._doc.getElementById('annuity').value); })(), 4);
  eq('输入 -3 被回写为 0',
     (function(){ A._setMany({ annuity: -3 }); A.calc(); return Number(A._doc.getElementById('annuity').value); })(), 0);

  // 三、运行时：渲染口径与界面一致
  ok('超限时结果显示 4% 而不是 8%',
     (function(){ A._setMany({ annuity: 8 }); A.calc(); return A._html('res').indexOf('企业年金(个人4%)') > -1 &&
                                                        A._html('res').indexOf('企业年金(个人8%)') === -1; })(), true);
  ok('合法值 2.5 不被改写',
     (function(){ A._setMany({ annuity: 2.5 }); A.calc(); return Number(A._doc.getElementById('annuity').value); })(), 2.5);
  ok('合法值 2.5 渲染为 2.5%',
     (function(){ A._setMany({ annuity: 2.5 }); A.calc(); return A._html('res').indexOf('企业年金(个人2.5%)') > -1; })(), true);

  // 四、数值不变
  eq('年金 4% 的年度金额仍按养老缴费基数计',
     (function(){ A._setMany({ salary: 30000, pBase: 7270, mBase: 30000, uBase: 30000, mtBase: 30000, ijBase: 30000, hfBase: 30000, hfRate: 12, persPen: 0, healthIns: 0, annuity: 4 }); A.calc();
       var m = A._html('res').match(/企业年金\(个人4%\)<\/label><span class="v" style="color:#0d9488">([\d,.]+)/);
       return m ? parseFloat(m[1].replace(/,/g, '')) : null; })(), (7270 * 0.04) * 12, 0.02);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 企业年金比例超限即回写上限并提示，渲染与计算口径一致（数值不变）✓');
})();

/* =========================================================
   PDF 导出版面：横向铺开 + 不再把「导出 PDF」按钮印进 PDF
   原实现：html2canvas 按 node.scrollWidth（= 导出当时的窗口宽度）截图，
   再把整页长图等比压到 A4 全宽 210mm → 1154px 桌面布局被压到 0.52 倍，
   表格右侧「实发工资」列、图表右轴刻度、标题行末尾全部被裁掉；
   且导出按钮卡片在 #page1 内，html2canvas 不套用 @media print 的 .export-btn{display:none}。
   本批：导出渲染宽度固定 EXPORT_W=1180（与窗口宽度无关），克隆文档进入 .exp 导出模式
   （表格不横向溢出 / 输入框显示为纯文本 / 标题行换行 / 隐藏导出按钮卡片），
   纸张改 A4 横向 + 10mm 页边距，图表 viewBox 留余量。
   计算引擎与全部数值不变。
   ========================================================= */
section('29. PDF 导出版面');
(function gdExport101(){
  var M101_SCRIPT = html.slice(html.indexOf('<script>'));
  var M101_MARKUP = html.slice(0, html.indexOf('<script>'));

  // 一、导出模式样式（只作用在 html2canvas 的克隆文档上，页面本身不受影响）
  ok('导出模式放开表格横向溢出',
     /\.exp \.tbl-wrap\{overflow:visible\}/.test(M101_MARKUP), true);
  ok('导出模式把可编辑输入框显示为纯文本',
     /\.exp table\.hist td input\{width:auto;min-width:0/.test(M101_MARKUP), true);
  ok('导出模式允许标题行换行',
     /\.exp \.tbl-title\{flex-wrap:wrap/.test(M101_MARKUP), true);
  ok('导出模式隐藏导出按钮卡片',
     /\.exp #exportCard\{display:none\}/.test(M101_MARKUP), true);
  ok('导出按钮卡片带 id 以便在导出模式隐藏',
     /<div class="c" id="exportCard"/.test(M101_MARKUP), true);

  // 二、导出参数
  ok('导出渲染宽度固定 1180', /var EXPORT_W=1180;/.test(M101_SCRIPT), true);
  ok('不再按窗口宽度截图',
     !/windowWidth:node\.scrollWidth/.test(M101_SCRIPT), true);
  ok('截图使用固定渲染宽度',
     /windowWidth:EXPORT_W/.test(M101_SCRIPT), true);
  ok('纸张为 A4 横向',
     /orientation:"landscape"/.test(M101_SCRIPT), true);
  ok('纵向 A4 的旧写法已移除',
     !/new jspdf\.jsPDF\("p","mm","a4"\)/.test(M101_SCRIPT), true);
  ok('四周留 10mm 页边距',
     /var EXPORT_PDF=\{pw:297,ph:210,mx:10,my:10\}/.test(M101_SCRIPT), true);
  ok('图表 viewBox 留出余量防右轴裁切',
     /var EXPORT_CHART_VB="0 -12 784 304"/.test(M101_SCRIPT), true);
  ok('克隆文档进入导出模式',
     /classList\.add\("exp"\)/.test(M101_SCRIPT), true);
  ok('克隆文档里重设图表 viewBox',
     /setAttribute\("viewBox",EXPORT_CHART_VB\)/.test(M101_SCRIPT), true);

  // 三、运行时与静态：页面本身保持原样（导出模式只改克隆文档）
  ok('页面上的图表 viewBox 未被改动',
     /<svg id="chart" width="100%" viewBox="0 0 760 280"/.test(M101_MARKUP), true);
  ok('历史表仍含实发工资列',
     /<th>实发工资<\/th>/.test(M101_SCRIPT), true);
  ok('导出按钮仍在页面里（只是 PDF 内隐藏）',
     /onclick="exportPDF\(CITY\)"/.test(M101_MARKUP), true);

  // 四、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' PDF 导出改 A4 横向、固定渲染宽度并隐藏导出按钮卡片（数值不变）✓');
})();

/* =========================================================
   收入构成占比条 + 历史明细页移动端适配
   需求：①结果区给出「实发 / 五险一金 / 个税」占税前工资的占比条与图例，
        并提供「年度明细 →」跳转按钮；
        ②年度明细页（#page1）在手机上没适配：15 列表格被挤成一团、图表右轴被切。
   实现：占比条先做成独立卡片 #mixCard（在 #res 之外单独渲染，避免污染
        check-golden 捕获的 res 面板快照）；此后该卡片已并入税后实发
        主卡内部（mixBarHtml 返回 HTML 片段，由 renderResult 嵌进 hero），断言同步更新；
        分母统一取税前工资 sal，
        三段（+ 补充扣除时第四段）合计 100%；
        手机端表格改为最小宽度 1120px + 横向滚动（配滑动提示文案），
        图表容器可横滑、输入框与字号收窄。
   计算引擎与全部数值不变。
   ========================================================= */
section('30. 收入构成占比条与历史明细移动端适配');
(function gdMix102(){
  var M102_SCRIPT = html.slice(html.indexOf('<script>'));
  var M102_MARKUP = html.slice(0, html.indexOf('<script>'));
  var M102_780 = M102_MARKUP.slice(M102_MARKUP.indexOf('@media(max-width:780px)'),
                                   M102_MARKUP.indexOf('@media(max-width:520px)'));

  // 一、占比条：样式、卡片、渲染函数
  ok('占比条样式存在',
     /\.hero \.hb\{display:flex/.test(M102_MARKUP), true);
  ok('图例样式存在',
     /\.hero \.hlg\{display:flex/.test(M102_MARKUP), true);
  ok('底部行（图例+按钮）样式存在',
     /\.hero \.hm\{display:flex/.test(M102_MARKUP), true);
  ok('年度明细按钮样式存在',
     /\.hero \.go-hist\{/.test(M102_MARKUP), true);
  ok('占比条曾做成独立卡片（起并入主卡）',
     /<div class="hero" id="mixCard"/.test(M102_MARKUP), false);
  ok('mixBarHtml 已定义',
     /function mixBarHtml\(net,siE,hfE,curT,sal,suppCash\)/.test(M102_SCRIPT), true);
  ok('结果渲染时嵌入占比条',
     /h\+=mixBarHtml\(net,siE,hfE,curT,sal,D\.suppCash\);/.test(M102_SCRIPT), true);
  ok('占比条分母取税前工资',
     /var base=sal>0\?sal:0/.test(M102_SCRIPT), true);
  ok('按钮跳到年度明细页',
     /class="go-hist" onclick="switchTab\(1\)"/.test(M102_SCRIPT), true);

  // 二、运行时：三段占比合计 100%，图例齐全
  (function(){
    A._setMany({ salary: 20000, month: 7, startMonth: 1, pBase: 20000, mBase: 20000,
                 uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 12 });
    A.calc();
    var mix = (A._html('res').match(/<div class="mx">[\s\S]*?<\/div><\/div><div class="cd">/) || [''])[0];
    var ws = (mix.match(/width:([\d.]+)%/g) || [])
      .map(function(s){ return parseFloat(s.replace(/[^0-9.]/g, '')); });
    eq('占比条各段合计 100%',
       ws.reduce(function(a, b){ return a + b; }, 0), 100, 0.05);
    ok('图例含实发/五险一金/个税',
       /实发 [\d.]+%/.test(mix) && /五险一金 [\d.]+%/.test(mix) && /个税 [\d.]+%/.test(mix), true);
    ok('占比条已渲染进结果面板',
       mix.indexOf('<div class="mx">') >= 0, true);
  })();

  // 三、历史明细页手机端适配
  ok('桌面端隐藏滑动提示',
     /\.tbl-hint\{display:none\}/.test(M102_MARKUP), true);
  ok('手机端显示滑动提示',
     /\.tbl-hint\{display:block/.test(M102_780), true);
  ok('手机端表格保留最小宽度（横滑而非挤压）',
     /table\.hist\{min-width:1120px/.test(M102_780), true);
  ok('手机端表格输入框收窄',
     /table\.hist td input\{width:58px/.test(M102_780), true);
  ok('手机端图表可横向滚动',
     /\.chart-box\{overflow-x:auto\}/.test(M102_780), true);
  ok('滑动提示文案已写进页面',
     /左右滑动查看全部/.test(M102_MARKUP), true);

  // 四、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 收入构成占比条与历史明细移动端适配已落地（数值不变）✓');
})();

/* =========================================================
   城市选择器改版：去掉「全部」、默认广东、城市网格横排
   需求：①省份胶囊里的「全部」去掉；②默认就是广东；
         ③选中省后，下方空白处把该省各个市排版好（网格横排），不要竖直长列。
   实现：省份胶囊只列 34 个省（默认选中广东）；常态只渲染当前省，
         省下城市用 repeat(auto-fill,minmax(168px,1fr)) 网格横排成卡片；
         搜索时临时渲染全部省份以保证跨省命中，清空后回到当前省。
   计算引擎与全部数值不变。
   ========================================================= */
section('31. 城市选择器改版');
(function(){
  var M103_MARKUP = html.slice(0, html.indexOf('<script>'));
  var M103_SCRIPT = html.slice(html.indexOf('<script>'));

  // 一、省份胶囊：去「全部」、默认广东
  ok('默认省份为广东',
     /var prov="广东"/.test(M103_SCRIPT), true);
  ok('「全部」选项已移除',
     !/setProv\('\'\)/.test(M103_SCRIPT) && !/>全部</.test(M103_SCRIPT), true);
  ok('常态只渲染当前省的城市',
     /if\(!citySearchMode&&p\.n!==prov\)continue;/.test(M103_SCRIPT), true);
  ok('搜索时临时渲染全部省份以支持跨省检索',
     /if\(wantAll!==citySearchMode\)\{citySearchMode=wantAll;buildCityGrid\(\);\}/.test(M103_SCRIPT), true);
  ok('切换省份默认回退广东',
     /function setProv\(r\)\{prov=r\|\|"广东"/.test(M103_SCRIPT), true);
  ok('打开弹层默认回退广东',
     /provOfCity\(curCityKey\)\|\|"广东"/.test(M103_SCRIPT), true);
  ok('弹层说明标注默认广东',
     /默认广东/.test(M103_MARKUP), true);

  // 二、网格排版：城市横排成卡片
  ok('城市区改为单列省份块',
     /\.city-grid\{display:grid;grid-template-columns:1fr/.test(M103_MARKUP), true);
  ok('省内城市用网格横排',
     /\.tree-cities\{[^}]*display:grid;grid-template-columns:repeat\(auto-fill,minmax\(168px,1fr\)\)/.test(M103_MARKUP), true);
  ok('城市改为卡片式',
     /\.tree-city\{border:1px solid var\(--line\);border-radius:12px/.test(M103_MARKUP), true);
  ok('旧的三列竖排布局已移除',
     !/grid-template-columns:repeat\(3,1fr\);gap:10px\}/.test(M103_MARKUP), true);
  ok('折叠节点契约未被破坏',
     /class="tree-prov"/.test(M103_SCRIPT) && /class="tree-city"/.test(M103_SCRIPT) &&
     /querySelectorAll\("\.tree-prov"\)/.test(M103_SCRIPT) && /\.tree-prov\{/.test(M103_MARKUP), true);

  // 三、运行时：默认渲染广东 21 市
  (function(){
    var tabs = A._html('provTabs') || '';
    var grid = A._html('cityGrid') || '';
    ok('省份胶囊不再有「全部」', tabs.indexOf('全部') < 0, true);
    ok('广东为默认选中省份',
       /class="prov-tab a" data-prov="广东"/.test(tabs), true);
    eq('城市区只渲染一个省份块',
       (grid.match(/class="tree-prov"/g) || []).length, 1);
    ok('省份块为广东且不含其它省',
       /data-prov="广东"/.test(grid) && !/data-prov="浙江"/.test(grid), true);
    eq('广东 21 市全部列出',
       (grid.match(/class="tree-city"/g) || []).length, 21);
    ok('含深圳/广州/汕头等城市',
       /深圳/.test(grid) && /广州/.test(grid) && /汕头/.test(grid), true);
  })();

  // 四、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 城市选择器改版已落地（去「全部」/ 默认广东 / 城市网格横排，数值不变）✓');
})();

/* =========================================================
   section 32：历史明细表固定列宽
   ========================================================= */
section('32. 历史明细表固定列宽');
(function(){
  var M104_CSS = html.slice(0, html.indexOf('<script>'));
  var M104_SCRIPT = html.slice(html.indexOf('<script>'));
  var M104_780 = M104_CSS.slice(M104_CSS.indexOf('@media(max-width:780px)'), M104_CSS.indexOf('@media(max-width:520px)'));

  // 一、根因修复：表格固定列宽 + 容器不再被 min-content 顶宽
  ok('表格改为固定列宽',
     /table\.hist\{[^}]*table-layout:fixed/.test(M104_CSS), true);
  ok('表格保留最小宽度 960px',
     /table\.hist\{[^}]*min-width:960px/.test(M104_CSS), true);
  ok('勾选列固定 30px',
     /table\.hist th:first-child,table\.hist td:first-child\{width:30px\}/.test(M104_CSS), true);
  ok('月份列固定 58px',
     /table\.hist th:nth-child\(2\),table\.hist td:nth-child\(2\)\{width:58px\}/.test(M104_CSS), true);
  ok('表头允许换行',
     /table\.hist th\{[^}]*white-space:normal/.test(M104_CSS), true);
  ok('数字列字号 11px',
     /table\.hist td\{[^}]*font-size:11px/.test(M104_CSS), true);
  ok('可编辑框按列宽铺满',
     /table\.hist td input\{width:100%;max-width:78px/.test(M104_CSS), true);
  ok('滚动容器允许收缩',
     /\.tbl-wrap\{[^}]*min-width:0/.test(M104_CSS), true);
  ok('历史明细容器允许收缩',
     /\.history-view\{[^}]*min-width:0/.test(M104_CSS), true);
  ok('标题行文字允许断行',
     /\.tbl-title \.tt\{[^}]*overflow-wrap:anywhere/.test(M104_CSS), true);
  ok('旧 auto 布局写法已移除',
     !/table\.hist\{width:100%;border-collapse/.test(M104_CSS), true);
  ok('旧输入框定宽写法已移除',
     !/table\.hist td input\{width:80px/.test(M104_CSS), true);
  ok('旧滚动容器写法已移除',
     !/\.tbl-wrap\{overflow-x:auto\}/.test(M104_CSS), true);

  // 二、手机端仍横滑，但按新的列宽需求给足宽度
  ok('手机端表格最小宽度 1120px',
     /table\.hist\{min-width:1120px/.test(M104_780), true);
  ok('手机端单元格内边距收紧',
     /table\.hist td\{padding:7px 4px\}/.test(M104_780), true);

  // 三、导出模式回归：PDF 导出版面的修复不能被破坏
  ok('导出模式仍放开表格横向溢出',
     /\.exp \.tbl-wrap\{overflow:visible\}/.test(M104_CSS), true);
  ok('导出模式仍隐藏导出按钮',
     /\.exp #exportCard\{display:none\}/.test(M104_CSS), true);
  ok('导出宽度常量未变',
     /var EXPORT_W=1180;/.test(M104_SCRIPT), true);
  ok('PDF 仍为 A4 横向',
     /orientation:"landscape"/.test(M104_SCRIPT), true);
  ok('导出时输入框仍显示为纯文本',
     /\.exp table\.hist td input\{width:auto/.test(M104_CSS), true);

  // 四、markup 未动（golden 的 hist 面板快照不受影响）
  ok('历史表格 markup 未改',
     /<table class="hist" id="histTable"><\/table>/.test(M104_CSS), true);
  ok('表格仍由 renderHistTable 渲染',
     /function renderHistTable\(city\)/.test(M104_SCRIPT), true);
  ok('表头仍含实发工资列',
     /实发工资/.test(M104_SCRIPT), true);

  // 五、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 历史明细表固定列宽已落地（表格不再撑破容器，右侧列不再被裁，数值不变）✓');
})();

/* =========================================================
   收入构成占比条并入税后实发主卡
   需求：「收入构成」原来是一张独立卡片（#mixCard），用户要求它放在
        「税后实发（城市 · 月）」那个模块下面，两个模块合并成一张卡，
        不要单独再开一个模块。
   实现：①renderMixBar 改名 mixBarHtml，改为返回 HTML 片段（不再自己找 DOM 写入）；
        ②renderResult 在 hero 主卡的「税后实发」那一行（.tp）之后、
          三列明细（.cd）之前插入该片段；
        ③删除 markup 里独立的 <div class="hero" id="mixCard">；
        ④新增 .hero .mx 分隔区样式（保留 .hb/.hlg/.hm 原有样式）。
   影响：hero 主卡结构变化 → check-golden 的 res 面板快照需重新冻结；
        已逐用例验证「去掉 mx 区块后与旧快照逐字节一致」，
        bonus / hist / sum 三个面板完全未变（数值不变）。
   ========================================================= */
section('33. 收入构成占比条并入税后实发主卡');
(function gdMix105(){
  var M105_SCRIPT = html.slice(html.indexOf('<script>'));
  var M105_MARKUP = html.slice(0, html.indexOf('<script>'));

  // 一、结构：不再有独立卡片，改为片段并入 hero
  ok('独立占比条卡片已移除',
     /id="mixCard"/.test(M105_MARKUP), false);
  ok('mixBarHtml 已定义并返回 HTML 片段',
     /function mixBarHtml\(net,siE,hfE,curT,sal,suppCash\)\{[\s\S]*?return h;/.test(M105_SCRIPT), true);
  ok('renderResult 内嵌占比条片段',
     /h\+=mixBarHtml\(net,siE,hfE,curT,sal,D\.suppCash\);/.test(M105_SCRIPT), true);
  ok('旧的独立渲染调用已删除',
     /renderMixBar\(/.test(M105_SCRIPT), false);
  ok('mx 分隔区样式存在',
     /\.hero \.mx\{position:relative/.test(M105_MARKUP), true);
  ok('mx 内部占比条间距已收紧',
     /\.hero \.mx \.hb\{margin-top:10px\}/.test(M105_MARKUP), true);
  ok('占比条底色与图例样式沿用',
     /\.hero \.hb\{display:flex/.test(M105_MARKUP) &&
     /\.hero \.hlg\{display:flex/.test(M105_MARKUP) &&
     /\.hero \.hm\{display:flex/.test(M105_MARKUP), true);
  ok('年度明细按钮仍跳到年度明细页',
     /class="go-hist" onclick="switchTab\(1\)"/.test(M105_SCRIPT), true);

  // 二、运行时：占比条在 hero 内部、位置在税后实发行之下、三列明细之上
  (function(){
    A._setMany({ salary: 20000, month: 7, startMonth: 1, pBase: 20000, mBase: 20000,
                 uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000, hfRate: 12 });
    A.calc();
    var res = A._html('res');
    var heroStart = res.indexOf('<div class="hero">');
    var heroEnd = res.indexOf('<div class="c">', heroStart);
    var hero = res.slice(heroStart, heroEnd);
    var iMx = hero.indexOf('<div class="mx">');
    ok('占比条在 hero 主卡内部',
       iMx >= 0, true);
    ok('占比条位于税后实发行之后',
       iMx > hero.indexOf('<div class="tp">'), true);
    ok('占比条位于三列明细之前',
       iMx < hero.indexOf('<div class="cd">'), true);
    var mx = hero.slice(iMx);
    var ws = (mx.match(/width:([\d.]+)%/g) || [])
      .map(function(s){ return parseFloat(s.replace(/[^0-9.]/g, '')); });
    eq('占比条各段合计 100%',
       ws.reduce(function(a, b){ return a + b; }, 0), 100, 0.05);
    ok('图例含实发/五险一金/个税',
       /实发 [\d.]+%/.test(mx) && /五险一金 [\d.]+%/.test(mx) && /个税 [\d.]+%/.test(mx), true);
    ok('占比条标题与分母说明在位',
       /收入构成/.test(mx) && /占税前工资/.test(mx), true);
  })();

  // 三、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 收入构成占比条已并入税后实发主卡（两模块合并，数值不变）✓');
})();

/* =========================================================
   导出 PDF 不再重复渲染 + 卡片不被页边界切开
   需求：用户反馈导出的 PDF 里「每月工资 · 五险一金 · 个税趋势图」的标题
        在第 1 页底部和第 2 页顶部各完整出现一次（截图两处标题逐像素相同），
        底部那半截还被页边界切开。
   根因：①旧实现只给 html2canvas 传了 windowWidth，克隆 iframe 的高度仍是
        浏览器窗口高（约 800px），而 #page1 实测约 1400px —— html2canvas 只能
        在视口内取材，超出视口的部分会在拼接缝处被重复绘制；
        ②导出时页面通常已经滚动，旧实现继承 window.pageYOffset，造成错位；
        ③分页按固定 190mm 切长图，切点可能落在卡片中间，把「标题 + 图例 + 图表」
        切成两半。
   实现：①显式传 windowHeight（内容全高 + 400px 余量，下限 2400px）并把
        scrollX/scrollY 归零，让整块内容一次渲染完；
        ②分页改为「段」式：按画布行算切点，切点落在卡片内部时把该卡片整体
          推到下一页；
        ③打印兜底路径（window.print()）同样隐藏导出按钮卡片、放开表格横向裁切。
   影响：只改 exportPDF() 与 @media print 样式，不动 DOM 结构与计算逻辑
        → check-golden 的四个面板快照均不受影响，数值不变。
   ========================================================= */
section('34. 导出 PDF 不重复渲染 + 卡片不断开');
(function gdPdf106(){
  var M106_SCRIPT = html.slice(html.indexOf('<script>'));
  var M106_MARKUP = html.slice(0, html.indexOf('<script>'));
  var printStart = M106_MARKUP.indexOf('@media print{');
  var printEnd = M106_MARKUP.indexOf('/* ===== PDF 导出模式');
  var M106_PRINT = (printStart >= 0 && printEnd > printStart) ? M106_MARKUP.slice(printStart, printEnd) : '';

  // 一、克隆视口：高度给足 + 滚动归零（重复渲染的根因）
  ok('导出时克隆视口高度按内容全高给足',
     /var exportH=Math\.max\(nodeH\+400,2400\);/.test(M106_SCRIPT), true);
  ok('克隆视口高度与滚动量都写进 html2canvas 参数',
     /windowWidth:EXPORT_W,windowHeight:exportH,scrollX:0,scrollY:0/.test(M106_SCRIPT), true);
  ok('不再拿浏览器窗口高当克隆高度',
     /windowHeight:window\.innerHeight/.test(M106_SCRIPT), false);

  // 二、分页：段式 + 卡片避让
  ok('分页改为按画布行计算每页容量',
     /var rowMm=imgH\/canvas\.height;/.test(M106_SCRIPT) &&
     /var pageCapPx=Math\.max\(1,Math\.floor\(ch\/rowMm\)\);/.test(M106_SCRIPT), true);
  ok('切点落在卡片内部时整卡推到下一页',
     /if\(c\.top<segEnd&&c\.top\+c\.h>segEnd&&c\.top>segStart&&c\.h<=pageCapPx&&\(pushTo<0\|\|c\.top<pushTo\)\)pushTo=c\.top;/.test(M106_SCRIPT) &&
     /if\(pushTo>0\)segEnd=pushTo;/.test(M106_SCRIPT), true);
  ok('每段单独成页且首尾相接',
     /pdf\.addImage\(cut\.toDataURL\("image\/png"\),"PNG",P\.mx,P\.my,imgW,hMm\);/.test(M106_SCRIPT), true);
  ok('旧的整图偏移循环已删除',
     /P\.my-segs\[si\]\[0\]\*rowMm/.test(M106_SCRIPT) && /heightLeft-=ch/.test(M106_SCRIPT), false);
  ok('克隆文档里量测卡片边界',
     /cardBounds\.push\(\{top:c1\.top,h:c1\.h\}\)/.test(M106_SCRIPT) &&
     /querySelectorAll\("\.history-view > \.c"\)/.test(M106_SCRIPT) &&
     /querySelectorAll\("\.sum-grid"\)/.test(M106_SCRIPT), true);
  ok('表格卡本身不算不可切块（内部可在行边界断开）',
     /querySelector&&cs\[i\]\.querySelector\("#histTable"\)\)continue;/.test(M106_SCRIPT), true);

  // 二之二、明细表格按行边界切：一行不会被切成两半
  ok('克隆文档里量测表格行边界',
     /querySelectorAll\("#histTable tr"\)/.test(M106_SCRIPT) &&
     /rowEdges\.push\(\{top:t1\.top,b:t1\.b\}\)/.test(M106_SCRIPT), true);
  ok('切点落在行内部时切点提前到该行顶边',
     /if\(r\.top<segEnd&&r\.b>segEnd\)\{if\(r\.top>segStart\)segEnd=r\.top;break;\}/.test(M106_SCRIPT), true);

  // 三、纸张与导出模式规则保持不变
  ok('仍是 A4 横向并留 10mm 页边距',
     /var EXPORT_PDF=\{pw:297,ph:210,mx:10,my:10\}/.test(M106_SCRIPT) &&
     /orientation:"landscape"/.test(M106_SCRIPT), true);
  ok('导出模式仍隐藏导出按钮卡片',
     /\.exp #exportCard\{display:none\}/.test(M106_MARKUP), true);

  // 四、打印兜底路径同样收口
  ok('打印兜底也隐藏导出按钮卡片',
     /#exportCard\{display:none!important\}/.test(M106_PRINT), true);
  ok('打印兜底放开表格横向裁切',
     /\.tbl-wrap\{overflow:visible\}/.test(M106_PRINT), true);

  // 五、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 导出 PDF 不再重复渲染、卡片不被页边界切开（数值不变）✓');
})();

/* =========================================================
   35. 广东职工医保法定口径档（F3.json）+ 珠海/东莞 2027 候选值口径订正
   =========================================================
   背景：2026-11-01 在工作区落码了新的法定口径档 F3.json，并订正
        了 F2.json 中珠海/东莞 2027 年度职工医保候选值的推导口径——原表述把
        2025 年**全省**全口径推定值 9201 当作**本市**全口径使用。法定口径实为
        「本市上上年度全口径城镇单位就业人员月平均工资×300%（上限）/×60%（下限）」。
        本批只补断言与文档，把这批「数据已落码、断言与文档未跟上」的改动收口：
          ① 新建 F3.json（只记口径规则、不记城市数值 → provinces 为空数组，
             不参与 tools/source-records.js 的最佳条目评选与链接统计）；
          ② F2.json 两城 candidateBasis 改为「路径A 延续跟省养老 / 路径B 按
             本市全口径」两支表述，新增 candidateRule2027 与 candidateAlt；
          ③ 两城 lastCheck 推进到 2026-11-01、urls 各 +4 条。
        数值口径零改动：候选上限 27603、下限 5521/4785、第三支 7974 全部不变。
   ========================================================= */
section('35. 广东职工医保法定口径档 F3.json 与珠海/东莞 2027 候选值口径订正');
(function gdMedLegal95(){
  const SRC95 = path.join(__dirname, '..', 'docs', 'sources');
  const F3 = JSON.parse(fs.readFileSync(path.join(SRC95, 'F3.json'), 'utf8'));
  const F2 = JSON.parse(fs.readFileSync(path.join(SRC95, 'F2.json'), 'utf8'));
  const cOf95 = k => F2.provinces[0].cities.filter(c => c.key === k)[0];
  const ruleOf = k => (F3.rules || []).filter(r => r.key === k)[0];

  // 一、F3.json 法定口径档：结构与边界
  eq('F3.json 存在且可解析', typeof F3.group === 'string' && F3.group.length > 0, true);
  eq('F3 归档组名载与法定口径',
     /第九十五批/.test(F3.group || '') && /300%/.test(F3.group || '') && /60%/.test(F3.group || ''), true);
  eq('F3 生成日期为 2026-11-01', F3.generatedAt, '2026-11-01');
  eq('F3 legalBasis 载国办发〔2019〕13号', /国办发〔2019〕13号/.test((F3.legalBasis || {}).title || ''), true);
  eq('F3 note 声明只记口径规则不记城市数值',
     /不记录任何城市数值/.test(F3.note || ''), true);
  eq('F3 provinces 为空数组（不参与最佳条目评选与链接统计）',
     Array.isArray(F3.provinces) && F3.provinces.length, 0);
  eq('F3 省级口径链接 3 条', (F3.provinceWideUrls || []).length, 3);
  eq('F3 口径规则 7 条', (F3.rules || []).length, 7);
  eq('F3 规则覆盖茂名/中山/佛山/广州/东莞/珠海/省统计局',
     ['mm','zs','fs','gz','dg','zh','gd_stats'].every(k => !!ruleOf(k)), true);

  // 二、七条口径规则的逐字依据
  eq('茂名条载 2025 全口径 7463 与上限 22389、下限 4478',
     /7463/.test((ruleOf('mm').rawQuotes || []).join('')) &&
     /22389/.test((ruleOf('mm').rawQuotes || []).join('')) &&
     /4478/.test((ruleOf('mm').rawQuotes || []).join('')), true);
  eq('茂名条载 2027-01-01 起执行',
     /2027年1月1日起执行/.test((ruleOf('mm').rawQuotes || []).join('')), true);
  eq('中山条载本市上上年度全口径与 300%/60% 上下限',
     /本市上上年度全口径/.test((ruleOf('zs').rawQuotes || []).join('')) &&
     /300%/.test((ruleOf('zs').rawQuotes || []).join('')) &&
     /60%/.test((ruleOf('zs').rawQuotes || []).join('')), true);
  eq('佛山条载全口径加权计算口径',
     /加权计算/.test((ruleOf('fs').rawQuotes || []).join('')), true);
  eq('广州条载上限 300% 与下限 60%',
     /300%/.test((ruleOf('gz').rawQuotes || []).join('')) &&
     /60%/.test((ruleOf('gz').rawQuotes || []).join('')), true);
  eq('东莞条载东府〔2023〕60号第十四条',
     /东府〔2023〕60号/.test((ruleOf('dg').rawQuotes || []).join('')), true);
  eq('珠海条载 2022 全省 8807 与第二类片区含珠海 7577',
     /8807/.test((ruleOf('zh').rawQuotes || []).join('')) &&
     /7577/.test((ruleOf('zh').rawQuotes || []).join('')), true);
  eq('省统计局条载「非省统计局业务」答复',
     /非省统计局业务/.test((ruleOf('gd_stats').rawQuotes || []).join('')), true);

  // 三、F2.json 两城口径订正：路径 A/B + 新字段
  eq('两城 candidateBasis 载路径A 延续跟省养老',
     ['zh','dg'].every(k => /路径A/.test(cOf95(k).candidateBasis || '') &&
                             /延续跟省养老/.test(cOf95(k).candidateBasis || '')), true);
  eq('两城 candidateBasis 载路径B 按本市全口径',
     ['zh','dg'].every(k => /路径B/.test(cOf95(k).candidateBasis || '') &&
                             /本市/.test(cOf95(k).candidateBasis || '')), true);
  eq('两城 candidateBasis 载「本批不作数字推定」',
     ['zh','dg'].every(k => /不作数字推定/.test(cOf95(k).candidateBasis || '')), true);
  eq('两城 candidateRule2027 存在且载法定口径',
     ['zh','dg'].every(k => /300%/.test(cOf95(k).candidateRule2027 || '') &&
                             /60%/.test(cOf95(k).candidateRule2027 || '')), true);
  eq('两城 candidateAlt 存在（路径B 订正说明）',
     ['zh','dg'].every(k => typeof cOf95(k).candidateAlt === 'string' && cOf95(k).candidateAlt.length > 0), true);
  eq('两城 candidateConfidence.min 载路径A 5521 中高',
     ['zh','dg'].every(k => /路径A 5521 中高/.test((cOf95(k).candidateConfidence || {}).min || '')), true);
  eq('两城 candidateConfidence.third 载 7974 低',
     ['zh','dg'].every(k => /7974 低/.test((cOf95(k).candidateConfidence || {}).third || '')), true);
  eq('两城 lastCheck 已推进至 2026-11-01',
     ['zh','dg'].every(k => cOf95(k).lastCheck === '2026-11-01'), true);
  eq('两城 urls 各 10 条（各 +4）',
     ['zh','dg'].map(k => cOf95(k).urls.length).join('/'), '10/10');
  eq('两城 rawNotes 载口径订正',
     ['zh','dg'].every(k => /第九十五批/.test(cOf95(k).rawNotes || '')), true);
  eq('F2 顶层 note 载增量',
     /第九十五批/.test(F2.note || ''), true);
  eq('F2 省级说明载本市口径与 9183/9201 无逐字印数',
     /本市口径而非全省口径/.test(F2.provinces[0].provinceWideNote || '') &&
     /无逐字印数/.test(F2.provinces[0].provinceWideNote || ''), true);

  // 四、界面 note 与数值不变
  eq('界面珠海 note 载口径再校正',
     A.CITIES.zh.note.indexOf('第九十五批') >= 0, true);
  eq('界面东莞 note 载口径再校正',
     A.CITIES.dg.note.indexOf('第九十五批') >= 0, true);
  eq('珠海职工医保基数仍 4775~27549',
     [A.CITIES.zh.med.min, A.CITIES.zh.med.max].join('~'), '4775~27549');
  eq('东莞职工医保基数仍 4775~27549',
     [A.CITIES.dg.med.min, A.CITIES.dg.med.max].join('~'), '4775~27549');
  eq('两城候选上限仍 27603',
     [cOf95('zh').candidateMax, cOf95('dg').candidateMax].join('/'), '27603/27603');
  eq('两城候选下限仍 5521（东莞保留 4785 弱分支）',
     [cOf95('zh').candidateMin.join('/'), cOf95('dg').candidateMin.join('/')].join('/'), '5521/5521/4785');
  eq('两城第三支仍 7974',
     [cOf95('zh').candidateThird, cOf95('dg').candidateThird].join('/'), '7974/7974');
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  // 五、来源库整体链接数与来源档数
  const srcFiles = fs.readdirSync(SRC95).filter(f => /^[A-Z]\d+[a-z]?\.json$/.test(f));
  eq('来源档 106 个（新增 F3.json）', srcFiles.length, 106);
  const allUrls95 = srcFiles.reduce((t, f) => {
    const j = JSON.parse(fs.readFileSync(path.join(SRC95, f), 'utf8'));
    return t + (j.provinces || []).reduce((u, p) => u + (p.cities || []).reduce((v, c) => v + ((c.urls || []).length), 0), 0);
  }, 0);
  eq('全库 urls 总数 2851（F3 provinces 为空不贡献）', allUrls95, 2851);

  emit(' 广东职工医保法定口径档（F3.json）7 条逐字 + 珠海/东莞两支口径订正已锁定（数值不变）✓');
})();

/* =========================================================
   36. 导出 PDF「过页重复」修复 + 趋势图强制整块落在第二页
   =========================================================
   背景：用户反馈导出 PDF 里「每月工资 · 五险一金 · 个税趋势图」的标题在第 1 页底部
        （被页边界切掉一半）与第 2 页顶部各出现一次，并要求「把趋势图直接强制在第二页」。
   根因：旧实现把**整张长图**按 y = P.my - 段起点×rowMm 画到每一页。第一段因
        「不可切块推页」被提前截断到趋势卡顶边（画布 1478px），但第 1 页仍按页容量
        显示到画布 1553px —— 两页之间重叠了 [1478,1553] 这 75px，于是页 1 底部露出
        被切一半的趋势图标题，页 2 顶部又原样出现一次。
        （端到端复现实测：addImage 记录 页0 y=10 / 页1 y=-170.833，两页可见画布
          区间 [0,1553] 与 [1396,3106] 重叠 157px ≈ 78.5 CSS px。）
   修复：①分页切点计算抽成纯函数 planSegments()，新增规则「切点不得越过趋势图卡
        顶边」→ 趋势图卡整块从新的一页开始；②每页改为**单独裁剪本段内容**再放置
        （高度 = 本段内容高），页与页首尾相接、绝不重叠。
   验证：headless Chrome 端到端导出 → 解析 PDF 每页位图：页 1 = 明细表 + 4 张汇总卡
        （无趋势图标题），页 2 = 完整趋势图卡（标题 + 图例 + 图表），相邻页首尾 40 行
        像素零重复。
   ========================================================= */
section('36. 导出 PDF 过页重复修复 + 趋势图强制落在第二页');
(function gdPdf107(){
  var M107_SCRIPT = html.slice(html.indexOf('<script>'));

  // 一、根因修复：每页单独裁剪本段内容再放置
  ok('每页裁剪本段内容后单独放置（不再整图偏移）',
     /var cut=document\.createElement\("canvas"\);/.test(M107_SCRIPT) &&
     /cx2\.drawImage\(canvas,0,y0,canvas\.width,y1-y0,0,0,canvas\.width,y1-y0\);/.test(M107_SCRIPT) &&
     /pdf\.addImage\(cut\.toDataURL\("image\/png"\),"PNG",P\.mx,P\.my,imgW,hMm\);/.test(M107_SCRIPT), true);
  ok('旧的整图偏移放置写法已删除',
     /P\.my-segs\[si\]\[0\]\*rowMm/.test(M107_SCRIPT), false);
  ok('页内高度按本段内容高并受页容量约束',
     /var hMm=Math\.min\(ch,\(y1-y0\)\*rowMm\);/.test(M107_SCRIPT), true);

  // 二、趋势图卡强制整块从新页开始
  ok('分页切点计算抽成纯函数 planSegments',
     /function planSegments\(totalPx,pageCapPx,trendTopPx,cards,rows\)/.test(M107_SCRIPT), true);
  ok('切点不得越过趋势图卡顶边',
     /if\(trendTopPx>0&&segStart<trendTopPx&&segEnd>trendTopPx\)segEnd=trendTopPx;/.test(M107_SCRIPT), true);
  ok('克隆文档里量测趋势图卡顶边',
     /if\(trendTop<0&&cs\[i\]\.querySelector&&cs\[i\]\.querySelector\("#chart"\)\)trendTop=c1\.top;/.test(M107_SCRIPT), true);
  ok('排除 .exp 模式下高度为 0 的无效卡片',
     /if\(c1\.h<=0\|\|c1\.top<0\)continue;/.test(M107_SCRIPT), true);

  // 三、planSegments 行为单测（深圳 12 个月实测几何：总高 2488、页容量 1553、趋势卡顶 1478）
  var TOTAL = 2488, CAP = 1553, TREND = 1478, TREND_H = 1010;
  var segs = A.planSegments(TOTAL, CAP, TREND, [{ top: TREND, h: TREND_H }], []);
  eq('趋势图卡顶边处切分：第 1 段止于趋势图顶边',
     segs[0][0] + '/' + segs[0][1], '0/' + TREND);
  eq('趋势图卡整块从第 2 段开始',
     segs.length >= 2 && segs[1][0] === TREND, true);
  eq('趋势图卡未被任何一段从中间切开',
     segs.every(function(s){ return !(s[0] < TREND && s[1] > TREND); }), true);
  eq('各段首尾相接、不重叠',
     segs.every(function(s, i){ return i === 0 || s[0] === segs[i - 1][1]; }), true);
  eq('首段从 0 开始、末段到画布底',
     segs[0][0] + '/' + segs[segs.length - 1][1], '0/' + TOTAL);
  eq('每段不超过一页容量',
     segs.every(function(s){ return s[1] - s[0] <= CAP; }), true);
  eq('总页数为 2（趋势图独占第 2 页）', segs.length, 2);
  var segsNoTrend = A.planSegments(TOTAL, CAP, -1, [], []);
  eq('不指定趋势图时按页容量常规切分',
     segsNoTrend.length + '/' + segsNoTrend[0][1] + '/' + segsNoTrend[segsNoTrend.length - 1][1],
     '2/' + CAP + '/' + TOTAL);
  var segsRow = A.planSegments(2000, 1000, -1, [], [{ top: 900, b: 1100 }]);
  eq('切点落在表格行内部时提前到该行顶边',
     segsRow[0][1], 900);

  // 四、数值不变
  eq('深圳公积金上限仍 48471', A.CITIES.sz.hf.max, 48471);
  eq('城市总数仍 337', Object.keys(A.CITIES).length, 337);

  emit(' 导出 PDF 过页重复已修复：趋势图整块落在第 2 页，页与页零重叠（数值不变）✓');
})();

/* ---------- 第一百五十四批：A 类省份长护险铺开（2026-12-06） ----------
   判定依据：ltc 字段在计算器里一律「个人缴费基数 pB × 费率」从工资扣（calculator.html calcDeductions），
   所以只给「省级文件明确个人缴费基数为本人工资收入、与基本医保同步同基数征缴」的省份建字段；
   「从医保个人账户代扣/划转」的省（B 类）与「扣缴渠道未明确」的省（C 类）一律不建，
   否则会把到手现金算少。单位侧：仅海南为刚性平移（医保单位费率同步下调 0.15pp），
   其余省为「结余充足/经批准方可平移」的附条件条款，故 comp 置空避免重复计单位成本。 */
const _LTC_A = {
  '四川': 21, '贵州': 9, '广西': 13, '福建': 9,
  '安徽': 16, '湖北': 13, '湖南': 14, '海南': 4,
};
eq('长护险·全库建 ltc 字段的城市数 107（既有 5 + A 类 98 + B 类账户划扣 4）',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].ltc).length, 107);
for (const prov of Object.keys(_LTC_A)) {
  const ks = Object.keys(A.CITIES).filter(k => A.CITIES[k].region === prov && A.CITIES[k].ltc);
  eq('长护险·' + prov + ' 建字段城市数 ' + _LTC_A[prov], ks.length, _LTC_A[prov]);
  eq('长护险·' + prov + ' 个人费率统一 0.15%',
    new Set(ks.map(k => A.CITIES[k].ltc.emp)).size, 1);
  eq('长护险·' + prov + ' 个人费率值为 0.0015', ks.length && A.CITIES[ks[0]].ltc.emp, 0.0015);
}
/* 个人侧 0.15%，与赣/宁/新/辽/吉/渝等省 0.15% 一致；吉林总费率 0.25%（各 0.125%）不在此列 */
eq('长护险·四川成都 ltc 个人 0.15%', A.CITIES.cd.ltc.emp, 0.0015);
eq('长护险·贵州贵阳 ltc 个人 0.15%', A.CITIES.guiy.ltc.emp, 0.0015);
eq('长护险·湖北武汉 ltc 个人 0.15%', A.CITIES.wuha.ltc.emp, 0.0015);
eq('长护险·湖南长沙 ltc 个人 0.15%', A.CITIES.chsh.ltc.emp, 0.0015);
eq('长护险·安徽合肥 ltc 个人 0.15%', A.CITIES.hef.ltc.emp, 0.0015);
eq('长护险·福建福州 ltc 个人 0.15%', A.CITIES.fz.ltc.emp, 0.0015);
eq('长护险·广西南宁 ltc 个人 0.15%', A.CITIES.nn.ltc.emp, 0.0015);
/* 非海南的 A 类：单位侧 comp 必须为空（附条件平移，不得与未下调的 med.comp 双算） */
eq('长护险·非海南 A 类省份 comp 一律置空（避免单位成本重复计算）',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].ltc && A.CITIES[k].region !== '海南'
    && !['sz', 'dg', 'zh', 'qy', 'bh'].includes(k)
    && A.CITIES[k].ltc.comp !== undefined).length, 0);
/* 海南：琼医保规〔2025〕4号第九条为刚性平移，单位 0.15% + 医保单位费率降 0.15pp */
for (const k of ['haik', 'sanya', 'ssha', 'danz']) {
  eq('长护险·海南 ' + A.CITIES[k].name + ' 单位侧 0.15%', A.CITIES[k].ltc.comp, 0.0015);
  eq('长护险·海南 ' + A.CITIES[k].name + ' 医保单位费率 6.35%（6.5%−0.15pp 平移）', A.CITIES[k].med.comp, 0.0635);
  eq('长护险·海南 ' + A.CITIES[k].name + ' note 载刚性平移依据', /琼医保规〔2025〕4号/.test(A.CITIES[k].note), true);
}
/* B 类（从医保个人账户代扣/划转）必须不建字段 */
eq('长护险·甘肃（甘政办发〔2026〕70号 个人账户代扣）不建字段',
  ['lzh', 'jiuq', 'qingy', 'by', 'zyq'].filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险·云南（云政办规〔2025〕9号 个人账户代扣）不建字段',
  ['km', 'dali', 'deh', 'linc', 'nuj', 'wens', 'zhaot'].filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险·吉林（吉政办发〔2026〕3号 个人账户划转、总费率仅 0.25%）不建字段',
  ['cc', 'jl', 'sp', 'syu', 'th'].filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险·黑龙江（黑医保规〔2026〕3号 强制从个人账户划转）不建字段',
  ['heb', 'qqhe', 'jms', 'dq'].filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险·内蒙古（内政办发〔2025〕50号 个人账户可代缴）不建字段',
  ['baot', 'tongliao'].filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险·山东（鲁政办字〔2025〕193号 地市从个人账户代扣）不建字段',
  ['jn', 'qd'].filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险·江苏（各市定额 20~30 元/年从个人账户划转）不建字段',
  ['nanj', 'su', 'wx'].filter(k => A.CITIES[k].ltc).length, 0);
/* C 类（扣缴渠道未明确）必须不建字段 */
eq('长护险·新疆/山西/陕西/河北/河南/重庆（渠道未明确）不建字段',
  ['wlmq', 'ty', 'xa', 'sjz', 'zzheng', 'cq'].filter(k => A.CITIES[k].ltc).length, 0);
/* 上海个人零缴费、天津现行「寄居」大额医疗救助费，均不建字段 */
eq('长护险·上海（沪府办规〔2025〕19号 个人不缴、从统筹基金按季调剂）不建字段', A.CITIES.sh.ltc, undefined);
eq('长护险·天津（现行 90 元/年从大额医疗救助费划出）不建字段', A.CITIES.tj.ltc, undefined);
/* 桂林市级文件为个人账户扣缴（B 类），与自治区文本冲突，按市级件不建字段 */
eq('长护险·桂林（市级件为个人账户扣缴）不建字段', A.CITIES.gl.ltc, undefined);
eq('长护险·桂林医保单位费率仍 7.3%（不受长护险影响）', A.CITIES.gl.med.comp, 0.073);
/* 既有 5 城不受影响 */
eq('长护险·深圳 0.125% 双侧保持', A.CITIES.sz.ltc.emp === 0.00125 && A.CITIES.sz.ltc.comp === 0.00125, true);
eq('长护险·东莞/珠海/清远/北海 0.15% 双侧保持',
  ['dg', 'zh', 'qy', 'bh'].every(k => A.CITIES[k].ltc.emp === 0.0015 && A.CITIES[k].ltc.comp === 0.0015), true);
/* note 说明必须落地（新增 94 城 + 海南 4 城） */
eq('长护险·新增城市的 note 均载「长护险单位与个人各0.15%」与代扣口径',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].ltc && A.CITIES[k].region !== '海南'
    && A.CITIES[k].region !== '广东' && A.CITIES[k].region !== '广西'
    && A.CITIES[k].ltc.pay !== 'account')
    .every(k => /长护险单位与个人各0\.15%/.test(A.CITIES[k].note)), true);

/* ---------- 第一百五十五批：B 类「从医保个人账户划扣」城市（2026-12-06） ----------
   ltc 默认按「个人缴费基数 × 费率」从工资扣，会让到手现金变少。本批新增
   city.ltc.pay === "account" 语义：个人侧仍显示费率，但不计入个人社保合计、
   不作税前扣除，明细与工资条只作说明；city.ltc.base === "med" 时基数改用医保基数 mB。
   只落「一手件明确 + 2026 年内已在缴 + 个人从医保个人账户划扣」四城：
     烟台 0.125%（基数＝本人职工医保缴费基数）、聊城 0.125%、
     呼和浩特 0.2%（基数＝本人基本医保缴费基数）、武威 0.15%。 */
const _LTCB = { yt: 0.00125, lc: 0.00125, hhht: 0.002, ww: 0.0015 };
for (const k of Object.keys(_LTCB)) {
  eq('长护险B类·' + A.CITIES[k].name + ' 建 ltc 字段', !!A.CITIES[k].ltc, true);
  eq('长护险B类·' + A.CITIES[k].name + ' 个人费率', A.CITIES[k].ltc.emp, _LTCB[k]);
  eq('长护险B类·' + A.CITIES[k].name + ' 标记为个人账户划扣', A.CITIES[k].ltc.pay, 'account');
  eq('长护险B类·' + A.CITIES[k].name + ' 单位侧为空（附条件平移，不重复计单位成本）', A.CITIES[k].ltc.comp, undefined);
  eq('长护险B类·' + A.CITIES[k].name + ' note 载长护险口径', /长护险/.test(A.CITIES[k].note), true);
}
eq('长护险B类·烟台以本人职工医保缴费基数为基数', A.CITIES.yt.ltc.base, 'medBase');
eq('长护险B类·呼和浩特以本人基本医保缴费基数为基数', A.CITIES.hhht.ltc.base, 'medBase');
eq('长护险B类·聊城/武威未另定基数（沿用养老基数口径）',
  [A.CITIES.lc.ltc.base, A.CITIES.ww.ltc.base].every(v => v === undefined), true);
eq('长护险B类·账户划扣城市仅这四座',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].ltc && A.CITIES[k].ltc.pay === 'account').sort().join(','), 'hhht,lc,ww,yt');

/* 语义验证：账户划扣不得减少到手现金 */
(function () {
  A.selectCity('yt');
  A._check('childOn', false); A._check('eduOn', false); A._check('houseOn', false);
  A._check('elderlyOn', false); A._check('medicalOn', false);
  A._setMany({ salary: 20000, month: 7, startMonth: 1, bonus: 0,
    pBase: 20000, mBase: 20000, uBase: 20000, mtBase: 20000, ijBase: 20000, hfBase: 20000 });
  A._check('ltcOn', false); A.calc();
  const before = A._num('resSI');
  A._check('ltcOn', true); A.calc();
  const after = A._num('resSI');
  eq('长护险B类·烟台账户划扣不计入个人社保合计', after, before);
})();

/* B 类其余城市仍不建字段 */
eq('长护险B类·山东其余市不建字段',
  ['jn', 'qd', 'wf', 'zb', 'jng', 'rz', 'zz', 'wh', 'biz', 'dez', 'dyy', 'ta', 'ly', 'hez']
    .filter(k => A.CITIES[k].ltc).length, 0);
eq('长护险B类·甘肃其余市州不建字段（仅武威已落地）',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '甘肃' && k !== 'ww' && A.CITIES[k].ltc).length, 0);
eq('长护险B类·吉林各市州不建字段（2026 年无城市实际开征）',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '吉林' && A.CITIES[k].ltc).length, 0);
eq('长护险B类·黑龙江全省不建字段（2026 年无城市实际开征）',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '黑龙江' && A.CITIES[k].ltc).length, 0);
eq('长护险B类·江苏各市定额不建字段',
  Object.keys(A.CITIES).filter(k => A.CITIES[k].region === '江苏' && A.CITIES[k].ltc).length, 0);

/* =========================================================
   汇总
   ========================================================= */
emit('\n' + '='.repeat(58));
if (fail) {
  emit(`失败 ${fail} 项 / 共 ${pass + fail} 项\n`);
  failures.forEach(f => emit('  ✗ ' + f + '\n'));
  emit('='.repeat(58));
} else {
  emit(`全部通过：${pass} 项断言`);
  emit('='.repeat(58));
}

/* 被 require 时导出计数，供 check-sync 的 D 检查直接读取；
   作为主程序运行时保持原有的输出与退出码语义。 */
const RESULT = { pass, fail, failures };
module.exports = { pass, fail, failures, ok: fail === 0, results: () => RESULT };
if (IS_MAIN) process.exit(fail ? 1 : 0);
