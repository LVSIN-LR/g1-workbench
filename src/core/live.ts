import type { Reading, RobotModel, TelemetryFrame } from './contracts';

// Unitree SDK2 Python G1JointIndex, PR mode only. See docs/PC2接入说明.md.
export const motorJoints = [
  'left_hip_pitch',
  'left_hip_roll',
  'left_hip_yaw',
  'left_knee',
  'left_ankle_pitch',
  'left_ankle_roll',
  'right_hip_pitch',
  'right_hip_roll',
  'right_hip_yaw',
  'right_knee',
  'right_ankle_pitch',
  'right_ankle_roll',
  'waist_yaw',
  'waist_roll',
  'waist_pitch',
  'left_shoulder_pitch',
  'left_shoulder_roll',
  'left_shoulder_yaw',
  'left_elbow',
  'left_wrist_roll',
  'left_wrist_pitch',
  'left_wrist_yaw',
  'right_shoulder_pitch',
  'right_shoulder_roll',
  'right_shoulder_yaw',
  'right_elbow',
  'right_wrist_roll',
  'right_wrist_pitch',
  'right_wrist_yaw',
].map((x) => x + '_joint');
export type LiveChannel = 'telemetry' | 'rgb' | 'depth' | 'lidar' | 'desktop';
export interface LivePacket {
  type: 'frame' | 'hello' | 'status' | 'error';
  channel: LiveChannel;
  receivedAt: number;
  sequence: number;
  message?: string;
  image?: string;
  points?: number[];
  frameId?: string;
  stamp?: { sec: number; nanosec: number } | null;
  sourceReceivedAt?: number;
  pointCount?: number;
  validFraction?: number;
  displayRangeMeters?: number[];
  modeMachine?: number;
  modePr?: number;
  tick?: number;
  imuFrameVerified?: boolean;
  imuQuaternion?: (number | null)[];
  motors?: {
    q: number | null;
    dq: number | null;
    tau: number | null;
    temperature: number[];
    motorstate: number;
  }[];
}
export function telemetryFromPacket(p: LivePacket, model: RobotModel): TelemetryFrame {
  if (p.type !== 'frame' || p.channel !== 'telemetry' || p.modeMachine !== 15 || p.modePr !== 0)
    throw Error('遥测型号或关节模式不匹配；需要 mode_machine=15、PR=0');
  if (
    model.id !== 'g1_29dof_mode_15' ||
    !p.motors ||
    p.motors.length !== 29 ||
    motorJoints.some((id) => !model.joints.some((j) => j.name === id))
  )
    throw Error('29 关节映射与当前模型不匹配');
  const read = (v: number | null | undefined, unit: string): Reading => ({
    value: typeof v === 'number' && Number.isFinite(v) ? v : null,
    unit,
    quality: typeof v === 'number' && Number.isFinite(v) ? 'valid' : 'unavailable',
    source: 'live',
    sampledAt: p.sourceReceivedAt ?? p.receivedAt,
    receivedAt: p.receivedAt,
  });
  const joints: TelemetryFrame['joints'] = {};
  motorJoints.forEach((id, i) => {
    const m = p.motors![i];
    if (m.q === null || !Number.isFinite(m.q) || Math.abs(m.q) > Math.PI * 4)
      throw Error('遥测关节角度无效，未更新模型');
    joints[id] = {
      id,
      position: read(m.q, 'rad'),
      velocity: read(m.dq, 'rad/s'),
      torque: read(m.tau, 'N·m'),
      acceleration: read(null, 'rad/s²'),
      caseTemperature: read(null, '°C'),
      windingTemperature: read(null, '°C'),
      faultCode: null,
      rawTemperature: m.temperature,
      rawMotorState: m.motorstate,
    };
  });
  const q = p.imuQuaternion;
  let bodyQuaternion: [number, number, number, number] | undefined;
  if (
    p.imuFrameVerified &&
    q?.length === 4 &&
    q.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    const v = q as number[],
      norm = Math.hypot(...v);
    if (norm > 0.9 && norm < 1.1) bodyQuaternion = v.map((x) => x / norm) as typeof bodyQuaternion;
  }
  return {
    schemaVersion: 1,
    modelId: model.id,
    source: 'live',
    sequence: p.sequence,
    receivedAt: p.receivedAt,
    joints,
    bodyQuaternion,
  };
}
