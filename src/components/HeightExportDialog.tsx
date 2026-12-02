import { useState } from 'react';
import { useStore } from '../editor/useStore';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { renderHeight, type RenderStrategy } from '../core/heightRender';
import { canvasToPngBlob, blobToCanvas } from '../render/tileDraw';

interface Verify {
  ok: boolean;
  detail: string;
  pngBytes: number;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * 等角高度 PNG 导出：与画布完全相同的像素中心采样与 (d,对象号,面号) 遮挡规则。
 * 导出倍率只改变输出像素密度（相机缩放同比放大），不改裁决。
 * 核对：① 另一策略同参数渲染逐像素 RGBA 一致；② PNG 文件回读与导出画布一致。
 */
export function HeightExportDialog() {
  const store = useStore();
  const [scale, setScale] = useState(1);
  const [strategy, setStrategy] = useState<RenderStrategy>(store.heightStrategy);
  const [busy, setBusy] = useState(false);
  const [verify, setVerify] = useState<Verify | null>(null);

  const { w, h } = store.heightViewSize;
  const outW = Math.round(w * scale);
  const outH = Math.round(h * scale);

  const build = (s: RenderStrategy, mul: number) => {
    const scene = store.heightScene;
    const cam = scene.camera;
    const renderScene = {
      ...scene,
      camera: { scale: cam.scale * mul, offsetU: cam.offsetU * mul, offsetV: cam.offsetV * mul },
    };
    return renderHeight(renderScene, store.getHeightSampler(), outW, outH, s);
  };

  const doExport = async () => {
    setBusy(true);
    try {
      const main = build(strategy, scale);
      const other: RenderStrategy = strategy === 'raster' ? 'raycast' : 'raster';
      const alt = build(other, scale);
      let rgbaMismatch = 0;
      for (let i = 0; i < main.rgba.length; i++) if (main.rgba[i] !== alt.rgba[i]) rgbaMismatch++;
      let ownerMismatch = 0;
      for (let i = 0; i < main.owner.length; i++) {
        if (main.owner[i] !== alt.owner[i] || main.face[i] !== alt.face[i]) ownerMismatch++;
      }

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d')!;
      ctx.putImageData(new ImageData(main.rgba, outW, outH), 0, 0);
      const blob = await canvasToPngBlob(canvas);
      downloadBlob(blob, `iso-height_${outW}x${outH}_${strategy}.png`);

      // PNG 回读逐像素核对。
      const back = await blobToCanvas(blob);
      const bctx = back.getContext('2d', { willReadFrequently: true })!;
      const backImg = bctx.getImageData(0, 0, outW, outH);
      let pngMismatch = 0;
      for (let i = 0; i < main.rgba.length; i++) if (main.rgba[i] !== backImg.data[i]) pngMismatch++;

      const ok = rgbaMismatch === 0 && ownerMismatch === 0 && pngMismatch === 0;
      setVerify({
        ok,
        pngBytes: blob.size,
        detail: ok
          ? `两策略 RGBA/归属逐像素一致（${outW * outH} 像素），PNG 回读零差异`
          : `RGBA 差异 ${rgbaMismatch} 通道、归属差异 ${ownerMismatch} 像素、PNG 回读差异 ${pngMismatch} 通道`,
      });
      store.showToast(ok ? '高度 PNG 已导出，双策略与回读核对通过' : '高度 PNG 核对发现差异', ok ? 'ok' : 'error');
    } catch (e) {
      setVerify({ ok: false, detail: (e as Error).message, pngBytes: 0 });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="导出等角高度 PNG（相同像素采样与遮挡规则）"
      onClose={() => store.setModal(null)}
      wide
      footer={
        <>
          <span style={{ marginRight: 'auto', fontSize: 11.5, color: 'var(--text-faint)' }}>
            输出 {outW}×{outH}px
          </span>
          <button className="btn" onClick={() => store.setModal(null)}>关闭</button>
          <button className="btn primary" disabled={busy} onClick={() => void doExport()}>
            <Icon name="png" /> {busy ? '导出中…' : '导出 PNG 并核对'}
          </button>
        </>
      }
    >
      <div className="form-row">
        <label>导出策略</label>
        <div className="seg">
          <button className={strategy === 'raster' ? 'active' : ''} onClick={() => setStrategy('raster')}>面光栅</button>
          <button className={strategy === 'raycast' ? 'active' : ''} onClick={() => setStrategy('raycast')}>射线</button>
        </div>
      </div>
      <div className="form-row">
        <label>导出倍率</label>
        <div className="seg">
          {[1, 2].map((k) => (
            <button key={k} className={scale === k ? 'active' : ''} onClick={() => setScale(k)}>{k}×</button>
          ))}
        </div>
        <span className="atlas-hint" style={{ margin: 0 }}>倍率同比放大相机，像素中心采样与遮挡裁决不变</span>
      </div>
      <div className="verify-box" style={{ background: 'rgba(0,0,0,.2)' }}>
        <div className="v-title" style={{ color: 'var(--text-dim)' }}>核对规则</div>
        <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--text-dim)', fontSize: 11.5, lineHeight: 1.7 }}>
          <li>导出画布与屏幕预览共用 renderHeight：像素中心、d=x+y+z、(d,稳定对象号,面号) 裁决完全相同。</li>
          <li>用另一策略以同参数渲染，逐像素比对 RGBA 与对象/面归属。</li>
          <li>PNG 编码后解码回画布，再与导出画布逐通道比对。</li>
        </ul>
      </div>
      {verify && (
        <div className={`verify-box ${verify.ok ? 'pass' : 'fail'}`}>
          <div className="v-title">
            <Icon name={verify.ok ? 'check' : 'close'} />
            {verify.ok ? '核对通过' : '核对失败'}
          </div>
          <div style={{ color: 'var(--text-dim)' }}>{verify.detail}{verify.pngBytes > 0 ? `；PNG ${verify.pngBytes} 字节` : ''}</div>
        </div>
      )}
    </Modal>
  );
}
