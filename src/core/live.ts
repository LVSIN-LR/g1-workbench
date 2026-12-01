import type { G1MachineMode, Joint, Reading, RobotModel, TelemetryFrame, Vec3 } from './contracts';

// Unitree SDK2 G1JointIndex. Only PR exposes the serial ankle and waist coordinates used by URDF.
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
export type LiveChannel = 'telemetry' | 'rgb' | 'depth' | 'lidar' | 'desktop' | 'imu' | 'environment';
export interface LivePacket {
  type: 'frame' | 'hello' | 'status' | 'error';
  channel: LiveChannel;
  receivedAt: number;
  sequence: number;
  message?: string;
  ended?: boolean;
  image?: string;
  points?: number[];
  frameId?: string;
  stamp?: { sec: number; nanosec: number } | null;
  sourceReceivedAt?: number;
  sourceKind?: string;
  sourceLabel?: string;
  sourceAgeMs?: number;
  quality?: string;
  width?: number;
  height?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  depthRangeMeters?: number[];
  pointCount?: number;
  validFraction?: number;
  displayRangeMeters?: number[];
  modeMachine?: number;
  modePr?: number;
  tick?: number;
  imuFrameVerified?: boolean;
  imuSource?: 'lowstate-pelvis' | 'secondary-imu' | 'ros-imu';
  imuQuaternion?: (number | null)[];
  imuRpy?: (number | null)[];
  imuGyroscope?: (number | null)[];
  imuAccelerometer?: (number | null)[];
  environment?: { kind: string; topic: string; value: number; unit: string }[];
  motors?: {
    q: number | null;
    dq: number | null;
    tau: number | null;
    temperature: number[];
    motorstate: number;
  }[];
}

/** At the pinned unitree_ros revision these are the only two differing movable-joint origins. */
export function jointOriginForMachine(joint: Joint, mode?: G1MachineMode): Vec3 {
  if (mode === 5 && (joint.name === 'left_wrist_yaw_joint' || joint.name === 'right_wrist_yaw_joint'))
    return [0.046, 0, 0];
  return joint.xyz;
}

/** LowState.tick is uint32. A new connection starts with no previous tick. */
export function isNewLowStateTick(previous: number | undefined, next: number | undefined): boolean {
  if (typeof next !== 'number' || !Number.isInteger(next) || next < 0 || next > 0xffffffff) return false;
  if (previous === undefined) return true;
  const elapsed = (next - previous) >>> 0;
  return elapsed > 0 && elapsed < 0x80000000;
}

export function telemetryFromPacket(p: LivePacket, model: RobotModel): TelemetryFrame {
  if (p.type !== 'frame' || p.channel !== 'telemetry') throw Error('需要关节遥测帧');
  if (p.modeMachine !== 5 && p.modeMachine !== 15)
    throw Error('未识别的 G1 机型 ' + String(p.modeMachine) + '，支持 29 自由度机型 5 与 15');
  if (p.modePr !== 0) throw Error('关节姿态需要 PR 模式（mode_pr=0），当前值为 ' + String(p.modePr));
  if (
    model.id !== 'g1_29dof_mode_15' ||
    !Array.isArray(p.motors) ||
    (p.motors.length !== 29 && p.motors.length !== 35) ||
    motorJoints.some((id) => !model.joints.some((j) => j.type === 'revolute' && j.name === id))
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
    if (typeof m?.q !== 'number' || !Number.isFinite(m.q) || Math.abs(m.q) > Math.PI * 4)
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
    (p.imuSource === 'lowstate-pelvis' || (p.imuSource === undefined && p.imuFrameVerified === true)) &&
    Array.isArray(q) && q.length === 4 &&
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
    machineMode: p.modeMachine,
    joints,
    bodyQuaternion,
  };
}
