import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { ContactShadows, Environment, Html, OrbitControls } from "@react-three/drei";
import { Bloom, EffectComposer, SMAA, Vignette } from "@react-three/postprocessing";
import { buildDayScene, type DaySceneBuild } from "@/lib/embryo-day-scenes";

import { STAGES, type StageId } from "@/lib/embryo-stages";

type Plane = "sagittal" | "transverse" | "coronal";
type LabelInfo = { key: string; text: string; description: string };


export function EmbryoScene({
  day,
  xray,
  explode,
  slicePlane,
  sliceDepth,
  onLabels,
  selectedLabel,
  onSelectLabel,
  showLabels = true,
  resetKey = 0,
}: {
  day: number;
  xray: boolean;
  explode: number;
  slicePlane: Plane | "off";
  sliceDepth: number;
  onLabels: (labels: LabelInfo[]) => void;
  selectedLabel: string | null;
  onSelectLabel: (key: string | null) => void;
  showLabels?: boolean;
  resetKey?: number;
}) {

  return (
    <div
      className="absolute inset-0 touch-none"
      style={{
        background:
          "radial-gradient(ellipse 90% 70% at 50% 40%, #1a0f24 0%, #0b0616 45%, #05030b 100%)",
      }}
    >
      <Canvas
        shadows={false}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance", localClippingEnabled: true }}
        camera={{ position: [0, 0.4, 9], fov: 38, near: 0.05, far: 200 }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.15;
          gl.setClearColor(0x000000, 0);
        }}
      >
        <Suspense fallback={null}>
          <SceneContents
            day={day}
            xray={xray}
            explode={explode}
            slicePlane={slicePlane}
            sliceDepth={sliceDepth}
            onLabels={onLabels}
            selectedLabel={selectedLabel}
            onSelectLabel={onSelectLabel}
            showLabels={showLabels}
            resetKey={resetKey}
          />
        </Suspense>
        <OrbitControls
          enablePan={false}
          enableDamping
          dampingFactor={0.08}
          minDistance={1.5}
          maxDistance={22}
          rotateSpeed={0.85}
          zoomSpeed={0.9}
          makeDefault
        />
        <EffectComposer multisampling={0} enableNormalPass={false}>
          <Bloom intensity={0.35} luminanceThreshold={0.7} luminanceSmoothing={0.3} mipmapBlur />
          <Vignette eskil={false} offset={0.25} darkness={0.75} />
          <SMAA />
        </EffectComposer>
      </Canvas>
    </div>
  );
}

