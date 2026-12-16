import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Html, Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { GHOST_COLOR, MARKER_COLOR, type Bar, type Board, type Preset } from "./model";

const GAP = 0.14;
const SIZE = 1 - GAP;

/** World position of a grid cell, centred on the board. */
function world(b: Board, x: number, z: number): [number, number] {
  return [x - (b.cols - 1) / 2, z - (b.rows - 1) / 2];
}

interface Inst { key: string; bar: Bar; x: number; z: number; y0: number; h: number; color: string }

/** Flattens bars into one instance per stacked segment, keyed so animation follows each block across views. */
function instances(board: Board, kind: "solid" | "ghost"): Inst[] {
  const out: Inst[] = [];
  for (const bar of board.bars) {
    const [x, z] = world(board, bar.x, bar.z);
    if (kind === "ghost") {
      if (bar.ghost) out.push({ key: `${bar.key}:g`, bar, x, z, y0: 0, h: bar.ghost.h, color: GHOST_COLOR[bar.ghost.kind] });
      continue;
    }
    let y = 0;
    bar.segs.forEach((s, i) => {
      out.push({ key: `${bar.key}:${i}`, bar, x, z, y0: y, h: s.h, color: bar.dim ? mixGrey(s.color) : s.color });
      y += s.h;
    });
  }
  return out;
}
const mixGrey = (hex: string) => `#${new THREE.Color(hex).lerp(new THREE.Color("#9AA59F"), 0.55).getHexString()}`;

/**
 * One instanced mesh for a set of blocks. Each block eases from where it was to where
 * the new board puts it (or appears instantly with reduced motion).
 */
function Blocks({ board, kind, onHover, onPick, selected, instant }: {
  board: Board; kind: "solid" | "ghost"; onHover: (k: string | null) => void; onPick: (k: string) => void; selected: string | null; instant: boolean;
}) {
  const list = useMemo(() => instances(board, kind), [board, kind]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const cur = useRef(new Map<string, { x: number; z: number; y0: number; h: number }>());
  const invalidate = useThree((s) => s.invalidate);
  const tmp = useMemo(() => new THREE.Object3D(), []);
  const col = useMemo(() => new THREE.Color(), []);
  const cap = Math.max(16, list.length);

  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    list.forEach((it, i) => {
      col.set(it.color);
      if (it.bar.key === selected) col.lerp(new THREE.Color("#ffffff"), 0.35);
      m.setColorAt(i, col);
    });
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.count = list.length;
    invalidate();
  }, [list, selected, col, invalidate]);

  useFrame((_, dt) => {
    const m = mesh.current;
    if (!m) return;
    const k = instant ? 1 : 1 - Math.exp(-dt * 9);
    let moving = false;
    const seen = new Set<string>();
    list.forEach((it, i) => {
      seen.add(it.key);
      let c = cur.current.get(it.key);
      if (!c) { c = { x: it.x, z: it.z, y0: 0, h: 0 }; cur.current.set(it.key, c); }
      c.x += (it.x - c.x) * k; c.z += (it.z - c.z) * k; c.y0 += (it.y0 - c.y0) * k; c.h += (it.h - c.h) * k;
      if (Math.abs(it.h - c.h) > 0.002 || Math.abs(it.x - c.x) > 0.002 || Math.abs(it.z - c.z) > 0.002 || Math.abs(it.y0 - c.y0) > 0.002) moving = true;
      const lift = it.bar.key === selected ? 0.25 : 0;
      tmp.position.set(c.x, c.y0 + c.h / 2 + lift, c.z);
      tmp.scale.set(SIZE, Math.max(0.001, c.h), SIZE);
      tmp.updateMatrix();
      m.setMatrixAt(i, tmp.matrix);
    });
    for (const key of cur.current.keys()) if (!seen.has(key)) cur.current.delete(key);
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
    if (moving) invalidate();
  });

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.instanceId != null ? list[e.instanceId]?.bar.key ?? null : null);
  return (
    <instancedMesh
      key={cap} ref={mesh} args={[undefined, undefined, cap]} castShadow={kind === "solid"} receiveShadow
      onPointerMove={(e) => { e.stopPropagation(); onHover(pick(e)); }}
      onPointerOut={() => onHover(null)}
      onClick={(e) => { e.stopPropagation(); const k = pick(e); if (k) onPick(k); }}
    >
      <boxGeometry args={[1, 1, 1]} />
      {kind === "solid"
        ? <meshStandardMaterial roughness={0.55} metalness={0.05} />
        : <meshStandardMaterial transparent opacity={0.28} depthWrite={false} roughness={0.9} />}
    </instancedMesh>
  );
}

