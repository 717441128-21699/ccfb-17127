// 页面 1：素材导入（文件/文件夹/内置演示；解码状态；机位分组指派）
import { h, clear, fmtDuration } from '../dom';
import { button, card, badge, emptyState } from '../widgets';
import { store, type ClipRow } from '../../app/state';
import { ingestFiles, ingestDemo } from '../../app/ingest';

const CAMERA_PRESETS = ['CAM1', 'CAM2', 'CAM3', 'CAM4', 'CAM5', 'CAM6', 'CAM7', 'ORPHAN'];

export function mountImport(root: HTMLElement): () => void {
  const fileInput = h('input', { type: 'file', accept: 'video/*,audio/*,.wav,.mp4,.mov,.mkv,.m4a', multiple: true, style: 'display:none',
    onchange: (e: Event) => { const f = (e.target as HTMLInputElement).files; if (f?.length) void ingestFiles(f); (e.target as HTMLInputElement).value = ''; } });
  const folderInput = h('input', { type: 'file', multiple: true, webkitdirectory: '', directory: '', style: 'display:none',
    onchange: (e: Event) => { const f = (e.target as HTMLInputElement).files; if (f?.length) void ingestFiles(f); (e.target as HTMLInputElement).value = ''; } });

  const drop = h('div', { class: 'dropzone',
    ondragover: (e: DragEvent) => { e.preventDefault(); drop.classList.add('dragover'); },
    ondragleave: () => drop.classList.remove('dragover'),
    ondrop: (e: DragEvent) => { e.preventDefault(); drop.classList.remove('dragover'); if (e.dataTransfer?.files?.length) void ingestFiles(e.dataTransfer.files); },
  },
    h('div', { class: 'drop-icon' }, '🎬'),
    h('div', { class: 'drop-title' }, '把几台手机拍的冬捕素材拖到这里'),
    h('div', { class: 'drop-desc' }, '支持 MP4/MOV/MKV/WAV/M4A；可一次选几十段。也可选择合成数据集文件夹（含 ground-truth.json 自动识别机位）'),
    h('div', { class: 'drop-actions' },
      button('选择视频/音频文件', () => fileInput.click(), { primary: true, icon: '📁' }),
      button('选择数据集文件夹', () => folderInput.click(), { icon: '📂' }),
      button('一键生成内置演示素材', () => void ingestDemo(), { icon: '✨' }),
    ),
    fileInput, folderInput,
  );

  const statusLine = h('div', { class: 'import-status' });
  const listWrap = h('div', {});
  const headActions = h('div', { class: 'row gap' },
    button('开始声音对齐 →', () => {
      const ready = store.get().clips.filter((c) => c.decodeState === 'ready');
      if (ready.length < 2) { store.set({ notice: '至少需要 2 段已就绪素材' }); return; }
      store.set({ page: 'align', notice: null });
    }, { primary: true, icon: '🎯' }),
  );

  const head = card('① 素材导入', [
    drop,
    statusLine,
  ], { actions: [headActions], hint: 'Web Audio 解码 · 机位可手动分组' });

  const listCard = card('素材清单与机位分组', listWrap, {
    hint: '同一台手机冻关机重启后的分段，请分到同一机位组',
    actions: [h('span', { class: 'muted', id: 'clip-count' })],
  });

  root.append(head, listCard);

  function cameraOptions(current: string): HTMLOptionElement[] {
    const groups = new Set<string>([...CAMERA_PRESETS, ...store.get().clips.map((c) => c.cameraGroup)]);
    if (!groups.has(current)) groups.add(current);
    return [...groups].sort().map((g) => h('option', { value: g, selected: g === current }, g));
  }

  function renderList(): void {
    clear(listWrap);
    const clips = store.get().clips;
    const countEl = root.querySelector('#clip-count');
    if (countEl) countEl.textContent = `${clips.length} 段`;
    if (clips.length === 0) {
      listWrap.append(emptyState('📥', '还没有素材', '导入真实拍摄素材，或点“一键生成内置演示素材”体验完整对齐流程'));
      return;
    }
    const table = h('div', { class: 'table-wrap' },
      h('table', { class: 'clip-table' },
        h('thead', {}, h('tr', {},
          h('th', { style: 'width:64px' }, '画面'),
          h('th', {}, '文件'),
          h('th', { style: 'width:90px' }, '时长'),
          h('th', { style: 'width:110px' }, '类型'),
          h('th', { style: 'width:200px' }, '机位组（同机重启段归一组）'),
          h('th', { style: 'width:110px' }, '解码'),
          h('th', { style: 'width:56px' }, ''),
        )),
        h('tbody', {}, ...clips.map((c) => row(c))),
      ),
      h('datalist', { id: 'camera-group-list' }, ...[...new Set(clips.map((c) => c.cameraGroup))].map((g) => h('option', { value: g }))),
    );
    listWrap.append(table);
  }

  function row(c: ClipRow): HTMLElement {
    const thumb = c.thumbUrl
      ? h('img', { class: 'thumb', src: c.thumbUrl, alt: '' })
      : h('div', { class: `thumb thumb-placeholder ${c.kind === 'demo' ? 'thumb-demo' : ''}` }, c.kind === 'video' ? '🎞️' : c.kind === 'demo' ? '✨' : '🔊');
    const groupInput = h('input', {
      class: 'input camera-input', list: 'camera-group-list', value: c.cameraGroup,
      onchange: (e: Event) => {
        const g = (e.target as HTMLInputElement).value.trim() || c.cameraGroup;
        store.updateClip(c.id, { cameraGroup: g });
      },
    });
    const statusBadge = c.decodeState === 'ready' ? badge('就绪', 'ok')
      : c.decodeState === 'decoding' ? badge('解码中…', 'warn')
      : badge('失败', 'bad');
    return h('tr', { class: c.decodeState === 'error' ? 'row-error' : '' },
      h('td', {}, thumb),
      h('td', {}, h('div', { class: 'clip-name', title: c.name }, c.name), h('div', { class: 'clip-sub' }, c.cameraLabel || '')),
      h('td', { class: 'num' }, c.durationSec ? fmtDuration(c.durationSec) : '—'),
      h('td', {}, c.kind === 'video' ? badge(`${c.width ?? '?'}×${c.height ?? '?'}`, 'info') : c.kind === 'demo' ? badge('合成', 'muted') : badge('音频', 'muted')),
      h('td', {}, groupInput),
      h('td', {}, statusBadge, c.error ? h('div', { class: 'row-err', title: c.error }, c.error.slice(0, 40)) : null),
      h('td', {}, button('删除', () => {
        if (c.objectUrl) URL.revokeObjectURL(c.objectUrl);
        store.set({ clips: store.get().clips.filter((x) => x.id !== c.id) });
      }, { small: true, danger: true })),
    );
  }

  const unsub = store.subscribe((s) => {
    statusLine.textContent = s.notice ?? '';
    // 列表在 clips 变化或解码状态变化时重建（进度不经过这里）
    renderList();
  });
  renderList();
  return () => { unsub(); root.replaceChildren(); };
}
