# 北方湖区冬捕节 · 多机位手机素材声音自动对齐与宣传片剪辑工作台

> 祭湖醒网、打鼓喊号子、马拉绞盘出网、上万斤鱼出冰——几台零下三十度冻得关机重启的手机
> 各拍各的、时钟漂移、远近响度音色不同、还带着各自的风声和身边说话声。
> 本项目用**现场共有声音特征**把几十段素材自动对齐到同一条主时间线，估计并校正手机时钟漂移，
> 按画面/声音热闹程度给出切换点，剪辑师可手动修改，最后统一用一台机子的声音导出成片。

技术栈：**TypeScript（全部业务/算法）+ Web Audio API（解码/重采样/特征预处理）+ WebCodecs（解码与编码）
+ mp4box（MP4 解封装）+ mp4-muxer（MP4 封装）+ Vite（构建/Worker）**，无框架、无后端、纯本地运行。

---

## 一、四个页面（对应需求）

| 页面 | 路由页 | 能力 |
|---|---|---|
| ① 素材导入 | `src/ui/pages/ImportPage.ts` | 拖拽/多选文件/选择整个数据集文件夹；Web Audio 解码为 8kHz 单声道特征 PCM；视频元数据与缩略图；每段指派**机位组**（同一台手机冻关机重启后的分段归一组，可用 datalist 自由命名合并）；自动识别 `ground-truth.json` 并按真值指派机位；一键生成内置精简演示素材 |
| ② 声音对齐 | `src/ui/pages/AlignPage.ts` | Web Worker 运行对齐核心（进度回调）；统计卡；**关系网 SVG**（横轴主时间、纵泳道机位、曲线边=两两对齐关系，悬停看 NCC/漂移/重叠）；接受边诊断表；**未匹配素材单独列出**；设备音色分组；加载真值时显示**帧级对照报告**（与 `scripts/verify` 同口径） |
| ③ 多机位时间线 | `src/ui/pages/TimelinePage.ts` | 按机位组泳道摆放片段（位置含漂移速率），块内绘制起音波形；播放头 + 监视器跨切换点联动对应机位源并同步 `currentTime`；缩放/适应；**按热闹度生成建议切换点**，可播放头添加、点击选中、拖拽移动、改时间/机位、删除 |
| ④ 成片导出 | `src/ui/pages/ExportPage.ts` | EDL 决策表（每段画面机位 + 源媒体区间 + 输出时段）；帧率/分辨率/码率/统一声音机位设置；**WebCodecs VideoDecoder/AudioDecoder 解码 → Canvas 合成（换机切换/缩放/标签）→ VideoEncoder/AudioEncoder 编码 → mp4-muxer 封装**；日志与进度；产出可下载 MP4。无视频轨的演示/音频素材退化为波形 Canvas 画面 |

---

## 二、对齐算法（`src/core/`，浏览器 Worker 与 Node 验证脚本共用同一份代码）

### 1. 特征提取 `src/core/audio/features.ts`（Web Audio 负责解码/重采样到 8kHz 单声道）
- Hann 窗 STFT（N=512，帧移 128 样本 = **16ms**，远小于一帧 33ms）；
- 14 个对数间隔频带（70Hz–3.7kHz）对数能量 → **谱通量起音包络**，按中位数/P90 稳健归一化，
  对机位远近（增益）、低通染色、风声噪声鲁棒；
- **谱峰星座指纹**：每帧最强 5 个局部谱峰（对数 32 频率桶），构造“锚点峰 + 0.64s 内伙伴峰”的
  频率对哈希（18bit），用于抗周期性锣鼓别名和真重叠验证；
- 设备音色轮廓（长时平均对数谱 + 高频滚降）供同机聚类建议。

### 2. 两两对齐 `src/core/align/pairwise.ts` + `src/core/dsp/fft.ts`
- **粗对齐**：起音包络的全滞后**归一化互相关（FFT）**，每滞后按重叠段去均值能量归一；
  对短于最小重叠（6s）的滞后置零，避免十几帧边界伪峰；取带最小间距的 Top 候选；
- **指纹投票**：频率对哈希一致投票给出独立粗滞后（对节奏周期别名免疫），与 FFT 峰合并去重；
- **精修 + 漂移估计**：对每个候选把重叠区切成 ~20s 块，块内直接 NCC + 抛物线亚帧插值，
  两遍拟合（宽半径锚定 → 按首遍直线预测窄半径精修），**鲁棒迭代最小二乘**拟合
  `t_b = α + β·t_a`（β 即两台手机时钟速率比，漂移 ppm = (β−1)·1e6）；
