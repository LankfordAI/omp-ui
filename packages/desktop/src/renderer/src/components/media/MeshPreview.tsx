// Lazy-loaded orbitable 3D mesh preview for eval-emitted GLB v2, OBJ, and STL
// outputs (omp 19.9.0, issue #1991). Uses only local neutral materials; omits
// textures, images, animations, and external resource references.

import { useEffect, useRef, useState } from "react";
import type { BufferGeometry, Mesh } from "three";

const MAX_VERTICES = 1_000_000;
const MAX_TRIANGLES = 1_000_000;

export function MeshPreview({
  bytes,
  mime,
  name,
}: {
  bytes: Uint8Array;
  mime: string;
  name: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const rotateRef = useRef<((dx: number, dy: number) => void) | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;

    let cancelled = false;
    let disposeAll: (() => void) | null = null;

    const init = async () => {
      try {
        // Lazy-loaded on demand only when a mesh preview is opened (#1991).
        const THREE = await import("three");
        if (cancelled) return;

        let geometry: BufferGeometry | null = null;
        if (mime === "model/stl") {
          // Preflight triangle count before STLLoader allocates geometry.
          if (bytes.byteLength >= 84) {
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const binTris = view.getUint32(80, true);
            if (84 + binTris * 50 === bytes.byteLength) {
              if (binTris > MAX_TRIANGLES || binTris * 3 > MAX_VERTICES) {
                throw new Error(`Mesh exceeds ${MAX_TRIANGLES.toLocaleString()} triangle limit`);
              }
            } else {
              const text = new TextDecoder().decode(bytes);
              if (!/^\s*solid\b/.test(text) || !/\bfacet\s+normal\b/.test(text) || !/\bendsolid\b/.test(text)) {
                throw new Error("Invalid STL length");
              }
              let facets = 0;
              for (let idx = text.indexOf("facet"); idx !== -1; idx = text.indexOf("facet", idx + 5)) {
                if (++facets > MAX_TRIANGLES || facets * 3 > MAX_VERTICES) {
                  throw new Error(`Mesh exceeds ${MAX_TRIANGLES.toLocaleString()} triangle limit`);
                }
              }
            }
          }
          const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
          if (cancelled) return;
          const copy = bytes.slice().buffer;
          geometry = new STLLoader().parse(copy);
        } else if (mime === "model/obj") {
          const text = new TextDecoder().decode(bytes);
          // Preflight vertex/face counts and strip external material directives before parsing.
          const lines = text.split(/\r?\n/);
          let verts = 0;
          let faces = 0;
          let faceVerts = 0;
          const kept: string[] = [];
          for (const line of lines) {
            if (/^\s*(?:mtllib|usemtl)\b/i.test(line)) continue;
            if (/^\s*v\s+/.test(line) && ++verts > MAX_VERTICES) {
              throw new Error(`Mesh exceeds ${MAX_VERTICES.toLocaleString()} vertex limit`);
            }
            if (/^\s*f\s+/.test(line)) {
              const parts = line.trim().split(/\s+/).length - 1;
              const tris = parts >= 3 ? parts - 2 : 1;
              faces += tris;
              faceVerts += tris * 3;
              if (faces > MAX_TRIANGLES || faceVerts > MAX_VERTICES) {
                throw new Error(`Mesh exceeds ${MAX_TRIANGLES.toLocaleString()} triangle limit`);
              }
            }
            kept.push(line);
          }
          const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
          if (cancelled) return;
          const group = new OBJLoader().parse(kept.join("\n"));
          const firstMesh = group.children.find((c): c is Mesh => (c as Mesh).isMesh === true);
          geometry = firstMesh?.geometry ?? null;
        } else if (mime === "model/gltf-binary") {
          const copy = bytes.slice().buffer;
          // Reject GLB files declaring external buffer URIs, preflight accessor counts,
          // and strip textures/images/animations/materials before parsing.
          if (copy.byteLength < 20) throw new Error("Invalid GLB header");
          const view = new DataView(copy);
          if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
            throw new Error("Unsupported GLB version");
          }
          const jsonLen = view.getUint32(12, true);
          if (20 + jsonLen > copy.byteLength) throw new Error("Truncated GLB JSON chunk");
          const jsonStr = new TextDecoder().decode(new Uint8Array(copy, 20, jsonLen));
          const gltfJson = JSON.parse(jsonStr) as {
            buffers?: Array<{ uri?: string }>;
            accessors?: Array<{ count?: number }>;
            images?: unknown[];
            textures?: unknown[];
            animations?: unknown[];
            materials?: unknown[];
            meshes?: Array<{
              primitives?: Array<{
                material?: unknown;
                indices?: number;
                attributes?: { POSITION?: number };
              }>;
            }>;
          };
          if (
            Array.isArray(gltfJson.buffers) &&
            gltfJson.buffers.some((b) => typeof b?.uri === "string" && b.uri.length > 0)
          ) {
            throw new Error("GLB references external buffers");
          }
          const accessors = Array.isArray(gltfJson.accessors) ? gltfJson.accessors : [];
          let preVerts = 0;
          let preTris = 0;
          if (Array.isArray(gltfJson.meshes)) {
            for (const m of gltfJson.meshes) {
              if (!Array.isArray(m.primitives)) continue;
              for (const p of m.primitives) {
                delete p.material;
                const posIdx = p.attributes?.POSITION;
                const posCount = typeof posIdx === "number" ? accessors[posIdx]?.count : 0;
                if (typeof posCount !== "number" || !Number.isInteger(posCount) || posCount < 0) {
                  throw new Error("Invalid GLB vertex count");
                }
                preVerts += posCount;
                if (preVerts > MAX_VERTICES) {
                  throw new Error(`Mesh exceeds ${MAX_VERTICES.toLocaleString()} vertex limit`);
                }
                const rawIdxCount = typeof p.indices === "number" ? accessors[p.indices]?.count : undefined;
                if (
                  typeof p.indices === "number" &&
                  (typeof rawIdxCount !== "number" || !Number.isInteger(rawIdxCount) || rawIdxCount < 0)
                ) {
                  throw new Error("Invalid GLB index count");
                }
                const triCount =
                  typeof rawIdxCount === "number"
                    ? Math.floor(rawIdxCount / 3)
                    : Math.floor(posCount / 3);
                preTris += triCount;
                if (preTris > MAX_TRIANGLES) {
                  throw new Error(`Mesh exceeds ${MAX_TRIANGLES.toLocaleString()} triangle limit`);
                }
              }
            }
          }
          delete gltfJson.images;
          delete gltfJson.textures;
          delete gltfJson.animations;
          delete gltfJson.materials;
          const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
          if (cancelled) return;
          const encoded = new TextEncoder().encode(JSON.stringify(gltfJson));
          const paddedLen = Math.ceil(encoded.byteLength / 4) * 4;
          const tail = new Uint8Array(copy, 20 + jsonLen);
          const stripped = new ArrayBuffer(20 + paddedLen + tail.byteLength);
          const sv = new DataView(stripped);
          sv.setUint32(0, 0x46546c67, true);
          sv.setUint32(4, 2, true);
          sv.setUint32(8, stripped.byteLength, true);
          sv.setUint32(12, paddedLen, true);
          sv.setUint32(16, 0x4e4f534a, true);
          const sb = new Uint8Array(stripped);
          sb.set(encoded, 20);
          sb.fill(0x20, 20 + encoded.byteLength, 20 + paddedLen);
          sb.set(tail, 20 + paddedLen);

          const gltf = await new GLTFLoader().parseAsync(stripped, "");
          if (cancelled) return;
          gltf.scene.traverse((obj) => {
            if (geometry === null && (obj as Mesh).isMesh === true) {
              geometry = (obj as Mesh).geometry;
            }
          });
        } else {
          throw new Error(`Unsupported mesh format: ${mime}`);
        }

        if (geometry === null) {
          throw new Error("Mesh contains no geometry");
        }
        const pos = geometry.getAttribute("position");
        if (!pos || pos.count === 0) {
          geometry.dispose();
          throw new Error("Mesh has no vertex positions");
        }
        if (pos.count > MAX_VERTICES) {
          geometry.dispose();
          throw new Error(`Mesh exceeds ${MAX_VERTICES.toLocaleString()} vertex limit`);
        }
        const index = geometry.getIndex();
        const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
        if (triCount > MAX_TRIANGLES) {
          geometry.dispose();
          throw new Error(`Mesh exceeds ${MAX_TRIANGLES.toLocaleString()} triangle limit`);
        }
        for (let i = 0; i < pos.count; i++) {
          if (
            !Number.isFinite(pos.getX(i)) ||
            !Number.isFinite(pos.getY(i)) ||
            !Number.isFinite(pos.getZ(i))
          ) {
            geometry.dispose();
            throw new Error("Mesh contains non-finite coordinates");
          }
        }

        if (!geometry.getAttribute("normal")) {
          geometry.computeVertexNormals();
        }
        geometry.computeBoundingSphere();
        const sphere = geometry.boundingSphere;
        const radius = sphere && Number.isFinite(sphere.radius) && sphere.radius > 0 ? sphere.radius : 1;
        const center = sphere ? sphere.center.clone() : new THREE.Vector3();

        const width = Math.max(container.clientWidth || 320, 240);
        const height = 220;

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(width, height);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        container.innerHTML = "";
        container.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, width / height, radius * 0.01, radius * 100);
        const defaultDist = radius * 2.8;
        let yaw = 0.6;
        let pitch = 0.35;

        const lightA = new THREE.DirectionalLight(0xffffff, 1.1);
        lightA.position.set(1, 2, 1.5);
        scene.add(lightA);
        scene.add(new THREE.AmbientLight(0xffffff, 0.55));

        const material = new THREE.MeshStandardMaterial({
          color: 0x9aa4b2,
          roughness: 0.65,
          metalness: 0.1,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.sub(center);
        scene.add(mesh);

        const render = () => {
          const clampedPitch = Math.max(-1.4, Math.min(1.4, pitch));
          camera.position.set(
            Math.cos(clampedPitch) * Math.sin(yaw) * defaultDist,
            Math.sin(clampedPitch) * defaultDist,
            Math.cos(clampedPitch) * Math.cos(yaw) * defaultDist,
          );
          camera.lookAt(0, 0, 0);
          renderer.render(scene, camera);
        };
        render();

        let dragging = false;
        let lastX = 0;
        let lastY = 0;
        const onPointerDown = (e: PointerEvent) => {
          dragging = true;
          lastX = e.clientX;
          lastY = e.clientY;
        };
        const onPointerMove = (e: PointerEvent) => {
          if (!dragging) return;
          yaw -= (e.clientX - lastX) * 0.01;
          pitch += (e.clientY - lastY) * 0.01;
          lastX = e.clientX;
          lastY = e.clientY;
          render();
        };
        const onPointerUp = () => {
          dragging = false;
        };
        renderer.domElement.addEventListener("pointerdown", onPointerDown);
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);

        resetRef.current = () => {
          yaw = 0.6;
          pitch = 0.35;
          render();
        };
        rotateRef.current = (dx: number, dy: number) => {
          yaw += dx;
          pitch += dy;
          render();
        };

        disposeAll = () => {
          renderer.domElement.removeEventListener("pointerdown", onPointerDown);
          window.removeEventListener("pointermove", onPointerMove);
          window.removeEventListener("pointerup", onPointerUp);
          geometry?.dispose();
          material.dispose();
          renderer.dispose();
          resetRef.current = null;
          rotateRef.current = null;
          if (renderer.domElement.parentNode === container) {
            container.removeChild(renderer.domElement);
          }
        };
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not render 3D mesh preview");
        }
      }
    };

    void init();
    return () => {
      cancelled = true;
      disposeAll?.();
    };
  }, [bytes, mime]);

  if (error !== null) {
    return (
      <p className="text-[11px] text-ink-faint">
        {name}: {error}
      </p>
    );
  }

  return (
    <div className="space-y-1">
      <div
        ref={containerRef}
        tabIndex={0}
        role="img"
        aria-label={`3D mesh preview for ${name}`}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") rotateRef.current?.(-0.15, 0);
          else if (e.key === "ArrowRight") rotateRef.current?.(0.15, 0);
          else if (e.key === "ArrowUp") rotateRef.current?.(0, 0.15);
          else if (e.key === "ArrowDown") rotateRef.current?.(0, -0.15);
          else if (e.key === "r" || e.key === "R") resetRef.current?.();
        }}
        className="h-[220px] w-full overflow-hidden rounded border border-line-soft bg-surface-inset focus:outline-none focus:ring-1 focus:ring-accent"
      />
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={() => resetRef.current?.()}
          className="rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-mid hover:bg-surface-hover"
        >
          Reset view
        </button>
      </div>
    </div>
  );
}
