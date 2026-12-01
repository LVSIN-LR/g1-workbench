"""Bounded read-only preview worker. Sent over existing SSH stdin, never installed.
CONFIG is a JSON string prepended by the local gateway. No driver start, service
change, control publisher, calibration, remote input or camera-device open.
"""
import base64
import json
import math
import os
import re
import signal
import struct
import subprocess
import sys
import time


def finite(value):
    v = float(value)
    return v if math.isfinite(v) else None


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
    signal.alarm(min(600, int(cfg.get("maxSeconds", 600))))
    with open("/proc/sys/kernel/random/boot_id") as f:
        boot_id = f.read().strip()
    emit("hello", bootId=boot_id, pid=os.getpid(), motorCommands=0)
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
    if channel == "telemetry":
        from unitree_hg.msg import LowState as Message
    else:
        import cv2
        import numpy as np
        from sensor_msgs.msg import Image, PointCloud2
        Message = PointCloud2 if channel == "lidar" else Image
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
                emit("status", message="订阅中，等待新数据" if counts[0] == last_count else "数据接收中", sourceMessages=counts[0])
                heartbeat = now
            if counts[0] == last_count or now - last_sent < 1 / rate:
                continue
            msg, received = latest
            last_sent, last_count = now, counts[0]
            metadata = dict(sourceReceivedAt=received, sourceMessages=counts[0], topic=cfg["topic"])
            if channel == "telemetry":
                motors = [dict(q=finite(m.q), dq=finite(m.dq), ddq=finite(m.ddq), tau=finite(m.tau_est), temperature=list(map(int,m.temperature)), motorstate=int(m.motorstate)) for m in msg.motor_state[:29]]
                emit("frame", modeMachine=int(msg.mode_machine), modePr=int(msg.mode_pr), tick=int(msg.tick), motors=motors, imuQuaternion=list(map(finite, msg.imu_state.quaternion)), imuFrameVerified=bool(cfg.get("imuFrameVerified")), **metadata)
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
                valid = np.isfinite(meters) & (meters > 0)
                gray = (np.clip(np.nan_to_num(meters, nan=0), 0, cfg["maxMeters"]) / cfg["maxMeters"] * 255).astype(np.uint8)
                arr = cv2.applyColorMap(255-gray, cv2.COLORMAP_JET)
                arr[~valid] = 0
                metadata.update(validFraction=float(valid.mean()), displayRangeMeters=[0, cfg["maxMeters"]])
            elif msg.encoding == "rgb8":
                arr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
            elif msg.encoding not in ("bgr8", "mono8"):
                raise ValueError("Unsupported RGB encoding")
            height, width = arr.shape[:2]
            if width > 800:
                arr = cv2.resize(arr, (800, max(1, round(height * 800 / width))), interpolation=cv2.INTER_AREA)
            ok, jpeg = cv2.imencode(".jpg", arr, [cv2.IMWRITE_JPEG_QUALITY, 72])
            if not ok or jpeg.nbytes > 900000:
                raise ValueError("Frame encoding failed / size bound exceeded")
            emit("frame", image=base64.b64encode(jpeg).decode(), encoding=msg.encoding, width=width, height=height, **metadata)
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
