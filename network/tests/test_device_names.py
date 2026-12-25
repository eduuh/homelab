import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "cluster/monitoring/device-names"))
import device_names


class DeviceNames(unittest.TestCase):
    def test_reserved_name_wins_and_hostnames_are_escaped(self):
        devices = device_names.merge(
            arp=[{"mac": "aa:01", "manufacturer": "Acme"}, {"mac": "aa:03", "manufacturer": ""}],
            leases=[{"hwaddr": "AA:01", "hostname": "tv2664.", "mac_info": ""}, {"hwaddr": "aa:02", "hostname": 'x"} 1\n', "mac_info": ""}],
            reservations=[{"hw_address": "aa:01", "hostname": "tv"}])
        self.assertEqual(devices, {"aa:01": ("tv", "Acme"), "aa:02": ('x"} 1\n', "")})
        self.assertIn(r'{mac="aa:02",name="x\"} 1\n",maker=""} 5', device_names.metrics(devices, 5))


if __name__ == "__main__":
    unittest.main()
