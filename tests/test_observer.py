"""Offline protocol/layout checks; never imports ROS or opens a device."""
import ast
import importlib.util
from pathlib import Path
import struct
import types
import unittest

source = Path(__file__).parents[1] / 'scripts/pc2/observer.py'
spec = importlib.util.spec_from_file_location('observer', source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LayoutTests(unittest.TestCase):
    def test_worker_has_no_robot_command_or_driver_entrypoint(self):
        tree = ast.parse(source.read_text(encoding='utf8'))
        names = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
        self.assertFalse(names.intersection({'create_publisher', 'create_client', 'hardware_reset', 'pipeline', 'VideoCapture'}))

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


if __name__=='__main__': unittest.main()
