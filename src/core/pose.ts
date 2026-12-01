import type { Joint, Pose, RobotModel } from './contracts';
export const movable = (model: RobotModel) => model.joints.filter((j) => j.type === 'revolute');
export const degrees = (r: number) => (r * 180) / Math.PI;
export const radians = (d: number) => (d * Math.PI) / 180;
export const clampJoint = (joint: Joint, value: number) =>
  Math.min(joint.upper, Math.max(joint.lower, value));
export const zeroPose = (model: RobotModel): Pose =>
  Object.fromEntries(movable(model).map((j) => [j.name, clampJoint(j, 0)]));
export interface PoseFile {
  schemaVersion: 1;
  kind: 'virtual-pose';
  modelId: string;
  modelHash: string;
  units: 'rad';
  name: string;
  savedAt: string;
  positions: Pose;
}
export function serializePose(model: RobotModel, pose: Pose, name: string): PoseFile {
  return {
    schemaVersion: 1,
    kind: 'virtual-pose',
    modelId: model.id,
    modelHash: model.hash,
    units: 'rad',
    name: name.trim().slice(0, 48) || '未命名姿态',
    savedAt: new Date().toISOString(),
    positions: { ...pose },
  };
}
export function parsePose(input: unknown, model: RobotModel): PoseFile {
  if (!input || typeof input !== 'object') throw Error('不是有效的姿态文件');
  const p = input as PoseFile;
  if (p.schemaVersion !== 1 || p.kind !== 'virtual-pose' || p.units !== 'rad')
    throw Error('需要 V1 虚拟姿态格式，单位必须为 rad');
  if (p.modelId !== model.id || p.modelHash !== model.hash) throw Error('姿态与当前模型版本不一致');
  if (!p.positions || typeof p.positions !== 'object' || Array.isArray(p.positions))
    throw Error('缺少关节位置');
  const joints = movable(model);
  if (Object.keys(p.positions).length !== joints.length) throw Error('关节数量不匹配');
  const positions: Pose = {};
  for (const j of joints) {
    const v = p.positions[j.name];
    if (
      !Object.hasOwn(p.positions, j.name) ||
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < j.lower ||
      v > j.upper
    )
      throw Error(`关节 ${j.name} 的数值不合法或超出模型限位`);
    positions[j.name] = v;
  }
  if (
    typeof p.name !== 'string' ||
    p.name.length > 48 ||
    typeof p.savedAt !== 'string' ||
    !Number.isFinite(Date.parse(p.savedAt))
  )
    throw Error('姿态名称或日期不合法');
  return { ...p, positions };
}
export type Group = '全身' | '左臂' | '右臂' | '躯干' | '左腿' | '右腿';
export const groups: Group[] = ['全身', '躯干', '左臂', '右臂', '左腿', '右腿'];
export function groupOf(name: string): Group {
  if (name.startsWith('waist')) return '躯干';
  const side = name.startsWith('left') ? '左' : '右';
  return /shoulder|elbow|wrist/.test(name) ? `${side}臂` : `${side}腿`;
}
const words: Record<string, string> = {
  hip: '髋',
  knee: '膝',
  ankle: '踝',
  shoulder: '肩',
  elbow: '肘',
  wrist: '腕',
  waist: '腰',
  pitch: '俯仰',
  roll: '侧摆',
  yaw: '旋转',
};
export function jointLabel(name: string) {
  return name
    .replace(/_joint$/, '')
    .split('_')
    .map((x) => (x === 'left' ? '左' : x === 'right' ? '右' : words[x] || x))
    .join('');
}
export function preset(model: RobotModel, kind: 'neutral' | 'open' | 'bend'): Pose {
  const p = zeroPose(model);
  if (kind === 'neutral') return p;
  for (const j of movable(model)) {
    let v = 0;
    if (kind === 'open') {
      if (j.name.includes('shoulder_roll')) v = j.name.startsWith('left') ? 0.5 : -0.5;
      if (j.name.includes('elbow')) v = 0.6;
    } else {
      if (j.name.includes('hip_pitch')) v = -0.25;
      if (j.name.includes('knee')) v = 0.5;
      if (j.name.includes('ankle_pitch')) v = -0.25;
    }
    p[j.name] = clampJoint(j, v);
  }
  return p;
}
