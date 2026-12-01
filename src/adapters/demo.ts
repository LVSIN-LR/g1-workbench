import type {
  JointState,
  Reading,
  RobotModel,
  TelemetryAdapter,
  TelemetryFrame,
} from '../core/contracts';
import { movable } from '../core/pose';
export function createDemoAdapter(model: RobotModel): TelemetryAdapter {
  return {
    id: 'demo-v1',
    subscribe(onFrame) {
      let sequence = 0;
      const start = performance.now();
      const send = () => {
        const t = (performance.now() - start) / 1000;
        const now = Date.now();
        const read = (value: number | null, unit: string): Reading => ({
          value,
          unit,
          quality: value === null ? 'unavailable' : 'valid',
          source: 'demo',
          sampledAt: now,
          receivedAt: now,
        });
        const joints: Record<string, JointState> = {};
        movable(model).forEach((j, i) => {
          const amplitude = 0.012;
          const phase = t * 0.7 + i * 0.5;
          const position = Math.max(j.lower, Math.min(j.upper, Math.sin(phase) * amplitude));
          joints[j.name] = {
            id: j.name,
            position: read(position, 'rad'),
            velocity: read(amplitude * 0.7 * Math.cos(phase), 'rad/s'),
            acceleration: read(null, 'rad/s²'),
            caseTemperature: read(32 + (i % 7) * 1.7 + Math.sin(t * 0.13 + i) * 1.2, '°C'),
            windingTemperature: read(38 + (i % 6) * 2 + Math.sin(t * 0.1 + i), '°C'),
            torque: read(Math.sin(phase) * 1.2, 'N·m'),
            faultCode: null,
          };
        });
        onFrame({
          schemaVersion: 1,
          modelId: model.id,
          source: 'demo',
          sequence: sequence++,
          receivedAt: now,
          joints,
        } as TelemetryFrame);
      };
      send();
      const timer = setInterval(send, 250);
      return () => clearInterval(timer);
    },
  };
}