/** Event markers float above their day: one small gem each, stacked. */
function Markers({ board }: { board: Board }) {
  const list = useMemo(() => {
    const out: { x: number; y: number; z: number; color: string }[] = [];
    for (const b of board.bars) {
      if (!b.markers.length) continue;
      const [x, z] = world(board, b.x, b.z);
      const top = b.segs.reduce((a, s) => a + s.h, 0) || b.ghost?.h || 0;
      b.markers.forEach((m, i) => out.push({ x, z, y: top + 0.32 + i * 0.3, color: MARKER_COLOR[m] }));
    }
    return out;
  }, [board]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    const c = new THREE.Color();
    list.forEach((p, i) => {
      o.position.set(p.x, p.y, p.z); o.scale.setScalar(0.17); o.updateMatrix();
      m.setMatrixAt(i, o.matrix); m.setColorAt(i, c.set(p.color));
    });
    m.count = list.length;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    invalidate();
  }, [list, invalidate]);
  return (
    <instancedMesh key={Math.max(8, list.length)} ref={mesh} args={[undefined, undefined, Math.max(8, list.length)]} raycast={() => null}>
      <octahedronGeometry args={[1, 0]} />
      <meshStandardMaterial emissiveIntensity={0.35} emissive="#ffffff" roughness={0.3} />
    </instancedMesh>
  );
}

/** Base plates under each cycle (all-time view stacks them front to back). */
function Plates({ board, onPlate }: { board: Board; onPlate: (cycle: number) => void }) {
  return (
    <>
      {board.plates.map((p) => {
        const z0 = p.z0 - (board.rows - 1) / 2;
        const z1 = p.z1 - (board.rows - 1) / 2;
        return (
          <group key={p.cycle}>
            <mesh position={[0, -0.06, (z0 + z1) / 2]} receiveShadow onClick={(e) => { e.stopPropagation(); onPlate(p.cycle); }}>
              <boxGeometry args={[board.cols + 0.5, 0.1, z1 - z0 + 1.5]} />
              <meshStandardMaterial color={p.dim ? "#8E9E93" : "#C8F25A"} transparent opacity={p.dim ? 0.18 : 0.3} />
            </mesh>
          </group>
        );
      })}
    </>
  );
}

/** Goal ribbon: a wall beside the cycle with expected (dashed) and actual progress to the target per week. */
function Ribbon({ board, portal }: { board: Board; portal: Portal }) {
  if (!board.ribbon) return null;
  const x = board.cols / 2 + 0.6;
  const pt = ([z, s]: [number, number]): [number, number, number] => [x, s * 2.6 + 0.05, z - (board.rows - 1) / 2];
  const z0 = -(board.rows - 1) / 2 - 0.5;
  const z1 = (board.rows - 1) / 2 + 0.5;
  return (
    <group>
      <mesh position={[x + 0.02, 1.35, 0]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[z1 - z0, 2.7]} />
        <meshBasicMaterial color="#9AA59F" transparent opacity={0.08} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <Line points={[[x, 2.65, z0], [x, 2.65, z1]]} color="#9AA59F" lineWidth={1} dashed dashSize={0.15} gapSize={0.1} />
      <Line points={board.ribbon.expected.map(pt)} color="#9AA59F" lineWidth={2} dashed dashSize={0.2} gapSize={0.12} />
      {board.ribbon.actual.length > 1 && <Line points={board.ribbon.actual.map(pt)} color="#009E73" lineWidth={4} />}
      <Html portal={portal} position={[x, 2.95, z0]} center className="b3-label b3-goal">Target</Html>
    </group>
  );
}

/** Labels draw over the scene, so the day letters go along the front edge, nearest the camera. */
function Labels({ board, onRow, portal }: { board: Board; onRow: (monday: string) => void; portal: Portal }) {
  const left = -board.cols / 2 - 0.35;
  return (
    <>
      {board.colLabels.map((t, x) => (
        <Html portal={portal} key={`c${x}`} position={[x - (board.cols - 1) / 2, 0, board.rows / 2 + 0.55]} center className="b3-label">{t}</Html>
      ))}
      {board.rowLabels.map((r) => (
        <Html portal={portal} key={`r${r.z}`} position={[left, 0, r.z - (board.rows - 1) / 2]} center className="b3-label b3-row" style={{ transform: "translateX(-50%)" }}>
          {r.monday ? <button type="button" onClick={() => onRow(r.monday!)}>{r.text}</button> : <span>{r.text}</span>}
        </Html>
      ))}
    </>
  );
}

