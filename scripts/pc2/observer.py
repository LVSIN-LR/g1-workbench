"""Bounded read-only preview worker. Sent over existing SSH stdin, never installed.
CONFIG is a JSON string prepended by the local gateway. A separately requested depth
preview can open one camera stream during standby. No motor/service commands.
"""
import base64
import json
import math
import os
from pathlib import Path
import re
import select
import signal
import struct
import subprocess
import sys
import time


def finite(value):
    v = float(value)
    return v if math.isfinite(v) else None


def valid_vector(values, size):
    if values is None or len(values) != size:
        return None
    converted = [finite(x) for x in values]
    return converted if all(x is not None for x in converted) else None


def imu_fields(imu, source):
    if source in ('lowstate-pelvis', 'secondary-imu'):
        return dict(imuSource=source, imuQuaternion=valid_vector(imu.quaternion, 4),
                    imuRpy=valid_vector(imu.rpy, 3), imuGyroscope=valid_vector(imu.gyroscope, 3),
                    imuAccelerometer=valid_vector(imu.accelerometer, 3))
    def axes(v):
        return valid_vector([v.x, v.y, v.z], 3)
    q = imu.orientation
    return dict(imuSource='ros-imu',
                imuQuaternion=None if imu.orientation_covariance[0] == -1 else valid_vector([q.w, q.x, q.y, q.z], 4),
                imuGyroscope=None if imu.angular_velocity_covariance[0] == -1 else axes(imu.angular_velocity),
                imuAccelerometer=None if imu.linear_acceleration_covariance[0] == -1 else axes(imu.linear_acceleration))


def read_depth_buffer(path, previous, wall, monotonic):
    # The active Hiking producer writes two header snapshots around a 480x270 float32 depth image.
    with path.open('rb', buffering=0) as stream:
        header = stream.read(32)
        if len(header) != 32:
            return None
        timestamp, busy, terminated, count = struct.unpack_from('<dIII', header)
        key = (timestamp, count)
        if busy or terminated or not count or key == previous or not math.isfinite(timestamp):
            return None
        age = min([wall - timestamp, monotonic - timestamp], key=abs)
        if not 0 <= age < 2:
            return None
        data = stream.read(480 * 270 * 4)
        stream.seek(0)
        if len(data) != 480 * 270 * 4 or stream.read(32) != header:
            return None
    return key, data, age


def depth_preview(meters, maximum, cv2, np):
    valid = np.isfinite(meters) & (meters > 0)
    gray = np.uint8(255 * (1 - np.clip(np.where(valid, meters, 0), 0, maximum) / maximum))
    image = cv2.applyColorMap(gray, cv2.COLORMAP_JET)
    image[~valid] = 0
    span = [float(meters[valid].min()), float(meters[valid].max())] if valid.any() else None
    return image, dict(validFraction=float(valid.mean()), displayRangeMeters=[0, maximum], depthRangeMeters=span)


def jpeg_string(image, cv2):
    ok, buffer = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, 72])
    if not ok or buffer.nbytes > 900000:
        raise ValueError('JPEG preview encoding failed')
    return base64.b64encode(buffer).decode('ascii')