- 两阶段候选筛选（抽样块粗评 → 前 8 名全块精修），每对保留 Top-6 假设；
- 接受阈值：细化中位 NCC ≥ **0.55**、重叠 ≥ 6s、拟合残差 ≤ 80ms
  （合成真值中真对最低 0.655，无关孤儿最佳幻影 0.438，间隔充分）。

### 3. 关系网求解 `src/core/align/graph.ts`
- 素材为节点、两两仿射为边；连通分量识别；
- 根节点（加权度 + 时长最大）量纲固定 `origin=0, rate=1`；
- **Prim 生成树传播仿射得到无需求解方程组的初解** → 按边残差（5 个媒体时间点比对）
  过滤一致性共识边 → **加权最小二乘**解全部 `origin_i, rate_i`
  （约束 `rate_i − β·rate_j = 0`、`origin_i − origin_j − α·rate_j = 0`，正规方程 + 部分主元高斯消元）
  → 迭代残差剔边重解；
- 最终由存活共识边重建分量，**最大分量为主时间线，其余（和谁都对不上的）列入 `unmatched`**，
  绝不硬塞；冻关机重启的分段通过与其他机位的重叠边自动挂回同一主时间线位置，
  并可在导入/时间线按机位组归到同一台手机轨道。

### 4. 热闹度与切换点 `src/core/edit/excitement.ts`
各片段起音峰值按放置映射到主时间轴 → 0.5s bin 叠加、平滑、归一化 → 局部峰（阈值/最小间隔/上限）
生成建议切换点，并记录每个时刻最热闹的片段/机位。

### 5. 导出 `src/core/export/exporter.ts`
mp4box 解封装 MP4（提取 AVC/AAC 样本与 avcC description）→ WebCodecs 解码；
视频帧绘制到输出分辨率 Canvas（cover 缩放 + 机位/文件名角标）→ `VideoEncoder`（H.264，
不支持 High profile 时回退 Baseline）→ mp4-muxer `addVideoChunk`；
主声音机位音频经 mp4box+`AudioDecoder`（失败回退 Web Audio）解码、按 EDL 全局区间把该机位
多个分段重采样拼接为 48kHz 单声道 → `AudioEncoder`（AAC）→ muxer；`ArrayBufferTarget` 产出 Blob 下载。

---

## 三、带真值的合成冬捕数据集（`scripts/synth-dataset.ts`）

按题目要求**自行合成**了带完整真值的多机位冬捕素材，声学内容与机位差异都按场景设计：

- **世界事件表**（`src/core/synth/events.ts`，固定随机种子、所有机位共享）：2 小时冬捕流程
  四阶段——祭湖醒网（54 BPM 慢锣鼓 + 大锣 + 祭词号子）、打鼓喊号子（84 BPM）、
  马拉绞盘出网（104 BPM 密集锣鼓 + 号子 + **8 次马嘶** + 绞盘吱呀 + 人群欢呼）、
  万斤鱼出网（120 BPM + 大锣齐鸣 + 持续欢呼）。锣鼓击点带 **±55ms 人手抖动**、
  乐句间隔随机，避免机械周期别名（也更真实）。
- **7 类机位**（`dataset-spec.ts`）：宣传部主机位近景（截止 3800Hz、风声 0.06）、
  侧方中景（2600Hz）、湖岸 200m 远景（1150Hz、风 0.55）、高坡极远机（850Hz、风 0.85）、
  人群手持（3200Hz、人群床 0.30、**身边说话声 0.5**）、冰孔边近机（3000Hz、马/绞盘声近）、
  干部备用机（2300Hz、廉价时钟漂移 ±30ppm）。每段经过增益 + 单极低通染色 + 机位专属
  阵风/人群/说话床 + 本底噪声 + 软限幅。
- **20 段网络素材**：总长 **22290s ≈ 6.19 小时**；包含
  - 同一台手机**冻关机重启/中途停开的多段**（CAM1 三段、CAM3 两段、CAM5 四段等，段间有真实缺口）；
  - **仅 10 秒的超短段 `seg_19`**，与 `seg_03`/`seg_08` 各重叠恰好 10s；
  - 一小时长素材 `seg_07`（漂移 +20ppm，头尾差约 72ms ≈ 2.2 帧@30fps）用于漂移估计；
  - 每段独立 `driftPpm`（−25..+30），真值仿射 `W = worldStart + rate·mediaTime`。
