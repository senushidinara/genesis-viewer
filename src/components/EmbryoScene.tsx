import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Environment, Html, OrbitControls } from "@react-three/drei";
import { Bloom, EffectComposer, SMAA } from "@react-three/postprocessing";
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
    <div className="absolute inset-0 touch-none">
      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance", localClippingEnabled: true }}
        camera={{ position: [0, 0, 8], fov: 42, near: 0.1, far: 100 }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.05;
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
          minDistance={2.5}
          maxDistance={18}
          rotateSpeed={0.85}
          zoomSpeed={0.9}
          makeDefault
        />
        <EffectComposer multisampling={0} enableNormalPass={false}>
          <Bloom intensity={0.55} luminanceThreshold={0.55} luminanceSmoothing={0.35} mipmapBlur />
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
  // Use useFrame's built-in clock (state.clock) via getElapsedTime on r3f — kept as a ref of last t
  const nowT = useRef(0);


  // Clipping plane (shared) — kept in a stable ref
  const clipPlane = useRef(new THREE.Plane(new THREE.Vector3(1, 0, 0), 100));

  // Compute a target camera distance for each day so scenes never feel identical
  const targetDist = useMemo(() => {
    if (!current) return 8;
    const box = new THREE.Box3().setFromObject(current.group);
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      const fov = (camera.fov * Math.PI) / 180;
      return Math.max(4.5, Math.min(15, (maxDim / (2 * Math.tan(fov / 2))) * 1.5));
    }
    return 8;
  }, [current, camera.fov]);

  // Rebuild on day change
  useEffect(() => {
    const b = buildDayScene(day);
    // Tune meshes: cast/receive shadows, mark transparent, prime baseOp
    b.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
      const mats = (m.material as THREE.Material | THREE.Material[] | undefined);
      if (!mats) return;
      const arr = Array.isArray(mats) ? mats : [mats];
      for (const mm of arr) {
        const anyM = mm as THREE.Material & { opacity?: number; userData: { baseOp?: number } };
        if (anyM.userData.baseOp == null) anyM.userData.baseOp = anyM.opacity ?? 1;
      }
    });

    setBuilds((s) => ({ current: b, previous: s.current }));
    opacity.current.curr = 0;
    opacity.current.prev = 1;
    prevStartT.current = dayStartT.current;
    dayStartT.current = nowT.current;

    // Emit label metadata (positions handled by drei Html)
    onLabels(b.labels.map((l) => ({ key: l.key, text: l.text, description: l.description })));

    return () => {
      // Dispose the previous when it rolls off
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  // Camera framing lerp target
  const camTargetDist = useRef(8);
  useEffect(() => {
    camTargetDist.current = targetDist;
  }, [targetDist]);

  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    nowT.current = t;

    // Camera distance lerp — keep user's orbit direction, adjust radius
    const dir = camera.position.clone().normalize();
    const currentR = camera.position.length();
    const nextR = currentR + (camTargetDist.current - currentR) * 0.04;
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
        const outerMult = xray && isOuter ? 0.15 : 1;
        for (const mm of arr) {
          const anyM = mm as THREE.Material & {
            opacity: number;
            transparent: boolean;
            userData: { baseOp?: number };
            clippingPlanes?: THREE.Plane[] | null;
            clipShadows?: boolean;
          };
          const base = anyM.userData.baseOp ?? 1;
          anyM.transparent = true;
          const target = base * mult * outerMult;
          anyM.opacity += (target - anyM.opacity) * 0.25;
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

    // Keep OrbitControls target at origin
    if (controls) controls.target.set(0, 0, 0);
  });

  useEffect(() => {
    gl.localClippingEnabled = true;
  }, [gl]);

  // Reset camera on demand
  useEffect(() => {
    if (resetKey === 0) return;
    camera.position.set(0, 0, camTargetDist.current);
    camera.lookAt(0, 0, 0);
    if (controls) { controls.target.set(0, 0, 0); controls.update(); }
  }, [resetKey, camera, controls]);

  // Attach current/previous groups imperatively to avoid dev-tagger data-* props
  // being applied to <primitive> (which R3F interprets as nested property paths).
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
      {/* Lighting */}
      <ambientLight intensity={0.25} />
      <hemisphereLight args={[0xfff3fb, 0x24111b, 0.35]} />
      <directionalLight
        position={[4, 5, 6]}
        intensity={1.2}
        color={0xffe4f0}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
      />
      <directionalLight position={[-5, -3, -4]} intensity={0.55} color={0x88ccff} />
      <pointLight position={[-3, 2, 3]} intensity={0.5} color={0xff88bb} />
      <Environment preset="city" background={false} environmentIntensity={0.35} />

      {/* Scene groups */}
      {previous && <primitive object={previous.group} />}
      {current && (
        <>
          <primitive object={current.group} />
          {showLabels && current.labels.map((lb) => (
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
                className={`whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium mono transition backdrop-blur-md
                  ${
                    selectedLabel === lb.key
                      ? "border-primary bg-primary text-primary-foreground shadow-[0_0_18px_rgb(255_100_170/0.55)]"
                      : "border-white/30 bg-black/55 text-white/90 hover:border-primary/70"
                  }`}
              >
                <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-primary align-middle" />
                {lb.text}
              </button>
            </Html>
          ))}
        </>
      )}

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
      <meshBasicMaterial color={0xff3d8a} transparent opacity={0.15} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
}

export { STAGES };
export type { StageId };
