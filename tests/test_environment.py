import importlib.util
import math
from pathlib import Path
from types import SimpleNamespace
import unittest

path = Path(__file__).parents[1] / 'scripts/pc2/environment_observer.py'
spec = importlib.util.spec_from_file_location('environment_observer', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class EnvironmentTests(unittest.TestCase):
    def test_relative_humidity_and_scalar_units(self):
        msg = SimpleNamespace(relative_humidity=.48, temperature=20.1, fluid_pressure=99785., illuminance=45.)
        for name, value, unit in [('RelativeHumidity', 48, '%'), ('Temperature', 20.1, '°C'), ('FluidPressure', 99785., 'Pa'), ('Illuminance',45.,'lx')]:
            row = module.measurement(name, msg, '/device/value')
            self.assertEqual((row['value'],row['unit'],row['topic']), (value,unit,'/device/value'))
        self.assertIsNone(module.measurement('RelativeHumidity', SimpleNamespace(relative_humidity=1.5), '/bad'))
        self.assertIsNone(module.measurement('Temperature', SimpleNamespace(temperature=math.nan), '/bad'))

    def test_ambiguous_and_unrelated_topics_do_not_subscribe(self):
        result = module.topic_types([('/sensor', ['sensor_msgs/msg/Temperature']), ('/command', ['std_msgs/msg/String']),
                                    ('/ambiguous', ['sensor_msgs/msg/Temperature', 'sensor_msgs/msg/Image'])])
        self.assertEqual(result, {'/sensor': 'Temperature'})