- **2 段孤儿素材**：县委办公室（键盘/谈话/空调）与县城马路（车流/阵风/经过车辆），
  与冬捕现场无任何共同事件，用于验证“对不上的单独列出”。
- 产出 `dataset/winter-fishing/clips/seg_XX.wav`（8kHz 16-bit）与 `.mp4`
  （`showwaves` 把声音画成 480×270@15fps 波形画面 + 机位标签/时间码，H.264+AAC），
  以及 `ground-truth.json`（每段机位、远近、风声、截止频率、世界时间窗、rate、漂移）。

> 数据集已生成在 `dataset/`（被 .gitignore 忽略，体积较大）。重新生成：
> `npm run synth`（含 MP4 编码，约数分钟）或 `npm run synth:wav`（仅 WAV+真值，约 20 秒）。

---

## 四、验收结果（`scripts/verify-alignment.ts`，与浏览器内真值报告同口径）

最近一次完整运行（Node 24 / Windows，`npm run verify`）：

```
两两重叠对总数: 50（其中 10s 短段 seg_19 相关 2 对）
全局最大两两时间差误差: 12.40 ms = 0.372 帧（容差 33.33ms / 1 帧）
超过 1 帧或缺失的对: 0
短段 seg_19 各对误差: seg_03:0.8ms(0.023帧)  seg_08:12.4ms(0.372帧)
孤儿识别: ✓ 2 段孤儿全部列入 unmatched
20 段网络素材全部入网: ✓
全局 gauge 对齐后: 最大起点误差 39.9ms (1.20帧)，最大速率误差 58.3 ppm
冻关机重启段重新挂线:
  seg_02(CAM1): 7 条重叠边, 最大 2.70ms ✓
  seg_03(CAM1): 6 条重叠边, 最大 1.96ms ✓
  seg_08(CAM3): 3 条重叠边, 最大 12.40ms ✓
  seg_12(CAM5): 4 条重叠边, 最大 3.47ms ✓
性能: 22 段 / 6.22h 对齐耗时 82.0s < 180s ✓
✅ 全部验收项通过（帧精度/10s短段/重启挂线/孤儿隔离/性能）  EXIT=0
```

即题目两条硬指标均满足并留有数倍裕量：**任意重叠两段误差 ≤ 1 帧（最差 0.37 帧）**、
**仅重叠 10s 的短段也对得上（最差 0.37 帧）**、**20 段 6 小时对齐 82s（< 3 分钟）**、
**无关素材单列不硬塞**、**重启段准确挂回原机位时间线**。

真实 Chrome 端到端冒烟（`scripts/browser-smoke.mjs` + playwright-core 驱动本机 Chrome 158，
`npm run build && npx vite preview --port 5190 & npm run smoke`）：
一键演示 8 段 → Worker 对齐（7 入网/1 孤儿隔离/2.5s）→ 时间线 8 块/16 切换标记 →
注入 8s 短 EDL → WebCodecs 导出 **1280×720 / 8s 合法 MP4（ftyp 正确，431KB）**，`SMOKE_OK`。

---

## 五、如何运行

```bash
npm install

# 1) 生成带真值的合成数据集（已生成可跳过）
npm run synth:wav      # 仅 WAV + ground-truth.json（快）
npm run synth          # 额外用 ffmpeg 编码 MP4（供应用 WebCodecs 导入/导出演示）

# 2) 跑帧级验收（核心算法，Node 直接复用 src/core）
npm run verify

# 3) 启动工作台（开发）
npm run dev            # http://127.0.0.1:5173

# 4) 生产构建 + 本地预览
npm run build
npm run preview        # http://127.0.0.1:4173（vite 默认）

# 5) 浏览器端到端冒烟（需先 npm run build 并在 5190 起 preview）
npx vite preview --port 5190 --host 127.0.0.1 &
npm run smoke          # 默认用 C:\Program Files\Google\Chrome\Application\chrome.exe
                       # 可用 CHROME_PATH 覆盖
```

