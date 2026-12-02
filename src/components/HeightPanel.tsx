import { useEffect, useState } from 'react';
import { useStore } from '../editor/useStore';
import { Icon } from './Icon';
import type { HeightBoxData, HeightFaceId } from '../core/height';

/** 本地定时刷新：读取 rAF 写入的帧统计，不 bump store.version（避免画布重绘循环）。 */
function useStatsTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

/**
 * 整数数字框：输入期只改本地草稿，失焦/回车时才校验提交；
 * 非法（非整数或低于 min）自动回退到上一个合法值，避免把中间态写进模型。
 */
function IntField({ value, min, onCommit }: { value: number; min?: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (Number.isInteger(v) && (min === undefined || v >= min)) onCommit(v);
    else setText(String(value));
  };
  return (
    <input
      className="num-input"
      type="number"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setText(String(value));
      }}
    />
  );
}

const FACE_META: Array<{ id: HeightFaceId; label: string }> = [
  { id: 'top', label: '顶面' },
  { id: 'left', label: '左墙 y=y+h' },
  { id: 'right', label: '右墙 x=x+w' },
];

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** 等角高度预览的编辑面板：体增删改、地面设置、策略切换与基准指标。 */
export function HeightPanel() {
  const store = useStore();
  const scene = store.heightScene;
  const selected = scene.boxes.find((b) => b.id === store.selectedHeightBoxId) ?? null;
  const [benchBusy, setBenchBusy] = useState(false);
  useStatsTick(300);

  const update = (patch: Partial<HeightBoxData>) => {
    if (selected) store.updateHeightBox(selected.id, patch);
  };

  const runBench = () => {
    setBenchBusy(true);
    // 让按钮状态先渲染，再同步执行测量（纯 CPU）。
    setTimeout(() => {
      store.runHeightBenchmark();
      setBenchBusy(false);
    }, 30);
  };

  return (
    <aside className="panel panel-right height-panel">
      <section className="section">
        <div className="section-head">
          <span>高度体（{scene.boxes.length}）</span>
          <div className="head-actions">
            <button className="mini-btn" title="新增长方体" onClick={() => store.addHeightBox()}>
              <Icon name="plus" />
            </button>
            <button className="mini-btn" title="载入高矮交错/重叠/紧贴演示场景" onClick={() => store.loadDemoHeight()}>
              <Icon name="spark" />
            </button>
          </div>
        </div>
        <div className="section-body">
          <div className="height-box-list">
            {scene.boxes.length === 0 && (
              <div className="inspect-empty">还没有高度体。点 <strong>＋</strong> 新增，或点火花图标载入演示场景。</div>
            )}
            {scene.boxes.map((b, i) => (
              <div
                key={b.id}
                className={`height-box-item ${b.id === store.selectedHeightBoxId ? 'active' : ''}`}
                onClick={() => store.selectHeightBox(b.id)}
              >
                <span className="box-swatches">
                  <i style={{ background: b.topColor }} title="顶面" />
                  <i style={{ background: b.leftColor }} title="左墙" />
                  <i style={{ background: b.rightColor }} title="右墙" />
                </span>
                <span className="box-meta">
                  {b.name ?? `体 ${i + 1}`}
                  <code>
                    ({b.x},{b.y}) {b.w}×{b.h}×{b.height}
                  </code>
                </span>
                <button
                  className="mini-btn danger"
                  title="删除（后体与地面立即露出，不影响二维地形）"
                  onClick={(e) => {
                    e.stopPropagation();
                    store.removeHeightBox(b.id);
                  }}
                >
                  <Icon name="trash" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      {selected && (
        <section className="section">
          <div className="section-head">
            <span>编辑 {selected.name ?? '选中体'}</span>
          </div>
          <div className="section-body">
            <div className="form-row">
              <label>x</label>
              <IntField value={selected.x} onCommit={(v) => update({ x: v })} />
              <label>y</label>
              <IntField value={selected.y} onCommit={(v) => update({ y: v })} />
            </div>
            <div className="form-row">
              <label>底宽 w</label>
              <IntField value={selected.w} min={1} onCommit={(v) => update({ w: v })} />
              <label>底高 h</label>
              <IntField value={selected.h} min={1} onCommit={(v) => update({ h: v })} />
            </div>
            <div className="form-row">
              <label>高度 z</label>
              <IntField value={selected.height} min={1} onCommit={(v) => update({ height: v })} />
              <span className="atlas-hint" style={{ margin: 0 }}>底面整数格、高度正整数；坐标可为负</span>
            </div>
            <div className="face-color-grid">
              {FACE_META.map((f) => (
                <label key={f.id} className="face-color-row">
                  <span>{f.label}</span>
                  <input
                    type="color"
                    value={store.boxFaceColor(selected.id, f.id)}
                    onChange={(e) => store.setBoxFaceColor(selected.id, f.id, e.target.value)}
                  />
                  <code>{store.boxFaceColor(selected.id, f.id)}</code>
                </label>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <span>地面合成</span>
        </div>
        <div className="section-body">
          <div className="form-row">
            <label>矩形 x</label>
            <IntField value={scene.ground.rect.x} onCommit={(v) => store.setGroundRect({ x: v })} />
            <label>y</label>
            <IntField value={scene.ground.rect.y} onCommit={(v) => store.setGroundRect({ y: v })} />
          </div>
          <div className="form-row">
            <label>宽 w</label>
            <IntField value={scene.ground.rect.w} min={1} onCommit={(v) => store.setGroundRect({ w: v })} />
            <label>高 h</label>
            <IntField value={scene.ground.rect.h} min={1} onCommit={(v) => store.setGroundRect({ h: v })} />
          </div>
          <label className="face-color-row">
            <span>不透明背景色</span>
            <input type="color" value={scene.ground.background}
              onChange={(e) => store.setGroundBackground(e.target.value)} />
            <code>{scene.ground.background}</code>
          </label>
          <p className="atlas-hint">
            先铺背景色，再按平面图层数组顺序（仅地面合成用）叠当前地图纹理；平面编辑后此纹理才重合成，
            高度体编辑不会触发，也不会回写二维地形。
          </p>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <span>渲染策略与指标</span>
        </div>
        <div className="section-body">
          <div className="seg" style={{ width: '100%' }}>
            <button className={store.heightStrategy === 'raster' ? 'active' : ''} onClick={() => store.setHeightStrategy('raster')}>
              面光栅+深度缓冲
            </button>
            <button className={store.heightStrategy === 'raycast' ? 'active' : ''} onClick={() => store.setHeightStrategy('raycast')}>
              射线求交
            </button>
          </div>
          <div className="form-row" style={{ marginTop: 8 }}>
            <button className="btn" onClick={() => store.fitHeightCamera()}>
              <Icon name="fit" /> 适应场景
            </button>
            <button className="btn" disabled={benchBusy} onClick={runBench}>
              <Icon name="play" /> {benchBusy ? '测量中…' : '窗口基准测量'}
            </button>
          </div>
          {store.heightStats && <HeightStats />}
          {store.heightBenchmark.length > 0 && <BenchmarkTable />}
        </div>
      </section>
    </aside>
  );
}

function HeightStats() {
  const s = useStore().heightStats!;
  const isRaster = s.strategy === 'raster';
  return (
    <div className="stats-grid" style={{ marginTop: 8 }}>
      <div className="stat-card">
        <div className="stat-label">窗口像素</div>
        <div className="stat-value">{fmt(s.pixelCount)}</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">体覆盖像素</div>
        <div className="stat-value">{fmt(s.boxCoveredPixels)}</div>
      </div>
      {isRaster ? (
        <>
          <div className="stat-card warn">
            <div className="stat-label">深度缓冲元素</div>
            <div className="stat-value">{fmt(s.depthEntries)}</div>
          </div>
          <div className="stat-card warn">
            <div className="stat-label">深度覆盖写入</div>
            <div className="stat-value">{fmt(s.depthWrites)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">三角形片元候选</div>
            <div className="stat-value">{fmt(s.fragmentCandidates)}</div>
          </div>
        </>
      ) : (
        <>
          <div className="stat-card good">
            <div className="stat-label">深度缓冲元素</div>
            <div className="stat-value">0</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">slab 求交候选</div>
            <div className="stat-value">{fmt(s.rayCandidateTests)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">包围盒剔除 / 命中</div>
            <div className="stat-value">{fmt(s.rayBboxSkipped)} / {fmt(s.rayHits)}</div>
          </div>
        </>
      )}
      <div className="stat-card">
        <div className="stat-label">缓冲内存</div>
        <div className="stat-value">{fmtBytes(s.frameBufferBytes)}</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">本帧耗时</div>
        <div className="stat-value">{s.renderMs.toFixed(2)}ms</div>
      </div>
    </div>
  );
}

function BenchmarkTable() {
  const rows = useStore().heightBenchmark;
  return (
    <div className="bench-box">
      <div className="bench-title">同场景增大窗口（两策略逐像素一致才显示 ✓）</div>
      <table className="bench-table">
        <thead>
          <tr>
            <th>窗口</th>
            <th>深度像素</th>
            <th>光栅写入</th>
            <th>射线候选</th>
            <th>一致</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.width}x${r.height}`}>
              <td>{r.width}×{r.height}</td>
              <td>{fmt(r.raster.depthEntries)}</td>
              <td>{fmt(r.raster.depthWrites)}</td>
              <td>{fmt(r.raycast.rayCandidateTests)}</td>
              <td style={{ color: r.identical ? 'var(--ok)' : 'var(--error)' }}>{r.identical ? '✓' : `✕${r.mismatchCount}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="atlas-hint">
        光栅保留窗口大小的深度数据、承受重叠面重复写入；射线不保留整张深度缓冲，
        但窗口变大时每像素都要访问体（或屏幕包围盒索引），候选数随像素×体数增长。
      </p>
    </div>
  );
}