/** Eases the camera to a preset, or to a picked block; hands control back as soon as the user drags. */
function CameraRig({ board, preset, focus, instant, controls }: {
  board: Board; preset: Preset; focus: [number, number, number] | null; instant: boolean; controls: React.RefObject<OrbitControlsImpl | null>;
}) {
  const { camera, invalidate } = useThree();
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const span = Math.max(board.cols, board.rows, 6);
  useEffect(() => {
    const target = focus ? new THREE.Vector3(...focus) : new THREE.Vector3(0, 0, 0);
    let pos: THREE.Vector3;
    if (focus) {
      const dir = camera.position.clone().sub(controls.current?.target ?? new THREE.Vector3()).normalize();
      pos = target.clone().add(dir.multiplyScalar(Math.max(7, span * 0.45)));
    } else if (preset === "top") pos = new THREE.Vector3(0, span * 1.9, 0.01);
    else if (preset === "skyline") pos = new THREE.Vector3(0, span * 0.2, span * 1.75);
    else pos = new THREE.Vector3(span * 0.85, span * 1.1, span * 1.45);
    goal.current = { pos, target };
    invalidate();
  }, [preset, focus, span, camera, controls, invalidate]);
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const stop = () => { goal.current = null; };
    c.addEventListener("start", stop);
    return () => c.removeEventListener("start", stop);
  }, [controls]);
  useFrame((_, dt) => {
    const g = goal.current;
    const c = controls.current;
    if (!g || !c) return;
    const k = instant ? 1 : 1 - Math.exp(-dt * 5);
    camera.position.lerp(g.pos, k);
    c.target.lerp(g.target, k);
    c.update();
    if (camera.position.distanceTo(g.pos) < 0.01 && c.target.distanceTo(g.target) < 0.01) goal.current = null;
    else invalidate();
  });
  return null;
}

/**
 * drei's Html labels mount into a container. A fixed one (this wrapper) stops them
 * remounting when the canvas connects its pointer events.
 */
type Portal = React.RefObject<HTMLDivElement>;

export interface SceneProps {
  board: Board;
  preset: Preset;
  selected: string | null;
  instant: boolean;
  onHover: (key: string | null) => void;
  onSelect: (key: string) => void;
  onRow: (monday: string) => void;
  onPlate: (cycle: number) => void;
}

export default function BoardScene({ board, preset, selected, instant, onHover, onSelect, onRow, onPlate }: SceneProps) {
  const controls = useRef<OrbitControlsImpl>(null);
  const wrap = useRef<HTMLDivElement>(null) as Portal;
  const focus = useMemo<[number, number, number] | null>(() => {
    const b = board.bars.find((x) => x.key === selected);
    if (!b) return null;
    const [x, z] = world(board, b.x, b.z);
    return [x, (b.segs.reduce((a, s) => a + s.h, 0) || 0.3) / 2, z];
  }, [board, selected]);
  const narrow = typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches;
  return (
    <div ref={wrap} style={{ position: "absolute", inset: 0 }}>
    <Canvas
      frameloop="demand" shadows={!narrow} dpr={narrow ? [1, 1.5] : [1, 2]}
      camera={{ position: [8, 9, 12], fov: 40, near: 0.1, far: 400 }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      onPointerMissed={() => onHover(null)}
    >
      <ambientLight intensity={0.75} />
      <directionalLight position={[8, 14, 6]} intensity={1.35} castShadow={!narrow} shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.03}>
        <orthographicCamera attach="shadow-camera" args={[-30, 30, 30, -30, 0.1, 80]} />
      </directionalLight>
      <hemisphereLight args={["#ffffff", "#5b6b62", 0.35]} />
      <Plates board={board} onPlate={onPlate} />
      <Blocks board={board} kind="solid" onHover={onHover} onPick={onSelect} selected={selected} instant={instant} />
      <Blocks board={board} kind="ghost" onHover={onHover} onPick={onSelect} selected={selected} instant={instant} />
      <Markers board={board} />
      <Ribbon board={board} portal={wrap} />
      <Labels board={board} onRow={onRow} portal={wrap} />
      <OrbitControls
        ref={controls} makeDefault enableDamping dampingFactor={0.12} minDistance={3} maxDistance={140}
        maxPolarAngle={Math.PI / 2.08} screenSpacePanning
      />
      <CameraRig board={board} preset={preset} focus={focus} instant={instant} controls={controls} />
    </Canvas>
    </div>
  );
}