def observe_depth_buffer(cfg, emit, deadline):
    import cv2
    import numpy as np
    previous, heartbeat, previous_jpeg, tried_standby = None, 0, None, False
    serial = cfg.get('serialNumber', '')
    if serial and not re.fullmatch(r'\d{1,24}', serial):
        raise ValueError('深度相机序列号格式错误')
    while time.monotonic() < deadline:
        now = time.monotonic()
        if serial:
            path = Path('/dev/shm') / ('camera_depth_' + serial)
        else:
            buffers = [p for p in Path('/dev/shm').glob('camera_depth_*') if re.fullmatch(r'camera_depth_\d{1,24}', p.name)]
            if len(buffers) > 1:
                raise ValueError('发现多路深度共享缓冲，请在配置中指定序列号。')
            path = buffers[0] if buffers else None
        frame = None
        if path is not None:
            try:
                frame = read_depth_buffer(path, previous, time.time(), now)
            except FileNotFoundError:
                pass
        if frame:
            previous, raw, age = frame
            meters = np.frombuffer(raw, '<f4').reshape(270, 480)
            image, stats = depth_preview(meters, cfg['maxMeters'], cv2, np)
            sampled_at = time.time() - age
            emit('frame', image=jpeg_string(image, cv2), frameId='D435i · 深度相机', sourceKind='hiking-shm',
                 sourceLabel='Hiking 深度共享缓冲', encoding='32FC1', width=480, height=270, sourceWidth=480,
                 sourceHeight=270, sampledAt=sampled_at*1000, sourceAgeMs=age*1000, sourceMessages=previous[1], quality='valid', **stats)
        else:
            jpeg = existing_depth_preview(Path.home() / 'wk_maps' / 'operator_console', time.time())
            if jpeg and jpeg[0] != previous_jpeg:
                previous_jpeg, raw, age = jpeg
                emit('frame', image=base64.b64encode(raw).decode('ascii'), sourceKind='navigation-jpeg',
                     sourceLabel='现场导航深度预览', frameId='导航深度相机', encoding='jpeg',
                     sourceAgeMs=age*1000, sampledAt=(time.time()-age)*1000, quality='valid')
            elif cfg.get('standbyCapture') is True and serial and not tried_standby and not jpeg and not path.exists():
                owner = standby_owner()
                if owner is not None:
                    tried_standby = True
                    read_standby_depth(serial, owner, path, cfg, emit, deadline)
                    emit('status', message='待机深度预览结束，深度相机已释放。')
                    return
            if now-heartbeat >= 1:
                emit('status', message='等待当前深度共享缓冲或原导航预览的新帧。')
                heartbeat = now
        time.sleep(.20)


def existing_depth_preview(directory, now):
    if not directory.is_dir():
        return None
    for file in directory.glob('*/depth.jpg'):
        if not re.fullmatch('[a-f0-9]{64}', file.parent.name):
            continue
        try:
            with file.open('rb') as stream:
                info = os.fstat(stream.fileno())
                age = now - info.st_mtime
                if not 0 <= age < 2 or not 4 <= info.st_size <= 900000:
                    continue
                data = stream.read(info.st_size)
            if data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'):
                return (file, info.st_mtime_ns), data, age
        except FileNotFoundError:
            continue
    return None


def standby_owner():
    for file in Path('/proc').glob('[0-9]*/cmdline'):
        if is_standby_owner(file):
            return file
    return None


def is_standby_owner(file):
    try:
        args = file.read_bytes().split(b'\0')
        return b'--direct-handoff' in args and any(x.endswith(b'/runtime/service_v1.py') for x in args)
    except OSError:
        return False


def read_standby_depth(serial, owner, shared, cfg, emit, deadline):
    import cv2
    import numpy as np
    import pyrealsense2 as rs
    max_seconds = min(600, max(1, int(cfg.get('standbyMaxSeconds', 60))))
    deadline = min(deadline, time.monotonic()+max_seconds)
    pipe = rs.pipeline()
    streams = rs.config()
    streams.enable_device(serial)
    streams.enable_stream(rs.stream.depth, 480, 270, rs.format.z16, 15)
    peer = select.poll()
    peer.register(1, select.POLLERR | select.POLLHUP | select.POLLNVAL)
    if not is_standby_owner(owner) or shared.exists() or time.monotonic() >= deadline or peer.poll(0):
        return
    profile = pipe.start(streams)
    try:
        scale = profile.get_device().first_depth_sensor().get_depth_scale()
        last_sent = 0
        while time.monotonic() < deadline and not shared.exists() and is_standby_owner(owner) and not peer.poll(0):
            frames = pipe.poll_for_frames()
            now = time.monotonic()
            if frames and now-last_sent >= .20:
                frame = frames.get_depth_frame()
                if frame:
                    meters = np.asarray(frame.get_data()).astype(np.float32) * scale
                    image, stats = depth_preview(meters, cfg['maxMeters'], cv2, np)
                    emit('frame', image=jpeg_string(image, cv2), encoding='z16', frameId='D435i · 深度相机',
                         sourceKind='d435i-standby', sourceLabel='D435i 待机限时预览', sampledAt=time.time()*1000,
                         sourceMessages=frame.get_frame_number(), width=480, height=270, sourceWidth=480,
                         sourceHeight=270, quality='valid', **stats)
                    last_sent = now
            time.sleep(.02)
    finally:
        pipe.stop()


