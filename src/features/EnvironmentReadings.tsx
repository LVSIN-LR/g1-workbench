import { useLiveStream } from '../adapters/live';
import { ChannelStatus } from './ConnectionStatus';

const names: Record<string, string> = {
  temperature: '温度',
  humidity: '相对湿度',
  pressure: '气压',
  light: '照度',
};

export function EnvironmentReadings({ visible = true }: { visible?: boolean }) {
  const stream = useLiveStream('environment', visible);
  const rows = stream.packet?.environment ?? [];
  return (
    <section className="panel live-panel" aria-label="环境测量">
      <div className="live-controls">
        <h3>环境测量</h3>
        <ChannelStatus channel="environment" />
        <button
          className="secondary"
          disabled={!visible || (!stream.canStart && !stream.wanted)}
          onClick={stream.wanted ? stream.stop : stream.start}
        >
          {stream.wanted ? '停止读取环境数据' : '查找环境传感器'}
        </button>
      </div>
      <p className="note" aria-live="polite">
        {stream.wanted
          ? stream.message
          : '从 PC2 已发布的 ROS 话题读取温度、相对湿度、气压和照度。'}
      </p>
      {rows.length > 0 && (
        <div className="live-controls">
          {rows.map((row) => (
            <div key={row.topic}>
              <small>
                {names[row.kind] ?? row.kind} · {row.topic}
              </small>
              <b>
                {row.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} {row.unit}
              </b>
            </div>
          ))}
          {!stream.fresh && <small>末次读数 · 已停止或过期</small>}
        </div>
      )}
    </section>
  );
}
