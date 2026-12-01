"""Offline protocol/layout checks; never imports ROS or opens a device."""
import ast
import importlib.util
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import Mock, patch

source = Path(__file__).parents[1] / 'scripts/pc2/observer.py'
spec = importlib.util.spec_from_file_location('observer', source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LayoutTests(unittest.TestCase):
    def test_worker_has_no_robot_command_or_driver_entrypoint(self):
        tree = ast.parse(source.read_text(encoding='utf8'))
        names = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
        self.assertFalse(names.intersection({'create_publisher', 'create_client', 'hardware_reset', 'VideoCapture'}))
        camera_users = [f.name for f in tree.body if isinstance(f, ast.FunctionDef) and
                        any(isinstance(n, ast.Attribute) and n.attr == 'pipeline' for n in ast.walk(f))]
        self.assertEqual(camera_users, ['read_standby_depth'])

    def test_cloud_respects_endianness_row_padding_nan_and_budget(self):
        for endian, flag in [('<',False),('>',True)]:
            fields = [types.SimpleNamespace(name=n, offset=i*4, datatype=7, count=1) for i,n in enumerate('xyz')]
            row1=struct.pack(endian+'ffffff',1,2,3,float('nan'),0,1)+b'pad!'
            row2=struct.pack(endian+'ffffff',4,5,6,7,8,9)+b'pad!'
            msg=types.SimpleNamespace(fields=fields, width=2,height=2,point_step=12,row_step=28,data=row1+row2,is_bigendian=flag)
            self.assertEqual(module.cloud_points(msg),[1,2,3,4,5,6,7,8,9])
            self.assertLessEqual(len(module.cloud_points(msg,1)),3)
            msg.row_step=3
            with self.assertRaises(ValueError): module.cloud_points(msg)

    def test_depth_stride_and_endianness(self):
        import numpy as np
        msg=types.SimpleNamespace(encoding='16UC1',is_bigendian=True,width=2,height=2,step=6,
            data=struct.pack('>HHH',1000,2000,65535)+struct.pack('>HHH',3000,4000,65535))
        self.assertEqual(module.image_array(msg,np).tolist(),[[1000,2000],[3000,4000]])
        msg.data=b''
        with self.assertRaises(ValueError): module.image_array(msg,np)

    def test_shared_depth_rejects_stale_busy_duplicate_and_short_frames(self):
        with tempfile.TemporaryDirectory() as folder:
            f=Path(folder)/'depth'
            def store(ts=99.8, busy=0, terminated=0, size=480*270*4):
                f.write_bytes(struct.pack('<dIII',ts,busy,terminated,12).ljust(32,b'\0')+bytes(size))
            store(); key, raw, age = module.read_depth_buffer(f,None,100,10)
            self.assertEqual(len(raw),480*270*4); self.assertAlmostEqual(age,.2)
            self.assertIsNone(module.read_depth_buffer(f,key,100,10))
            for overrides in (dict(busy=1),dict(terminated=1),dict(ts=85),dict(size=113)):
                store(**overrides); self.assertIsNone(module.read_depth_buffer(f,None,100,10))

    def test_navigation_depth_reuses_only_recent_atomic_frames(self):
        with tempfile.TemporaryDirectory() as folder:
            target=Path(folder)/('a'*64)/'depth.jpg';target.parent.mkdir()
            target.write_bytes(b'\xff\xd8abc\xff\xd9')
            now=time.time(); os.utime(target,(now-.5,now-.5))
            self.assertEqual(module.existing_depth_preview(Path(folder),now)[1],target.read_bytes())
            self.assertIsNone(module.existing_depth_preview(Path(folder),now+4))

    def test_standby_no_start_on_shared_owner_and_release_on_error_or_handoff(self):
        with tempfile.TemporaryDirectory() as folder:
            shared=Path(folder)/'camera_depth_123456';owner=Path(folder)/'cmdline'
            owner.write_bytes(b'/usr/bin/python3\0/x/runtime/service_v1.py\0--direct-handoff\0')
            rs=Mock(); pipe=rs.pipeline.return_value; poll=Mock(); poll.poll.return_value=[]
            sensor=pipe.start.return_value.get_device.return_value.first_depth_sensor.return_value
            sensor.get_depth_scale.return_value=.001
            fake_select=types.SimpleNamespace(poll=lambda:poll,POLLERR=8,POLLHUP=16,POLLNVAL=32)
            cfg={'maxMeters':4,'standbyMaxSeconds':2}
            with patch.dict(sys.modules,{'pyrealsense2':rs}),patch.object(module,'select',fake_select):
                shared.touch(); module.read_standby_depth('123456',owner,shared,cfg,Mock(),time.monotonic()+2)
                pipe.start.assert_not_called();shared.unlink()
                pipe.poll_for_frames.side_effect=RuntimeError('test')
                with self.assertRaisesRegex(RuntimeError,'test'):
                    module.read_standby_depth('123456',owner,shared,cfg,Mock(),time.monotonic()+2)
                pipe.stop.assert_called_once()
                pipe.poll_for_frames.side_effect=lambda:shared.touch()
                module.read_standby_depth('123456',owner,shared,cfg,Mock(),time.monotonic()+2)
                self.assertEqual(pipe.stop.call_count,2)

    def test_imu_preserves_source_and_ros_covariance_availability(self):
        xyz = types.SimpleNamespace(x=1., y=2., z=3.)
        msg = types.SimpleNamespace(orientation=types.SimpleNamespace(w=1,x=0,y=0,z=0),orientation_covariance=[-1],
             angular_velocity=xyz,angular_velocity_covariance=[0],linear_acceleration=xyz,linear_acceleration_covariance=[-1])
        values=module.imu_fields(msg,'ros-imu');self.assertIsNone(values['imuQuaternion']);self.assertIsNone(values['imuAccelerometer'])
        self.assertEqual(values['imuGyroscope'],[1.,2.,3.]);self.assertEqual(values['imuSource'],'ros-imu')


if __name__=='__main__': unittest.main()