### 在应用里体验完整真值流程
1. 打开页面 → ① 素材导入 → **“选择数据集文件夹”**，选择 `dataset/winter-fishing`
   （会同时读到 `ground-truth.json` 与 `clips/` 下的 mp4/wav；同茎名优先 mp4）。
   应用自动按真值把 20 段分到 CAM1–CAM7 机位组、2 段孤儿标 ORPHAN；
   也可先用 **“一键生成内置演示素材”** 体验无需文件的精简流程。
2. 进入 ② 声音对齐：Worker 跑全量 22 段（约 1–2 分钟，进度可见），
   完成后关系网/边表/孤儿清单/真值帧级报告齐全。
3. ③ 多机位时间线：泳道与波形块按 CAM1–CAM7 归位（重启段在同一泳道、中间保留真实缺口），
   生成/调整切换点，播放可预览机位联动。
4. ④ 成片导出：选择统一声音机位（建议 CAM1 近景主机或 CAM3 远景连续长段），
   选 720p/30fps，开始导出，得到可下载 MP4。

> 浏览器要求：较新的 Chrome/Edge（支持 WebCodecs、Web Audio、Offscreen/Module Worker）。
> 所有解码、对齐、编码均在本地完成，素材不上传。

---

## 六、代码地图

```
src/
  core/
    types.ts                 # 共享类型（PcmClip/ClipFeatures/PairEdge/Placement/AlignResult/GroundTruth）
    dsp/fft.ts               # radix-2 FFT、FFT 归一化互相关、局部块 NCC+抛物线插值、峰选取
    audio/features.ts        # 重采样、STFT、多带谱通量起音、谱峰指纹哈希、设备轮廓、波形峰值
    audio/fingerprint.ts     # 指纹哈希投票、仿射下一致支持度
    align/pairwise.ts        # 两阶段候选 + 分块细化 + 漂移鲁棒拟合 + 接受阈值
    align/graph.ts           # 连通分量、Prim 树初解、加权 LS 全局 origin/rate、残差剔边、设备聚类
    align/index.ts           # alignClips 编排（浏览器 Worker / Node 验证共用）
    edit/excitement.ts       # 全局热闹度曲线 + 建议切换点
    export/exporter.ts       # mp4box+WebCodecs 解码/编码 + Canvas + mp4-muxer 导出
    synth/                   # 合成真值数据：dataset-spec（机位/20段/孤儿）、events（事件表/单音合成）、render、browser-demo
    app/
      state.ts               # 会话 store（Clips/Result/Cuts/Settings）
      audio-decode.ts        # Web Audio decodeAudioData + OfflineAudioContext 8k 单声道
      ingest.ts              # 文件/文件夹入库、真值机位识别、元数据/缩略图
      run-alignment.ts       # Worker 封装 + PCM Transfer
      truth-check.ts         # 应用内真值帧级对照
      cuts.ts                # 切换点生成/ensure
    workers/align.worker.ts   # 对齐 Worker
    ui/dom.ts widgets.ts     # 无框架 DOM helper / 控件
    ui/pages/                # ImportPage / AlignPage / TimelinePage / ExportPage
    main.ts styles.css
scripts/
  synth-dataset.ts           # 生成 WAV+MP4+ground-truth.json
  verify-alignment.ts        # 帧级/短段/重启/孤儿/漂移/性能验收（退出码即结果）
  browser-smoke.mjs           # Playwright-core + 本机 Chrome 端到端冒烟
  wav-io.ts                   # WAV 读写
  debug-*.ts                  # 算法/聚类/候选调试脚本
```

## 七、设计取舍与已知边界
- 对齐特征统一降到 8kHz：锣鼓/号子/马嘶的主要节奏与谱特征都在 4kHz 内，且把 6 小时数据的
  特征/配对成本压到 3 分钟预算内；亚帧精度由 16ms 帧移 + 抛物线插值 + 仿射漂移拟合保证
  （实测最差 12.4ms ≈ 0.37 帧@30fps）。
- 设备自动音色聚类受“所有机位共享同一节目频谱”影响，对 7 个差异机位的区分有限，
  因此产品中**机位分组以导入页手动指派 / 数据集真值自动指派为准**，聚类仅作建议；
  重启段“挂回原机子时间线”由声音对齐的全局放置保证（验证中 4 个重启段误差 ≤12.4ms）。
- 导出为单进程 WebCodecs 流水线，长片（数小时）导出建议先在时间线把 EDL 裁剪为宣传片长度；
  浏览器冒烟验证了 8s 短 EDL 的完整编码封装链路。
