import { useEffect, useRef } from 'react';
import { useStore } from '../editor/useStore';
import { renderHeight, type HeightRenderResult } from '../core/heightRender';
import { FACE_LABEL, boxScreenBounds, toRuntimeBoxes, worldToScreen } from '../core/height';

/**
 * 等角高度画布：
 *  - 按需 rAF（store 版本变化或尺寸/策略变化才重算，不平移时不烧 CPU）；
 *  - 输出按设备像素分辨率渲染，相机同步乘 dpr，像素中心采样与导出完全同源；
 *  - 指针：拖拽平移、滚轮以光标为锚缩放、左键拾取（画面最前对象/面 + 反算世界点）；
 *  - 叠加：选中体棱边、平面编辑同一位置标记、拾取点标记。
 */
export function HeightCanvas() {
  const store = useStore();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const lastVersion = useRef(-1);
  const lastResult = useRef<HeightRenderResult | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = { w: 0, h: 0, dpr: 1 };
    let raf = 0;
    let pan: { pointerId: number; startX: number; startY: number; ou: number; ov: number; moved: boolean } | null = null;
    // 悬停拾取节流：移动事件高频，全量渲染只按 ~80ms 节拍响应，避免每像素重算。
    let lastHoverAt = 0;
    let hoverPending: { x: number; y: number } | null = null;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size.w = Math.max(1, rect.width);
      size.h = Math.max(1, rect.height);
      size.dpr = dpr;
      canvas.width = Math.round(size.w * dpr);
      canvas.height = Math.round(size.h * dpr);
      canvas.style.width = `${size.w}px`;
      canvas.style.height = `${size.h}px`;
      store.setHeightViewSize(size.w, size.h);
      lastVersion.current = -1; // 强制重绘
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();

    const draw = () => {
      const scene = store.heightScene;
      const sampler = store.getHeightSampler();
      store.clearGroundDirtyFlag();
      const { w, h, dpr } = size;
      const cam = scene.camera;
      const effCam = { scale: cam.scale * dpr, offsetU: cam.offsetU * dpr, offsetV: cam.offsetV * dpr };
      const renderScene = { ...scene, camera: effCam };
      const result = renderHeight(renderScene, sampler, Math.round(w * dpr), Math.round(h * dpr), store.heightStrategy);
      lastResult.current = result;
      store.setHeightStats(result.stats);
      const image = new ImageData(result.rgba, result.width, result.height);
      // putImageData 不受变换影响；写入后切到 dpr 缩放，让矢量叠加层统一用 CSS 像素坐标。
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.putImageData(image, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
      drawOverlays(ctx, w, h);
    };

    const drawOverlays = (c: CanvasRenderingContext2D, w: number, h: number) => {
      const scene = store.heightScene;
      const cam = scene.camera;
      // 选中体：高亮屏幕包围盒与底面棱。
      const selId = store.selectedHeightBoxId;
      if (selId) {
        const box = toRuntimeBoxes(scene.boxes).find((b) => b.id === selId);
        if (box) {
          const bb = boxScreenBounds(box, cam);
          c.strokeStyle = '#ffd98a';
          c.lineWidth = 1.5;
          c.setLineDash([5, 4]);
          c.strokeRect(bb.minU - 2, bb.minV - 2, bb.maxU - bb.minU + 4, bb.maxV - bb.minV + 4);
          c.setLineDash([]);
        }
      }
      // 平面编辑的同一位置标记（选中格中心，z=0）。
      const marker = store.flatMarkerScreen();
      if (marker) {
        c.strokeStyle = '#4cc38a';
        c.lineWidth = 2;
        c.beginPath();
        c.arc(marker.u, marker.v, 7, 0, Math.PI * 2);
        c.stroke();
        c.beginPath();
        c.moveTo(marker.u - 11, marker.v);
        c.lineTo(marker.u + 11, marker.v);
        c.moveTo(marker.u, marker.v - 11);
        c.lineTo(marker.u, marker.v + 11);
        c.stroke();
      }
      // 拾取点。
      const pick = store.heightPick;
      if (pick && pick.kind !== 'empty') {
        const s = worldToScreen(pick.point, cam);
        c.fillStyle = pick.kind === 'box' ? '#ffd98a' : '#9fc0ff';
        c.beginPath();
        c.arc(s.u, s.v, 4, 0, Math.PI * 2);
        c.fill();
      }
      void w;
      void h;
    };

    const loop = () => {
      // 冲刷节流中的悬停拾取（鼠标停下后仍能更新最后位置）。
      if (hoverPending && performance.now() - lastHoverAt >= 80) {
        lastHoverAt = performance.now();
        const hp = hoverPending;
        hoverPending = null;
        store.pickHeightAt(hp.x, hp.y, true);
      }
      // 仅在版本变化（相机/场景/拾取/策略/尺寸）时重算并重绘，空闲帧不做任何写入。
      if (store.version !== lastVersion.current || !lastResult.current) {
        try {
          draw();
        } catch (e) {
          console.error(e);
        }
        lastVersion.current = store.version;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const local = (e: { clientX: number; clientY: number }) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const onDown = (e: PointerEvent) => {
      const p = local(e);
      canvas.setPointerCapture(e.pointerId);
      pan = {
        pointerId: e.pointerId,
        startX: p.x,
        startY: p.y,
        ou: store.heightScene.camera.offsetU,
        ov: store.heightScene.camera.offsetV,
        moved: false,
      };
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      if (pan && e.pointerId === pan.pointerId) {
        const dx = p.x - pan.startX;
        const dy = p.y - pan.startY;
        if (Math.abs(dx) + Math.abs(dy) > 3) pan.moved = true;
        store.heightScene.camera.offsetU = pan.ou + dx;
        store.heightScene.camera.offsetV = pan.ov + dy;
        store.emit();
        return;
      }
      // 悬停拾取（不改变选择），节流到 ~80ms。
      const now = performance.now();
      hoverPending = p;
      if (now - lastHoverAt >= 80) {
        lastHoverAt = now;
        store.pickHeightAt(p.x, p.y, true);
        hoverPending = null;
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = local(e);
      const wasPan = pan?.moved ?? false;
      pan = null;
      if (!wasPan && e.button === 0) {
        store.pickHeightAt(p.x, p.y, false);
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      store.zoomHeightAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('wheel', onWheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const pick = store.heightPick;
  const hover = store.heightHoverPick;
  return (
    <div className="stage-wrap" ref={wrapRef}>
      <canvas ref={canvasRef} className="stage-canvas height-canvas" style={{ cursor: 'grab' }} />
      <div className="hint-bar">
        拖拽平移 · 滚轮以光标为锚缩放 · 左键拾取画面最前的体/面（不按二维包围框先到先得）·
        绿十字是平面编辑选中格的同一位置标记
      </div>
      <div className="stage-hud">
        <span className="hud-chip">策略 {store.heightStrategy === 'raster' ? '面光栅+深度缓冲' : '射线求交'}</span>
        <span className="hud-chip">缩放 {store.heightScene.camera.scale.toFixed(1)}px/单位</span>
        {store.isGroundDirty && <span className="hud-chip" style={{ color: '#ffd98a' }}>地面纹理待重合成</span>}
      </div>
      <div className="stage-badge">等角高度预览 · d=x+y+z（大者近）· (d,对象号,面号) 裁决</div>
      {(pick || hover) && (
        <div className="height-pick-hud">
          {pick && <PickLine title="点击拾取" p={pick} />}
          {hover && hover !== pick && <PickLine title="悬停" p={hover} dim />}
        </div>
      )}
    </div>
  );
}

function PickLine({ title, p, dim }: { title: string; p: NonNullable<ReturnType<typeof useStore>['heightPick']>; dim?: boolean }) {
  const store = useStore();
  const box = p.kind === 'box' ? store.heightScene.boxes.find((b) => b.id === p.boxId) : null;
  return (
    <div className={dim ? 'pick-line dim' : 'pick-line'}>
      <strong>{title}：</strong>
      {p.kind === 'box'
        ? `体「${box?.name ?? p.boxId}」#${p.seq} · ${p.face ? FACE_LABEL[p.face] : ''} · 世界点(${p.point.x.toFixed(3)}, ${p.point.y.toFixed(3)}, ${p.point.z.toFixed(3)}) · d=${p.d.toFixed(3)}`
        : p.kind === 'ground'
          ? `地面格 (${p.cell?.x}, ${p.cell?.y}) · 世界点(${p.point.x.toFixed(3)}, ${p.point.y.toFixed(3)}, 0)`
          : '场景外（背景）'}
    </div>
  );
}