def observe_factory_rgb(cfg, emit, deadline):
    import ipaddress
    import gi
    gi.require_version('Gst', '1.0')
    gi.require_version('GstApp', '1.0')
    from gi.repository import Gst, GstApp  # GstApp registers the appsink methods.
    group = ipaddress.IPv4Address(cfg.get('multicastGroup', '230.1.1.1'))
    interface = cfg.get('interface', 'eth0')
    port = cfg.get('udpPort', 1720)
    if not group.is_multicast or not re.fullmatch(r'[a-zA-Z0-9_.-]{1,15}', interface) or not 1 <= port <= 65535:
        raise ValueError('无效的原厂视频组播设置。')
    Gst.init(None)
    spec = ('udpsrc multicast-group=%s multicast-iface=%s port=%d auto-multicast=true '
            'buffer-size=524288 caps="application/x-rtp,media=video,clock-rate=90000,encoding-name=H264,payload=96" '
            '! rtpjitterbuffer latency=100 drop-on-latency=true ! rtph264depay ! h264parse ! avdec_h264 '
            '! videoconvert ! videoscale ! video/x-raw,format=I420,width=424,height=240 '
            '! jpegenc quality=76 ! appsink name=frames drop=true max-buffers=1 sync=false') % (group, interface, port)
    pipeline = Gst.parse_launch(spec)
    sink = pipeline.get_by_name('frames')
    count, last_sent, heartbeat = 0, 0, 0
    try:
        if pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            raise RuntimeError('无法订阅现有 H.264 组播。')
        while time.monotonic() < deadline:
            sample = sink.try_pull_sample(Gst.SECOND // 2)
            now = time.monotonic()
            if sample is None:
                error = pipeline.get_bus().pop_filtered(Gst.MessageType.ERROR)
                if error:
                    raise RuntimeError(str(error.parse_error()[0]))
                if now-heartbeat >= 1:
                    emit('status', message='等待原厂视频组播的新画面。')
                    heartbeat = now
                continue
            count += 1
            if now-last_sent < .23:
                continue
            buf = sample.get_buffer()
            if not 4 <= buf.get_size() <= 900000:
                continue
            raw = buf.extract_dup(0, buf.get_size())
            if not raw.startswith(b'\xff\xd8') or not raw.endswith(b'\xff\xd9'):
                continue
            last_sent = now
            emit('frame', image=base64.b64encode(raw).decode('ascii'), frameId='D435i · 彩色相机',
                 sourceKind='unitree-rtp', sourceLabel='原厂 RTP/H.264 视频', width=424, height=240,
                 encoding='H264 → JPEG', sourceReceivedAt=time.time()*1000, sourceMessages=count, quality='valid')
    finally:
        pipeline.set_state(Gst.State.NULL)


def observe_imus(cfg, emit, deadline):
    import rclpy
    from rclpy.node import Node
    from rclpy.qos import QoSProfile, ReliabilityPolicy, HistoryPolicy
    from unitree_hg.msg import LowState, IMUState
    from sensor_msgs.msg import Imu
    message_types = {'lowstate-pelvis': LowState, 'secondary-imu': IMUState, 'ros-imu': Imu}
    labels = {'lowstate-pelvis': '骨盆 IMU', 'secondary-imu': '躯干 IMU', 'ros-imu': '雷达 IMU'}
    rclpy.init(args=[])
    node = Node('g1_workbench_imu_'+str(os.getpid()), enable_rosout=False, start_parameter_services=False)
    qos = QoSProfile(depth=1, reliability=ReliabilityPolicy.BEST_EFFORT, history=HistoryPolicy.KEEP_LAST)
    last = {}
    def subscribe(topic, source):
        def receive(msg):
            now = time.monotonic()
            if now-last.get(source, 0) < .10:
                return
            last[source] = now
            imu = msg.imu_state if source == 'lowstate-pelvis' else msg
            packet = imu_fields(imu, source)
            frame = labels[source]
            if source == 'ros-imu':
                frame = msg.header.frame_id or frame
                packet['stamp'] = dict(sec=int(msg.header.stamp.sec), nanosec=int(msg.header.stamp.nanosec))
            elif source == 'lowstate-pelvis':
                packet.update(tick=int(msg.tick), modePr=int(msg.mode_pr), modeMachine=int(msg.mode_machine))
            emit('frame', sourceKind='ros2', sourceLabel=labels[source], frameId=frame, topic=topic,
                 sourceReceivedAt=time.time()*1000, quality='valid', **packet)
        return node.create_subscription(message_types[source], topic, receive, qos)
    subs = []
    try:
        for value in cfg['sources']:
            subs.append(subscribe(value['topic'], value['kind']))
        heartbeat = 0
        while rclpy.ok() and time.monotonic() < deadline:
            rclpy.spin_once(node, timeout_sec=.1)
            now = time.monotonic()
            if now-heartbeat >= 1:
                waiting = [labels[s['kind']] for s in cfg['sources'] if now-last.get(s['kind'], 0) > 1]
                emit('status', message=('等待新数据：'+'、'.join(waiting)) if waiting else '惯导消息接收中。')
                heartbeat = now
    finally:
        for sub in subs:
            node.destroy_subscription(sub)
        node.destroy_node()
        rclpy.shutdown()


def image_array(msg, np):
    formats = {"rgb8": ("u1", 3), "bgr8": ("u1", 3), "mono8": ("u1", 1),
               "16UC1": ("u2", 1), "32FC1": ("f4", 1)}
    if msg.encoding not in formats:
        raise ValueError("Unsupported image encoding: " + msg.encoding)
    dtype, channels = formats[msg.encoding]
    dtype = np.dtype((">" if msg.is_bigendian else "<") + dtype)
    if not (0 < msg.width <= 8192 and 0 < msg.height <= 8192):
        raise ValueError("Invalid image dimensions")
    row_bytes = msg.width * channels * dtype.itemsize
    if msg.step < row_bytes or len(msg.data) < msg.step * msg.height:
        raise ValueError("Invalid image stride/buffer")
    rows = np.frombuffer(bytes(msg.data), dtype=np.uint8, count=msg.step * msg.height).reshape(msg.height, msg.step)
    return rows[:, :row_bytes].copy().view(dtype).reshape(msg.height, msg.width, channels).squeeze(axis=2) if channels == 1 else rows[:, :row_bytes].copy().view(dtype).reshape(msg.height, msg.width, channels)


def cloud_points(msg, limit=3000):
    fields = {f.name: f for f in msg.fields}
    if any(k not in fields or fields[k].datatype not in (7, 8) or fields[k].count != 1 for k in ("x", "y", "z")):
        raise ValueError("PointCloud2 requires float x/y/z")
    total = msg.width * msg.height
    if total <= 0 or msg.point_step <= 0 or msg.row_step < msg.width * msg.point_step or len(msg.data) < msg.row_step * msg.height:
        raise ValueError("Invalid point cloud layout")
    data = bytes(msg.data)
    result = []
    for i in range(0, total, max(1, math.ceil(total / limit))):
        row, col = divmod(i, msg.width)
        start = row * msg.row_step + col * msg.point_step
        xyz = []
        for k in ("x", "y", "z"):
            f = fields[k]
            fmt = (">" if msg.is_bigendian else "<") + ("f" if f.datatype == 7 else "d")
            if f.offset < 0 or f.offset + struct.calcsize(fmt) > msg.point_step:
                raise ValueError("Invalid field offset")
            xyz.append(struct.unpack_from(fmt, data, start + f.offset)[0])
        if all(math.isfinite(v) for v in xyz):
            result.extend(xyz)
    return result


def main(cfg):
    channel = cfg["channel"]
    start = time.monotonic()
    sequence = 0

    def emit(kind, **payload):
        nonlocal sequence
        sequence += 1
        print(json.dumps(dict(type=kind, channel=channel, sequence=sequence,
                             remoteSentAt=time.time() * 1000, **payload), allow_nan=False), flush=True)

    # Independent of ROS spin/capture: bounded lifetime, including stalled initialization.
    signal.signal(signal.SIGALRM, lambda *_: sys.exit(0))
    for stop_signal in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(stop_signal, lambda *_: sys.exit(0))
    signal.alarm(min(600, int(cfg.get("maxSeconds", 600))))
    with open("/proc/sys/kernel/random/boot_id") as f:
        boot_id = f.read().strip()
    emit("hello", bootId=boot_id, pid=os.getpid(), motorCommands=0)
    if channel == 'rgb' and cfg.get('source') == 'unitree-rtp':
        return observe_factory_rgb(cfg, emit, start+cfg['maxSeconds'])
    if channel == 'depth' and cfg.get('source') == 'hiking-shm':
        return observe_depth_buffer(cfg, emit, start+cfg['maxSeconds'])
    if channel == "desktop":
        env = dict(os.environ, DISPLAY=cfg["display"], XAUTHORITY=cfg["xauthority"])
        display_info = subprocess.run(["xdpyinfo", "-display", cfg["display"]], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
        dimensions = re.search(rb"dimensions:\s+(\d+)x(\d+)\s+pixels", display_info.stdout)
        if display_info.returncode or not dimensions or any(not 0 < int(n) <= 8192 for n in dimensions.groups()):
            raise RuntimeError("Cannot determine full X11 desktop dimensions")
        size = dimensions.group(1).decode() + "x" + dimensions.group(2).decode()
        width, height = map(int, dimensions.groups())
        target_width = min(1280, width)
        target_height = max(2, round(height * target_width / width / 2) * 2)
        backend = cfg.get("captureBackend", "ffmpeg")
        if backend == "gstreamer":
            capture_command = ["gst-launch-1.0", "-q", "ximagesrc", "display-name=" + cfg["display"],
                "use-damage=false", "num-buffers=1", "!", "videoconvert", "!", "videoscale", "!",
                "video/x-raw,width=" + str(target_width) + ",height=" + str(target_height),
                "!", "jpegenc", "quality=72", "!", "fdsink", "fd=1"]
        elif backend == "ffmpeg":
            capture_command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "x11grab", "-video_size", size, "-i", cfg["display"], "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "5", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]
        else:
            raise ValueError("Unsupported desktop capture backend")
        # Uses existing X11 session only. No desktop/server start, xhost or keyboard input.
        while time.monotonic() - start < cfg["maxSeconds"]:
            before = time.monotonic()
            r = subprocess.run(capture_command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
            if r.returncode or not r.stdout.startswith(b"\xff\xd8") or len(r.stdout) > 900000:
                raise RuntimeError("X11 capture unavailable; verify session, capture backend and Xauthority")
            emit("frame", image=base64.b64encode(r.stdout).decode(), frameId="X11 desktop", stamp=None, encoding="jpeg", sampledAt=time.time()*1000)
            time.sleep(max(0, .5 - (time.monotonic() - before)))
        return

    import rclpy
    from rclpy.node import Node
    from rclpy.qos import QoSProfile, ReliabilityPolicy, HistoryPolicy
    if channel == 'imu':
        return observe_imus(cfg, emit, start+cfg['maxSeconds'])
    if channel == "telemetry":
        from unitree_hg.msg import LowState as Message
    elif channel == 'lidar':
        from sensor_msgs.msg import PointCloud2 as Message
    else:
        import cv2
        import numpy as np
        from sensor_msgs.msg import Image as Message
    rclpy.init(args=[])
    node = Node("g1_workbench_" + channel + "_" + str(os.getpid()), enable_rosout=False, start_parameter_services=False)
    latest = [None, 0.0]
    counts = [0]

    def receive(msg):
        latest[:] = [msg, time.time() * 1000]
        counts[0] += 1

    sub = node.create_subscription(Message, cfg["topic"], receive, QoSProfile(depth=1, reliability=ReliabilityPolicy.BEST_EFFORT, history=HistoryPolicy.KEEP_LAST))
    last_sent = 0
    last_count = 0
    heartbeat = 0
    rate = 20 if channel == "telemetry" else 2 if channel == "lidar" else 4
    try:
        while rclpy.ok() and time.monotonic() - start < cfg["maxSeconds"]:
            rclpy.spin_once(node, timeout_sec=.02)
            now = time.monotonic()
            if now - heartbeat >= 1:
                publishers = node.count_publishers(cfg['topic'])
                if counts[0] == 0:
                    message = '发现发布端，正在等待首条消息。' if publishers else '该话题暂未发现发布端。'
                else:
                    message = '已订阅，数据暂未更新。' if time.time()*1000-latest[1] > 2000 else '数据接收中。'
                emit('status', message=message, publishers=publishers, sourceMessages=counts[0])
                heartbeat = now
            if counts[0] == last_count or now - last_sent < 1 / rate:
                continue
            msg, received = latest
            last_sent, last_count = now, counts[0]
            metadata = dict(sourceReceivedAt=received, sourceMessages=counts[0], topic=cfg["topic"],
                            sourceKind='ros2', sourceLabel=cfg['topic'], quality='valid')
            if channel == "telemetry":
                motors = [dict(q=finite(m.q), dq=finite(m.dq), ddq=finite(m.ddq), tau=finite(m.tau_est), temperature=list(map(int,m.temperature)), motorstate=int(m.motorstate)) for m in msg.motor_state[:29]]
                emit("frame", modeMachine=int(msg.mode_machine), modePr=int(msg.mode_pr), tick=int(msg.tick), motors=motors, imuFrameVerified=bool(cfg.get("imuFrameVerified")), **imu_fields(msg.imu_state, 'lowstate-pelvis'), **metadata)
                continue
            metadata.update(stamp={"sec": int(msg.header.stamp.sec), "nanosec": int(msg.header.stamp.nanosec)}, frameId=msg.header.frame_id)
            if channel == "lidar":
                emit("frame", points=cloud_points(msg), pointCount=msg.width * msg.height, unit="m", **metadata)
                continue
            arr = image_array(msg, np)
            if channel == "depth":
                if msg.encoding not in ("16UC1", "32FC1"):
                    raise ValueError("Depth must be 16UC1 or 32FC1")
                meters = arr.astype(np.float32) * cfg["metersPerUnit"]
                arr, stats = depth_preview(meters, cfg['maxMeters'], cv2, np)
                metadata.update(stats)
            elif msg.encoding == "rgb8":
                arr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
            elif msg.encoding not in ("bgr8", "mono8"):
                raise ValueError("Unsupported RGB encoding")
            height, width = arr.shape[:2]
            if width > 800:
                arr = cv2.resize(arr, (800, max(1, round(height * 800 / width))), interpolation=cv2.INTER_AREA)
            emit("frame", image=jpeg_string(arr, cv2), encoding=msg.encoding, width=arr.shape[1], height=arr.shape[0], sourceWidth=width, sourceHeight=height, **metadata)
    finally:
        node.destroy_subscription(sub)
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    config = json.loads(CONFIG)
    try:
        main(config)
    except BrokenPipeError:
        os._exit(0)
    except Exception as error:
        print(json.dumps(dict(type="error", channel=config["channel"], message=str(error)[:500])), flush=True)
        sys.exit(1)
