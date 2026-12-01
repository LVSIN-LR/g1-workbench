"""Subscribe to standard ROS environmental measurements from existing publishers."""
import json
import math
import os
import signal
import time

# ROS units are degrees Celsius, relative humidity in [0,1], pascals and lux.
FIELDS = {
    'Temperature': ('temperature', 'temperature', '°C', 1),
    'RelativeHumidity': ('humidity', 'relative_humidity', '%', 100),
    'FluidPressure': ('pressure', 'fluid_pressure', 'Pa', 1),
    'Illuminance': ('light', 'illuminance', 'lx', 1),
}

def measurement(message_type, msg, topic):
    kind, field, unit, scale = FIELDS[message_type]
    value = float(getattr(msg, field))
    if not math.isfinite(value) or (kind == 'humidity' and not 0 <= value <= 1) or (kind in ('pressure', 'light') and value < 0):
        return None
    return {'kind': kind, 'topic': topic, 'value': value * scale, 'unit': unit}

def topic_types(graph):
    permitted = {'sensor_msgs/msg/' + name: name for name in FIELDS}
    return {topic: permitted[types[0]] for topic, types in sorted(graph)
            if len(types) == 1 and types[0] in permitted}

def main(config):
    import rclpy
    import sensor_msgs.msg
    from rclpy.node import Node
    from rclpy.qos import QoSProfile, ReliabilityPolicy

    sequence = 0
    def emit(kind, **fields):
        nonlocal sequence
        sequence += 1
        print(json.dumps(dict(channel='environment', type=kind, sequence=sequence, **fields), allow_nan=False), flush=True)

    max_seconds = min(600, max(1, int(config.get('maxSeconds', 600))))
    signal.alarm(max_seconds + 5)
    rclpy.init(args=[])
    node = Node('g1_workbench_environment_' + str(os.getpid()), enable_rosout=False, start_parameter_services=False)
    qos = QoSProfile(depth=1, reliability=ReliabilityPolicy.BEST_EFFORT)
    active, readings, stamps = {}, {}, {}
    changed = False
    next_scan = next_output = 0
    deadline = time.monotonic() + max_seconds
    def listener(topic, name):
        def receive(msg):
            nonlocal changed
            stamp = msg.header.stamp
            stamp_ns = stamp.sec * 10**9 + stamp.nanosec
            now = time.monotonic()
            if stamp_ns and stamps.get(topic) == stamp_ns:
                return
            age = 0.
            if stamp_ns:
                age = (node.get_clock().now().nanoseconds - stamp_ns) * 1e-9
                if not -0.2 <= age < 2:
                    return
            data = measurement(name, msg, topic)
            if data is not None:
                stamps[topic] = stamp_ns
                readings[topic] = (now - max(age, 0), data)
                changed = True
        return receive
    try:
        emit('hello', pid=os.getpid(), motorCommands=0)
        while time.monotonic() < deadline:
            now = time.monotonic()
            if now >= next_scan:
                graph = topic_types(node.get_topic_names_and_types())
                found = dict([(topic, name) for topic, name in graph.items() if node.count_publishers(topic) > 0][:32])
                for topic in list(active):
                    if found.get(topic) != active[topic][0]:
                        node.destroy_subscription(active.pop(topic)[1])
                        readings.pop(topic, None)
                        stamps.pop(topic, None)
                        changed = True
                for topic, name in found.items():
                    if topic not in active:
                        active[topic] = (name, node.create_subscription(getattr(sensor_msgs.msg, name), topic, listener(topic, name), qos))
                if not any(now - observed < 2 for observed, row in readings.values()):
                    emit('status', message='已连接 PC2，尚未发现温度、湿度、气压或照度发布者。' if not active else '已发现环境话题，等待有效的新读数。')
                next_scan = now + 2
            if changed and now >= next_output:
                rows = [row for topic, (observed, row) in sorted(readings.items()) if now - observed < 2]
                if rows:
                    # The oldest row determines the freshness of this batch.
                    age = max(now - readings[row['topic']][0] for row in rows)
                    emit('frame', environment=rows, sourceAgeMs=round(age * 1000))
                changed = False
                next_output = now + .25
            rclpy.spin_once(node, timeout_sec=.08)
    finally:
        node.destroy_node()
        rclpy.shutdown()
        signal.alarm(0)

if __name__ == '__main__':
    try:
        main(json.loads(CONFIG))
    except BrokenPipeError:
        pass
    except Exception as error:
        print(json.dumps(dict(type='error', channel='environment', message=str(error)[:350])), flush=True)
        raise SystemExit(1)

