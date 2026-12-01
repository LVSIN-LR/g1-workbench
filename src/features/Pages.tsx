import { useState } from 'react';
import {
  Camera,
  ScanLine,
  Monitor,
  ExternalLink,
  Network,
  Workflow,
  GitBranch,
  Check,
  Clock3,
  FileCode2,
  ChevronRight,
  Search,
  Box,
  Database,
  Globe,
  Radio,
  RefreshCw,
  Compass,
  Thermometer,
} from 'lucide-react';
import { channelNames, connectionChannels } from '../core/connection';
import { ChannelStatus, useConnections } from './ConnectionStatus';
export function Tasks() {
  const [detail, setDetail] = useState(false);
  return (
    <div className="page-enter">
      <div className="section-lead">
        <div>
          <span className="eyebrow">AGENT ACTIVITY</span>
          <h2>工作进展，一目了然</h2>
          <p>汇集任务目标、执行事件与产物，让协作过程可追溯。</p>
        </div>
        <span className="badge amber">界面示例 · 非实际任务</span>
      </div>
      <div className="task-summary">
        <div className="panel task-hero">
          <div className="task-icon">
            <Workflow size={29} />
          </div>
          <div>
            <small>示例工作流</small>
            <h3>模型与数据接口接入</h3>
            <p>演示如何展示开发进度；未读取任何智能体会话。</p>
          </div>
          <span className="badge">示例</span>
        </div>
        <div className="panel task-stat">
          <span>真实任务源</span>
          <b>0</b>
          <small>等待事件适配器</small>
        </div>
      </div>
      <div className="task-layout">
        <div className="panel">
          <div className="panel-heading">
            <b>事件时间线</b>
            <span className="muted">静态示例</span>
          </div>
          <div className="timeline">
            {[
              {
                icon: Check,
                title: '读取模型清单',
                text: '示例事件：记录模型版本与文件校验值。',
                time: '步骤 01',
              },
              {
                icon: FileCode2,
                title: '准备数据适配器',
                text: '示例事件：声明字段、单位与可用性。',
                time: '步骤 02',
              },
              {
                icon: Search,
                title: '检查显示与交互',
                text: '示例事件：将验证记录关联到任务。',
                time: '步骤 03',
              },
              {
                icon: Clock3,
                title: '等待设备接入',
                text: '示例事件：呈现等待原因和所需条件。',
                time: '步骤 04',
              },
            ].map((e, i) => (
              <div className="timeline-item" key={e.title}>
                <div className={i < 2 ? 'done' : ''}>
                  <e.icon size={16} />
                </div>
                <article>
                  <small>{e.time}</small>
                  <h4>{e.title}</h4>
                  <p>{e.text}</p>
                </article>
              </div>
            ))}
          </div>
        </div>
        <div className="panel task-detail">
          <GitBranch size={25} />
          <h3>每一步都有上下文</h3>
          <p>任务、执行者、目标设备和产物链接分别记录，便于切换账号和对话后继续工作。</p>
          <button className="secondary" onClick={() => setDetail(!detail)}>
            {detail ? '收起事件字段' : '查看事件字段'}
            <ChevronRight size={14} />
          </button>
          {detail && (
            <dl className="contract-list">
              <dt>taskId / actor</dt>
              <dd>任务标识 / 执行者</dd>
              <dt>timestamp / source</dt>
              <dd>时间戳 / 演示、实时或回放</dd>
              <dt>action / target / outcome</dt>
              <dd>动作、对象与结果</dd>
              <dt>evidence</dt>
              <dd>日志或产物的引用</dd>
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}
export function Tools() {
  const { channels, refresh, refreshing, gateway } = useConnections();
  const icons = { telemetry: Radio, rgb: Camera, depth: ScanLine, lidar: Box, imu: Compass, environment: Thermometer, desktop: Monitor };
  return (
    <div className="page-enter">
      <div className="section-lead">
        <div>
          <span className="eyebrow">CONNECTIONS & TOOLS</span>
          <h2>连接状态，一处掌握</h2>
          <p>分别查看每一路数据的配置与连接状态；配置完成不代表设备在线。</p>
        </div>
      </div>
      <div className="panel capability-panel">
        <div className="panel-heading">
          <b>真实数据通道</b>
          <button
            className="secondary"
            onClick={refresh}
            disabled={refreshing}
            title="只读取本地连接配置，不连接机器人"
          >
            <RefreshCw size={14} />
            {refreshing ? '正在检查' : '刷新状态'}
          </button>
        </div>
        <div className="connection-grid">
          {connectionChannels.map((channel) => {
            const Icon = icons[channel];
            return (
              <div className="connection-card" key={channel}>
                <span className="connection-card-icon">
                  <Icon size={18} />
                </span>
                <div className="connection-card-copy">
                  <strong>{channelNames[channel]}</strong>
                  <p>{channels[channel].message}</p>
                </div>
                <ChannelStatus channel={channel} />
              </div>
            );
          })}
        </div>
        <div className="connection-footnote">
          {gateway === 'error'
            ? '本地服务状态暂不可读。'
            : '状态来自本地配置与本标签页的实际接收记录。'}{' '}
          只有收到有效新数据才显示“实时”；离开预览页面会结束相应连接。
        </div>
      </div>
      <div className="local-capabilities">
        <span>
          <Check size={14} />
          官方模型 · 本地可用
        </span>
        <span>
          <Check size={14} />
          虚拟姿态 · 本地可用
        </span>
        <span>
          <Workflow size={14} />
          任务中心 · 示例数据
        </span>
      </div>
      <a
        className="observer-card panel"
        href="http://127.0.0.1:8765/"
        target="_blank"
        rel="noreferrer"
      >
        <div className="observer-art">
          <Monitor size={56} strokeWidth={1} />
          <div className="mini-bars">
            {[35, 65, 42, 82, 56, 72, 49].map((h, i) => (
              <i key={i} style={{ height: h + '%' }} />
            ))}
          </div>
        </div>
        <div>
          <span className="eyebrow">YOUR EXISTING PRODUCT</span>
          <h3>Remote Observer</h3>
          <p>打开原有服务器监控、文件预览和问答页面。</p>
          <small>
            独立产品 · 独立进程 · 本地 8765 端口
            <br />
            仅打开链接；运行状态未探测
          </small>
        </div>
        <ExternalLink size={21} />
      </a>
      <div className="three-cards">
        <div className="small-card panel">
          <Network />
          <h3>数据适配层</h3>
          <p>界面通过统一接口读取状态，可扩展真实设备与录制回放。</p>
        </div>
        <div className="small-card panel">
          <Database />
          <h3>版本与来源</h3>
          <p>保留模型校验值、字段单位和数据来源，避免语义混淆。</p>
        </div>
        <div className="small-card panel">
          <Globe />
          <h3>本地工作台</h3>
          <p>服务只监听本机地址，通过已有 SSH 读取 PC2 画面与遥测，没有运动控制接口。</p>
        </div>
      </div>
    </div>
  );
}
