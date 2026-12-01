import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { RotateCcw, Focus, Layers, Box, LoaderCircle, Radio } from 'lucide-react';
import type { G1MachineMode, RobotModel, Pose } from '../core/contracts';
import { jointOriginForMachine } from '../core/live';
import { setSceneOrientation } from '../core/scene-pose';
import { jointLabel, groupOf, type Group } from '../core/pose';
interface Props {
  model: RobotModel;
  pose: Pose;
  selected: string;
  onSelect: (id: string) => void;
  virtual: boolean;
  group: Group;
  metric: 'position' | 'temperature';
  temperatures: Record<string, number>;
  compare?: Pose | null;
  bodyQuaternion?: [number, number, number, number];
  machineMode?: G1MachineMode;
  livePose?: boolean;
  awaitingPose?: boolean;
  sourceLabel?: string;
  active?: boolean;
}
export default function RobotScene(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const controller = useRef<{
    view: (side: string) => void;
    xray: () => void;
    focus: () => void;
  } | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [xray, setXray] = useState(false);
  const [retry, setRetry] = useState(0);
  const [paintedLive, setPaintedLive] = useState(false);
  const livePainted = useRef(false);
  useLayoutEffect(() => {
    if (!props.livePose || props.awaitingPose) {
      livePainted.current = false;
      setPaintedLive(false);
    }
  }, [props.livePose, props.awaitingPose]);
  useEffect(() => {
    const el = host.current!;
    let disposed = false;
    let animation = 0;
    let renderer: THREE.WebGLRenderer;
    const abort = new AbortController();
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setError('当前浏览器无法创建 WebGL 场景，请启用硬件加速后重试。');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute(
      'aria-label',
      'G1 三维模型，拖动旋转、滚轮缩放；也可通过关节列表选择',
    );
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog('#101824', 5, 13);
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 50);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.09;
    controls.minDistance = 1.15;
    controls.maxDistance = 5;
    controls.maxPolarAngle = Math.PI * 0.8;
    controls.enablePan = true;
    scene.add(new THREE.HemisphereLight('#c7e2ff', '#53505d', 2.4));
    const key = new THREE.DirectionalLight('#ffffff', 3.5);
    key.position.set(2, 4, 3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -2;
    key.shadow.camera.right = 2;
    key.shadow.camera.top = 3;
    key.shadow.camera.bottom = -2;
    key.shadow.normalBias = 0.02;
    scene.add(key);
    const rim = new THREE.DirectionalLight('#7bc5ff', 3);
    rim.position.set(-3, 2, -3);
    scene.add(rim);
    const fill = new THREE.DirectionalLight('#b7a2ff', 1);
    fill.position.set(2, 1, -3);
    scene.add(fill);
    const groundGeo = new THREE.PlaneGeometry(20, 20);
    const groundMat = new THREE.ShadowMaterial({ opacity: 0.3 });
    geometries.push(groundGeo);
    materials.push(groundMat);
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.position.y = -0.005;
    scene.add(ground);
    const grid = new THREE.GridHelper(8, 64, '#344756', '#22303e');
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.28;
    scene.add(grid);
    geometries.push(grid.geometry);
    materials.push(...(Array.isArray(grid.material) ? grid.material : [grid.material]));
    const ringGeo = new THREE.RingGeometry(0.48, 0.485, 96);
    const ringMat = new THREE.MeshBasicMaterial({
      color: '#77cde4',
      opacity: 0.25,
      transparent: true,
      side: THREE.DoubleSide,
    });
    geometries.push(ringGeo);
    materials.push(ringMat);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.002;
    scene.add(ring);
    const robot = new THREE.Group();
    robot.rotation.x = -Math.PI / 2;
    scene.add(robot);
    const model = props.model;
    const linkMap = new Map(model.links.map((l) => [l.name, new THREE.Group()]));
    const rotations = new Map<string, THREE.Group>();
    const jointWorld = new Map<string, THREE.Group>();
    const visualMeshes: THREE.Mesh[] = [];
    const linkJoint = new Map<string, string>();
    for (const joint of model.joints)
      if (joint.type === 'revolute') linkJoint.set(joint.child, joint.name);
    function nearestJoint(link: string): string | undefined {
      if (linkJoint.has(link)) return linkJoint.get(link);
      const parent = model.joints.find((j) => j.child === link);
      return parent ? nearestJoint(parent.parent) : undefined;
    }
    function origin(obj: THREE.Object3D, xyz: number[], rpy: number[]) {
      obj.position.set(...(xyz as [number, number, number]));
      obj.rotation.set(rpy[0], rpy[1], rpy[2], 'ZYX');
    }
    for (const joint of model.joints) {
      const frame = new THREE.Group();
      origin(frame, joint.xyz, joint.rpy);
      const turn = new THREE.Group();
      frame.add(turn);
      turn.add(linkMap.get(joint.child)!);
      linkMap.get(joint.parent)!.add(frame);
      rotations.set(joint.name, turn);
      jointWorld.set(joint.name, frame);
    }
    robot.add(linkMap.get(model.root)!);
    const markers = new Map<string, { button: HTMLButtonElement; object: THREE.Group }>();
    for (const j of model.joints.filter((j) => j.type === 'revolute')) {
      const b = document.createElement('button');
      b.className = 'joint-pin';
      b.setAttribute('aria-label', jointLabel(j.name));
      b.innerHTML = '<i></i><span></span>';
      b.addEventListener('click', () => latest.current.onSelect(j.name));
      labels.current!.appendChild(b);
      markers.set(j.name, { button: b, object: jointWorld.get(j.name)! });
    }
    const loader = new STLLoader();
    let loaded = 0;
    const entries = model.links.flatMap((l) => l.visuals.map((v) => ({ link: l.name, visual: v })));
    let next = 0;
    async function worker() {
      while (next < entries.length && !disposed) {
        const { link, visual } = entries[next++];
        const response = await fetch('/model-assets/' + visual.mesh + '?v=' + model.assetHash, {
          signal: abort.signal,
        });
        if (!response.ok) throw Error('无法读取官方网格：' + visual.mesh);
        const buffer = await response.arrayBuffer();
        if (disposed) return;
        const geo = loader.parse(buffer);
        geo.computeVertexNormals();
        geometries.push(geo);
        const light = visual.color[0] > 0.45;
        const mat = new THREE.MeshStandardMaterial({
          color: light ? '#c7ced6' : '#303a45',
          metalness: light ? 0.4 : 0.5,
          roughness: light ? 0.38 : 0.5,
        });
        materials.push(mat);
        const mesh = new THREE.Mesh(geo, mat);
        origin(mesh, visual.xyz, visual.rpy);
        mesh.scale.set(...visual.scale);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.joint = nearestJoint(link);
        mesh.userData.original = mat.color.clone();
        linkMap.get(link)!.add(mesh);
        visualMeshes.push(mesh);
        setProgress(Math.round((++loaded / entries.length) * 100));
      }
    }
    let ghost: THREE.Group | null = null;
    let ghostRotations = new Map<string, THREE.Group>();
    Promise.all(Array.from({ length: 4 }, worker))
      .then(() => {
        if (disposed) return;
        robot.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(robot);
        robot.position.y = -box.min.y + 0.018;
        for (const [id, turn] of rotations) turn.userData.jointId = id;
        ghost = robot.clone(true);
        ghost.traverse((obj) => {
          if (obj.userData.jointId) ghostRotations.set(obj.userData.jointId, obj as THREE.Group);
          if (obj instanceof THREE.Mesh) {
            const m = new THREE.MeshBasicMaterial({
              color: '#a5d6f0',
              wireframe: true,
              transparent: true,
              opacity: 0.13,
              depthWrite: false,
            });
            materials.push(m);
            obj.material = m;
            obj.castShadow = false;
          }
        });
        ghost.visible = false;
        scene.add(ghost);
      })
      .catch((e) => {
        if (!disposed && e.name !== 'AbortError') setError(e.message);
      });
    let wantXray = false;
    const defaultTarget = new THREE.Vector3(0, 0.7, 0);
    let cameraGoal: THREE.Vector3 | null = null;
    let targetGoal: THREE.Vector3 | null = null;
    camera.position.set(2.4, 1.25, 2.3);
    controls.target.copy(defaultTarget);
    controls.update();
    controller.current = {
      view(side) {
        targetGoal = defaultTarget.clone();
        cameraGoal =
          side === 'front'
            ? new THREE.Vector3(3.25, 1.0, 0)
            : side === 'side'
              ? new THREE.Vector3(0, 1, 3.25)
              : side === 'back'
                ? new THREE.Vector3(-3.25, 1, 0)
                : new THREE.Vector3(2.4, 1.25, 2.3);
      },
      xray() {
        wantXray = !wantXray;
        setXray(wantXray);
      },
      focus() {
        const target = jointWorld
          .get(latest.current.selected)
          ?.getWorldPosition(new THREE.Vector3());
        if (target) {
          targetGoal = target;
          cameraGoal = target
            .clone()
            .add(camera.position.clone().sub(controls.target).normalize().multiplyScalar(1.6));
        }
      },
    };
    let stageWidth = 0,
      stageHeight = 0;
    const resize = new ResizeObserver(() => {
      const { width, height } = el.getBoundingClientRect();
      stageWidth = width;
      stageHeight = height;
      if (width && height) {
        renderer.setSize(width, height);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      }
    });
    resize.observe(el);
    const pointer = new THREE.Vector2();
    const ray = new THREE.Raycaster();
    let down = [0, 0];
    const onDown = (e: PointerEvent) => {
      down = [e.clientX, e.clientY];
      cameraGoal = null;
      targetGoal = null;
    };
    const onUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        (-(e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      ray.setFromCamera(pointer, camera);
      const hit = ray.intersectObjects(visualMeshes)[0];
      if (hit?.object.userData.joint) latest.current.onSelect(hit.object.userData.joint);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const point = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const targetRotation = new THREE.Quaternion();
    const bodyRotation = new THREE.Quaternion();
    let previousMode: G1MachineMode | undefined;
    let last = 0;
    let shadowReady = false;
    const render = (now: number) => {
      if (disposed) return;
      animation = requestAnimationFrame(render);
      if (
        document.hidden ||
        latest.current.active === false ||
        loaded < entries.length ||
        !stageWidth ||
        !stageHeight ||
        now - last < 16
      )
        return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const p = latest.current;
      controls.enableDamping = !reduced.matches;
      let poseMoving = false;
      const mode = p.livePose ? p.machineMode : undefined;
      if (mode !== previousMode) {
        for (const j of model.joints)
          jointWorld.get(j.name)!.position.set(...jointOriginForMachine(j, mode));
        previousMode = mode;
        poseMoving = true;
      }
      const blend = reduced.matches || p.livePose ? 1 : 1 - Math.exp(-18 * dt);
      setSceneOrientation(bodyRotation, p.bodyQuaternion);
      if (
        p.livePose
          ? !robot.quaternion.equals(bodyRotation)
          : robot.quaternion.angleTo(bodyRotation) > 0.00001
      ) {
        poseMoving = true;
        robot.quaternion.slerp(bodyRotation, blend);
      }
      for (const j of model.joints) {
        const turn = rotations.get(j.name)!;
        targetRotation.setFromAxisAngle(axis.set(...j.axis).normalize(), p.pose[j.name] || 0);
        if (
          p.livePose
            ? !turn.quaternion.equals(targetRotation)
            : turn.quaternion.angleTo(targetRotation) > 0.00001
        ) {
          poseMoving = true;
          turn.quaternion.slerp(targetRotation, blend);
        }
        if (ghost && p.compare)
          ghostRotations.get(j.name)?.quaternion.setFromAxisAngle(axis, p.compare[j.name] || 0);
      }
      if (ghost) ghost.visible = !!p.compare;
      renderer.shadowMap.needsUpdate = poseMoving || !shadowReady;
      shadowReady = loaded === entries.length;
      if (cameraGoal) {
        camera.position.lerp(cameraGoal, reduced.matches ? 1 : 0.12);
        if (camera.position.distanceTo(cameraGoal) < 0.001) cameraGoal = null;
      }
      if (targetGoal) {
        controls.target.lerp(targetGoal, reduced.matches ? 1 : 0.12);
        if (controls.target.distanceTo(targetGoal) < 0.001) targetGoal = null;
      }
      controls.update();
      robot.updateMatrixWorld(true);
      for (const mesh of visualMeshes) {
        const m = mesh.material as THREE.MeshStandardMaterial;
        const id = mesh.userData.joint;
        const selected = id === p.selected;
        const filtered = p.group !== '全身' && id && groupOf(id) !== p.group;
        m.opacity = filtered ? 0.18 : wantXray ? 0.42 : 1;
        m.transparent = m.opacity < 1;
        m.depthWrite = !filtered;
        m.emissive.set(selected ? (p.virtual ? '#584526' : '#164c60') : '#000000');
        m.emissiveIntensity = selected ? 0.65 : 0;
        if (!p.virtual && p.metric === 'temperature' && id && Number.isFinite(p.temperatures[id])) {
          const t = p.temperatures[id];
          m.color.setHSL(0.58 - Math.max(0, Math.min(1, (t - 30) / 20)) * 0.45, 0.4, 0.53);
        } else m.color.copy(mesh.userData.original);
      }
      for (const [id, { button, object }] of markers) {
        const selected = id === p.selected;
        const visible = selected || (p.group !== '全身' && groupOf(id) === p.group);
        if (!visible) {
          button.style.display = 'none';
          continue;
        }
        object.getWorldPosition(point);
        point.project(camera);
        if (point.z > 1 || point.z < -1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1) {
          button.style.display = 'none';
          continue;
        }
        button.style.display = '';
        button.style.transform = `translate(${(point.x * 0.5 + 0.5) * stageWidth}px,${(-point.y * 0.5 + 0.5) * stageHeight}px)`;
        button.classList.toggle('selected', selected);
        button.querySelector('span')!.textContent = selected
          ? jointLabel(id) +
            (p.metric === 'temperature' && !p.virtual
              ? ` · ${p.temperatures[id]?.toFixed(1) ?? '—'}°`
              : '')
          : '';
      }
      renderer.render(scene, camera);
      if (p.livePose && !p.awaitingPose && !livePainted.current) {
        livePainted.current = true;
        setPaintedLive(true);
      }
    };
    animation = requestAnimationFrame(render);
    const lost = (event: Event) => {
      event.preventDefault();
      setError('三维渲染已暂停，请点击重新加载恢复。');
    };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    return () => {
      disposed = true;
      abort.abort();
      cancelAnimationFrame(animation);
      resize.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('webglcontextlost', lost);
      for (const m of markers.values()) m.button.remove();
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      key.shadow.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      controller.current = null;
    };
  }, [props.model, retry]);
  const waiting = props.livePose && (props.awaitingPose || !paintedLive);
  return (
    <div className={'robot-stage ' + (props.virtual ? 'is-virtual' : '')} data-awaiting-pose={waiting || undefined}>
      <div className="stage-watermark">
        G1<span>EDU / U2</span>
      </div>
      <div className="scene" ref={host} />
      <div className="joint-labels" ref={labels} />
      <div className="stage-meta">
        <span className={'badge ' + (props.virtual ? 'amber' : 'cyan')}>
          {props.virtual ? '虚拟姿态 · 仅本地' : props.sourceLabel || '未连接'}
        </span>
        <span className="mono">
          29 DOF ·{' '}
          {props.livePose && props.machineMode ? `DDS 机型 ${props.machineMode} / PR` : '模型 15'}
        </span>
      </div>
      <div className="camera-views" aria-label="相机视角">
        {[
          ['front', '正面'],
          ['side', '侧面'],
          ['back', '背面'],
        ].map(([id, label]) => (
          <button key={id} onClick={() => controller.current?.view(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="stage-tools">
        <button
          title="聚焦所选关节"
          aria-label="聚焦所选关节"
          onClick={() => controller.current?.focus()}
        >
          <Focus size={17} />
        </button>
        <button
          title="透视外壳"
          aria-label="透视外壳"
          aria-pressed={xray}
          className={xray ? 'active' : ''}
          onClick={() => controller.current?.xray()}
        >
          <Layers size={17} />
        </button>
        <button
          title="重置视角"
          aria-label="重置视角"
          onClick={() => controller.current?.view('home')}
        >
          <RotateCcw size={17} />
        </button>
      </div>
      <div className="stage-footer">
        <span>
          <Box size={13} /> {props.livePose ? '官方参考外形 · 基座位置固定' : '官方原机模型'}
        </span>
        <span>拖动旋转 · 滚轮缩放 · 点击选择</span>
      </div>
      {props.metric === 'temperature' && !props.virtual && (
        <div className="heat-legend">
          <span>温度着色 · 非报警阈值</span>
          <div />
          <span>
            30°C <b>50°C</b>
          </span>
          <small>仅可视范围，非报警阈值</small>
        </div>
      )}
      {waiting && !error && (
        <div className="pose-wait-screen" role="status">
          <Radio size={29} strokeWidth={1.5} />
          <b>等待真机姿态</b>
          <span>{props.awaitingPose ? '收到首个有效遥测帧后显示机器人。' : '正在绘制已收到的姿态。'}</span>
        </div>
      )}
      {progress < 100 && !error && !waiting && (
        <div className="scene-loading">
          <LoaderCircle className="spin" />
          <b>正在装配官方模型</b>
          <span>{progress}% · 本地网格资源</span>
        </div>
      )}
      {error && (
        <div className="scene-loading error">
          <b>模型暂不可用</b>
          <p>{error}</p>
          <button
            className="primary"
            onClick={() => {
              setError('');
              setProgress(0);
              setRetry((x) => x + 1);
            }}
          >
            重新加载
          </button>
        </div>
      )}
    </div>
  );
}
