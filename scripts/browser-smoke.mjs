// 真实 Chrome 端到端冒烟：构建产物 + vite preview + playwright-core 驱动本机 Chrome
// 流程：导入页一键生成演示素材 -> 对齐页 Worker 全量对齐 -> 关系网/统计 -> 时间线建议切换
//      -> 注入 8 秒短 EDL -> 导出页 WebCodecs 编码 + mp4 封装 -> 校验产出 MP4
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE_URL = process.env.SMOKE_URL || 'http://127.0.0.1:5190/';
const SHOT_DIR = '.smoke-shots';

const consoleErrors = [];
const pageErrors = [];
const appLogs = [];

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-extensions', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
page.on('console', (m) => {
  const text = m.text();
  appLogs.push(`[${m.type()}] ${text}`);
  if (m.type() === 'error') consoleErrors.push(text);
});
page.on('pageerror', (e) => pageErrors.push(e.stack || e.message));

let failed = false;
try {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.nav-tab', { timeout: 15000 });
  await page.screenshot({ path: `${SHOT_DIR}/01-import.png` }).catch(() => {});

  // 1) 生成内置演示素材
  await page.getByRole('button', { name: /一键生成内置演示素材/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.clip-table tbody tr').length >= 8, null, { timeout: 90000 });
  const clipRows = await page.locator('.clip-table tbody tr').count();
  console.log(`[smoke] 演示素材行: ${clipRows}`);

  // 2) 进入对齐（自动启动 Worker）
  await page.getByText('开始声音对齐').first().click();
  await page.waitForSelector('.graph-svg', { timeout: 240000 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${SHOT_DIR}/02-align.png` }).catch(() => {});
  const alignInfo = await page.evaluate(() => {
    const q = (s) => Array.from(document.querySelectorAll(s)).map((e) => e.textContent?.trim());
    return {
      stats: q('.stat-value'),
      graphRects: document.querySelectorAll('.graph-svg rect').length,
      edgeRows: document.querySelectorAll('.data-table tbody tr').length,
      bodyHasOrphan: document.body.innerText.includes('demo_orphan'),
      truthCard: !!document.querySelector('.card-ok, .card-warn'),
    };
  });
  console.log('[smoke] 对齐结果:', JSON.stringify(alignInfo));

  // 3) 时间线 + 建议切换
  await page.getByText('前往多机位时间线').click();
  await page.waitForSelector('.clip-block', { timeout: 30000 });
  await page.waitForTimeout(800);
  const blocks = await page.locator('.clip-block').count();
  await page.getByText('按热闹程度生成建议切换点').click();
  await page.waitForSelector('.cut-marker', { timeout: 20000 });
  const markers = await page.locator('.cut-marker').count();
  await page.screenshot({ path: `${SHOT_DIR}/03-timeline.png` }).catch(() => {});
  console.log(`[smoke] 时间线片段块=${blocks} 切换标记=${markers}`);

  // 4) 注入 8 秒短 EDL（CAM3 演示长片段区间内），加速导出冒烟
  await page.evaluate(() => {
    const app = window.__winterApp;
    const st = app.store.get();
    const p = st.result.placements['demo_c3'];
    const tA = p.startGlobal + 1;
    const tB = p.startGlobal + 9;
    app.store.set({ cuts: [
      { id: 'smoke_c1', time: tA, cameraGroup: 'CAM3', clipId: 'demo_c3', score: 1, auto: false },
      { id: 'smoke_c2', time: tB, cameraGroup: 'CAM3', clipId: 'demo_c3', score: 1, auto: false },
    ], selectedCutId: null });
  });

  // 5) 导出页 + WebCodecs 导出
  await page.locator('.nav-tab', { hasText: '成片导出' }).click();
  await page.waitForSelector('.data-table tbody tr', { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOT_DIR}/04-export.png` }).catch(() => {});
  await page.getByText('开始导出 MP4').click();
  await page.waitForSelector('.export-video', { timeout: 240000 });
  // 等视频元数据
  await page.waitForFunction(() => {
    const v = document.querySelector('.export-video');
    return !!v && v.readyState >= 1 && v.videoWidth > 0;
  }, null, { timeout: 60000 });
  const videoInfo = await page.evaluate(async () => {
    const v = document.querySelector('.export-video');
    const resp = await fetch(v.src);
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf.slice(0, 12));
    const ftyp = String.fromCharCode(...bytes.slice(4, 8));
    return { videoWidth: v.videoWidth, videoHeight: v.videoHeight, duration: v.duration, blobBytes: buf.byteLength, ftyp };
  });
  const downloadHref = await page.getAttribute('a[download]', 'href').catch(() => null);
  await page.screenshot({ path: `${SHOT_DIR}/05-done.png` }).catch(() => {});
  console.log('[smoke] 导出视频:', JSON.stringify(videoInfo), 'download:', !!downloadHref);

  const fatalErrors = [...pageErrors, ...consoleErrors.filter((e) =>
    !/favicon|Failed to load resource.*(favicon)|GPU|gpu|WebGL|swiftshader|Autoplay|autoplay|Permissions policy/i.test(e))];
  if (fatalErrors.length) {
    failed = true;
    console.error('[smoke] 页面错误:\n' + fatalErrors.slice(0, 15).join('\n'));
  }
  const ok = clipRows >= 8 && alignInfo.graphRects > 10 && alignInfo.bodyHasOrphan && blocks >= 7 && markers >= 1 &&
    videoInfo.ftyp === 'ftyp' && videoInfo.blobBytes > 10000 && videoInfo.videoWidth > 0;
  console.log(ok ? 'SMOKE_OK ✅' : 'SMOKE_ASSERT_FAILED ❌');
  if (!ok) failed = true;
} catch (e) {
  failed = true;
  console.error('[smoke] 异常:', e?.message || e);
  try {
    const dump = await page.evaluate(() => ({
      log: document.querySelector('#export-log')?.innerText?.slice(-3000) || '',
      notice: document.querySelector('.notice-err')?.textContent || '',
      progress: document.querySelector('#export-progress')?.textContent || '',
      buttons: [...document.querySelectorAll('button')].map((b) => b.textContent?.trim()).filter(Boolean).slice(-12),
    }));
    console.error('[smoke] 导出页状态:', JSON.stringify(dump, null, 2));
  } catch { /* browser closed */ }
  await page.screenshot({ path: `${SHOT_DIR}/fail.png`, fullPage: true }).catch(() => {});
  console.error('--- 最近页面日志 ---');
  console.error(appLogs.slice(-50).join('\n'));
} finally {
  await browser.close();
  process.exit(failed ? 1 : 0);
}