function SceneContents({
  day,
  xray,
  explode,
  slicePlane,
  sliceDepth,
  onLabels,
  selectedLabel,
  onSelectLabel,
  showLabels,
  resetKey,
}: {
  day: number;
  xray: boolean;
  explode: number;
  slicePlane: Plane | "off";
  sliceDepth: number;
  onLabels: (labels: LabelInfo[]) => void;
  selectedLabel: string | null;
  onSelectLabel: (key: string | null) => void;
  showLabels: boolean;
  resetKey: number;

}) {
  const { camera, gl, controls, scene } = useThree() as unknown as {
    camera: THREE.PerspectiveCamera;
    gl: THREE.WebGLRenderer;
    controls: { target: THREE.Vector3; update: () => void } | null;
    scene: THREE.Scene;
  };

  // Two-scene crossfade
  const [{ current, previous }, setBuilds] = useState<{ current: DaySceneBuild | null; previous: DaySceneBuild | null }>({
    current: null,
    previous: null,
  });
  const opacity = useRef({ curr: 1, prev: 0 });
  const dayStartT = useRef(0);
  const prevStartT = useRef(0);
  const nowT = useRef(0);

  // Clipping plane (shared) — kept in a stable ref
  const clipPlane = useRef(new THREE.Plane(new THREE.Vector3(1, 0, 0), 100));

  // Rebuild on day change
  useEffect(() => {
    const b = buildDayScene(day);
    // Tune meshes: mark transparent, prime baseOp, lower base opacity of outer shells
    const outerSet = new Set(b.outerMeshes);
    b.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = m.material as THREE.Material | THREE.Material[] | undefined;
      if (!mats) return;
      const arr = Array.isArray(mats) ? mats : [mats];
      for (const mm of arr) {
        const anyM = mm as THREE.Material & { opacity?: number; userData: { baseOp?: number } };
        if (anyM.userData.baseOp == null) {
          // Give outer shells a translucent baseline so interior is always visible
          const base = anyM.opacity ?? 1;
          anyM.userData.baseOp = outerSet.has(m) ? Math.min(base, 0.55) : base;
        }
      }
    });

    setBuilds((s) => ({ current: b, previous: s.current }));
    opacity.current.curr = 0;
    opacity.current.prev = 1;
    prevStartT.current = dayStartT.current;
    dayStartT.current = nowT.current;

    onLabels(b.labels.map((l) => ({ key: l.key, text: l.text, description: l.description })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  // Compute stable target camera distance whenever `current` is ready.
  const camTargetDist = useRef(9);
  useEffect(() => {
    if (!current) return;
    // Wait a tick so geometry positions settle
    const id = requestAnimationFrame(() => {
      const box = new THREE.Box3().setFromObject(current.group);
      if (box.isEmpty()) return;
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      const fov = (camera.fov * Math.PI) / 180;
      // 2.2x padding so subject sits comfortably in frame, not filling it
      const dist = (maxDim / (2 * Math.tan(fov / 2))) * 2.2;
      camTargetDist.current = Math.max(3.5, Math.min(20, dist));
    });
    return () => cancelAnimationFrame(id);
  }, [current, camera.fov]);

  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    nowT.current = t;

    // Camera distance lerp — keep user's orbit direction, adjust radius
    const dir = camera.position.clone().normalize();
    const currentR = camera.position.length();
    const nextR = currentR + (camTargetDist.current - currentR) * 0.05;
    camera.position.copy(dir.multiplyScalar(nextR));

    // Crossfade
    opacity.current.curr = Math.min(1, opacity.current.curr + 0.045);
    opacity.current.prev = Math.max(0, opacity.current.prev - 0.06);

    // Apply opacity multipliers + xray + clipping to both
    const apply = (b: DaySceneBuild | null, mult: number) => {
      if (!b) return;
      b.group.visible = mult > 0.01;
      b.group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        const mats = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (!mats) return;
        const arr = Array.isArray(mats) ? mats : [mats];
        const isOuter = b.outerMeshes.includes(mesh);
        const outerMult = xray && isOuter ? 0.12 : 1;
        for (const mm of arr) {
          const anyM = mm as THREE.Material & {
            opacity: number;
            transparent: boolean;
            depthWrite?: boolean;
            userData: { baseOp?: number };
            clippingPlanes?: THREE.Plane[] | null;
            clipShadows?: boolean;
          };
          const base = anyM.userData.baseOp ?? 1;
          anyM.transparent = true;
          const target = base * mult * outerMult;
          anyM.opacity += (target - anyM.opacity) * 0.25;
          // Prevent z-fighting for translucent shells
          if (isOuter && anyM.depthWrite !== false) anyM.depthWrite = false;
          anyM.clippingPlanes = slicePlane === "off" ? [] : [clipPlane.current];
          anyM.clipShadows = true;
        }
      });
      // Explode
      for (const ex of b.explodable) {
        const off = ex.dir.clone().multiplyScalar(explode * 1.5);
        ex.mesh.position.copy(ex.base).add(off);
      }
      // Per-day animation
      const localT = b === current ? t - dayStartT.current : t - prevStartT.current;
      b.update?.(localT);
    };

    apply(current, opacity.current.curr);
    apply(previous, opacity.current.prev);

    // When prev fully faded, dispose
    if (previous && opacity.current.prev <= 0) {
      previous.group.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
      });
      setBuilds((s) => ({ current: s.current, previous: null }));
    }

    // Slicing plane normal
    if (slicePlane !== "off") {
      const n = new THREE.Vector3();
      if (slicePlane === "sagittal") n.set(1, 0, 0);
      else if (slicePlane === "coronal") n.set(0, 0, 1);
      else n.set(0, 1, 0);
      clipPlane.current.normal.copy(n);
      clipPlane.current.constant = -sliceDepth * 2.5;
    } else {
      clipPlane.current.constant = 100;
    }

    if (controls) controls.target.set(0, 0, 0);
  });

  useEffect(() => {
    gl.localClippingEnabled = true;
  }, [gl]);

  // Reset camera on demand
  useEffect(() => {
    if (resetKey === 0) return;
    camera.position.set(0, 0.4, camTargetDist.current);
    camera.lookAt(0, 0, 0);
    if (controls) { controls.target.set(0, 0, 0); controls.update(); }
  }, [resetKey, camera, controls]);

  // Attach current/previous groups imperatively (avoids dev-tagger data-* props on <primitive>)
  useEffect(() => {
    if (!current) return;
    scene.add(current.group);
    return () => { scene.remove(current.group); };
  }, [current, scene]);
  useEffect(() => {
    if (!previous) return;
    scene.add(previous.group);
    return () => { scene.remove(previous.group); };
  }, [previous, scene]);

  return (
    <>
      {/* Studio lighting: key / fill / rim / kicker */}
      <ambientLight intensity={0.18} />
      <hemisphereLight args={[0xffe8f2, 0x0a0612, 0.28]} />
      {/* Key */}
      <directionalLight position={[5, 6, 6]} intensity={1.35} color={0xffe4ef} />
      {/* Fill */}
      <directionalLight position={[-6, 2, 4]} intensity={0.55} color={0x9ec8ff} />
      {/* Rim / back */}
      <directionalLight position={[0, -3, -7]} intensity={0.9} color={0xff5b9a} />
      {/* Kicker */}
      <pointLight position={[3, 4, -4]} intensity={0.6} color={0xff88bb} distance={20} decay={1.6} />
      <Environment preset="studio" background={false} environmentIntensity={0.4} />

      {/* Ground shadow anchor */}
      <ContactShadows
        position={[0, -2.4, 0]}
        opacity={0.45}
        scale={12}
        blur={2.6}
        far={4}
        color={0x000000}
      />

      {/* Labels */}
      {current && showLabels && current.labels.map((lb) => (
        <Html
          key={lb.key}
          position={lb.position}
          center
          distanceFactor={9}
          zIndexRange={[40, 0]}
          occlude
          style={{ pointerEvents: "auto" }}
        >
          <button
            onClick={(e) => {
              e.stopPropagation();
              onSelectLabel(selectedLabel === lb.key ? null : lb.key);
            }}
            className={`group flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium mono backdrop-blur-md transition
              ${
                selectedLabel === lb.key
                  ? "border-primary bg-primary text-primary-foreground shadow-[0_0_18px_rgb(255_100_170/0.55)]"
                  : "border-white/25 bg-black/60 text-white/95 hover:border-primary/70 hover:bg-black/75"
              }`}
          >
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary shadow-[0_0_6px_rgb(255_100_170/0.9)]" />
            {lb.text}
          </button>
        </Html>
      ))}

      {/* Slicing plane visualizer */}
      {slicePlane !== "off" && <SlicePlane plane={slicePlane} depth={sliceDepth} />}
    </>
  );
}

function SlicePlane({ plane, depth }: { plane: Plane; depth: number }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const n = new THREE.Vector3();
    if (plane === "sagittal") n.set(1, 0, 0);
    else if (plane === "coronal") n.set(0, 0, 1);
    else n.set(0, 1, 0);
    m.position.copy(n.clone().multiplyScalar(depth * 2.5));
    m.lookAt(m.position.clone().add(n));
  });
  return (
    <mesh ref={ref}>
      <planeGeometry args={[7, 7]} />
      <meshBasicMaterial color={0xff3d8a} transparent opacity={0.12} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
}

// Silence unused-import warnings for useMemo (kept for future use)
void useMemo;

export { STAGES };
export type { StageId };
