import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("desktop_helper", pathlib.Path(__file__).parents[2] / "desktop/helper/desktop_helper.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class FakeObject:
    def __init__(self, interfaces, methods=None):
        self.interfaces = interfaces
        self.methods = methods or {}


class FakeInterface:
    def __init__(self, obj, interface):
        self.obj = obj
        self.interface = interface

    def GetAll(self, interface):
        return self.obj.interfaces[interface]

    def Get(self, interface, prop):
        return self.obj.interfaces[interface][prop]

    def __getattr__(self, method):
        return self.obj.methods[method]


class FakeBus:
    def __init__(self, objects):
        self.objects = objects

    def get_name_owner(self, name):
        return {"org.freedesktop.NetworkManager": ":1.1", "org.bluez": ":1.2"}[name]

    def get_object(self, owner, path):
        if owner not in (":1.1", ":1.2"):
            raise AssertionError("well-known names must not auto-start services")
        return self.objects[str(path)]


class ReadOnlyTest(unittest.TestCase):
    def setUp(self):
        self.old_dbus = sys.modules.get("dbus")
        self.suite = helper.SystemProviderSuite(lambda *args, **kwargs: None)
        self.capability = {"readable": True}

    def tearDown(self):
        if self.old_dbus is None:
            sys.modules.pop("dbus", None)
        else:
            sys.modules["dbus"] = self.old_dbus

    def use_bus(self, objects):
        sys.modules["dbus"] = types.SimpleNamespace(SystemBus=lambda: FakeBus(objects), Interface=FakeInterface)

    def test_network_reads_distinct_access_points_without_mutating(self):
        root = FakeObject({"org.freedesktop.NetworkManager": {"WirelessEnabled": True, "WirelessHardwareEnabled": True}}, {"GetDevices": lambda: ["/device/1"]})
        device = FakeObject({"org.freedesktop.NetworkManager.Device": {"DeviceType": 2, "Interface": "wlan0", "State": 100, "Ip4Config": "/ip/1"}, "org.freedesktop.NetworkManager.Device.Wireless": {"ActiveAccessPoint": "/ap/1"}}, {"GetAccessPoints": lambda: ["/ap/1", "/ap/2"]})
        def ap(address, ssid):
            return FakeObject({"org.freedesktop.NetworkManager.AccessPoint": {"Ssid": ssid, "HwAddress": address, "Strength": 75, "RsnFlags": 256}})
        ip = FakeObject({"org.freedesktop.NetworkManager.IP4Config": {"AddressData": [{"address": "192.0.2.1", "prefix": 24}]}})
        self.use_bus({"/org/freedesktop/NetworkManager": root, "/device/1": device, "/ap/1": ap("aa", b"same"), "/ap/2": ap("bb", b"same"), "/ip/1": ip})
        state = self.suite._read_network_state(self.capability)
        self.assertEqual([n["networkId"] for n in state["networks"]], ["/ap/1", "/ap/2"])
        self.assertEqual(state["adapters"][0]["currentNetwork"]["bssid"], "aa")
        self.assertEqual(state["adapters"][0]["ipAddresses"], ["192.0.2.1/24"])

    def test_bluetooth_reports_unknown_fields_as_null(self):
        objects = {"/org/bluez/hci0": {"org.bluez.Adapter1": {"Address": "aa", "Powered": True}}, "/org/bluez/hci0/dev_1": {"org.bluez.Device1": {"Address": "bb", "Adapter": "/org/bluez/hci0", "Paired": True}}}
        self.use_bus({"/": FakeObject({}, {"GetManagedObjects": lambda: objects})})
        state = self.suite._read_bluetooth_state(self.capability)
        self.assertIsNone(state["adapters"][0]["hardwareBlocked"])
        self.assertIsNone(state["devices"][0]["connected"])
        self.assertTrue(state["devices"][0]["paired"])

    def test_scan_only_uses_enumerated_adapter(self):
        calls = []
        device = FakeObject({}, {"RequestScan": lambda options: calls.append(options)})
        self.use_bus({"/device/1": device})
        sys.modules["dbus"].Dictionary = lambda value, signature: value
        self.suite.os_info = {"id": "ubuntu", "version_id": "24.04"}
        self.suite._probe_network_capability = lambda *_args: self.capability
        self.suite._read_network_state = lambda _cap, *_args: {"adapters": [{"id": "/device/1"}], "networks": []}
        with self.assertRaises(KeyError):
            self.suite._scan_real_network({"adapterId": "/invalid"})
        self.assertEqual(calls, [])
        self.assertTrue(self.suite._scan_real_network({"adapterId": "/device/1"})["requested"])
        self.assertEqual(calls, [{}])

    def test_bluetooth_connect_requires_same_adapter_and_paired_device(self):
        calls = []
        connected = [False]
        device = FakeObject({}, {"Connect": lambda: (calls.append("connect"), connected.__setitem__(0, True))})
        self.use_bus({"/device/1": device})
        self.suite.os_info = {"id": "ubuntu", "version_id": "24.04"}
        self.suite._probe_bluetooth_capability = lambda *_args: self.capability
        paired = [False]
        self.suite._read_bluetooth_state = lambda _cap: {"adapters": [{"id": "/adapter/1"}], "devices": [{"id": "/device/1", "adapterId": "/adapter/1", "paired": paired[0], "connected": connected[0]}]}
        with self.assertRaises(KeyError):
            self.suite._execute_real_bluetooth_action("bluetooth.connect", {"adapterId": "/other", "deviceId": "/device/1"})
        with self.assertRaises(RuntimeError):
            self.suite._execute_real_bluetooth_action("bluetooth.connect", {"adapterId": "/adapter/1", "deviceId": "/device/1"})
        self.assertEqual(calls, [])
        paired[0] = True
        result = self.suite._execute_real_bluetooth_action("bluetooth.connect", {"adapterId": "/adapter/1", "deviceId": "/device/1"})
        self.assertTrue(result["connected"])
        self.assertEqual(calls, ["connect"])

    def test_bluetooth_scan_only_stops_its_own_session(self):
        calls = []
        class Bus(FakeBus):
            def close(self): calls.append("close")
        obj = FakeObject({}, {"StartDiscovery": lambda: calls.append("start"), "StopDiscovery": lambda: calls.append("stop")})
        bus = Bus({"/adapter/1": obj})
        dbus = types.ModuleType("dbus")
        dbus.SystemBus = lambda **_kwargs: bus
        dbus.Interface = FakeInterface
        mainloop = types.ModuleType("dbus.mainloop")
        glib = types.ModuleType("dbus.mainloop.glib")
        glib.threads_init = lambda: None
        dbus.mainloop = mainloop
        mainloop.glib = glib
        self.suite.os_info = {"id": "ubuntu", "version_id": "24.04"}
        self.suite._probe_bluetooth_capability = lambda *_args: self.capability
        self.suite._read_bluetooth_state = lambda _cap: {"adapters": [{"id": "/adapter/1", "powered": True}], "devices": []}
        with patch.dict(sys.modules, {"dbus": dbus, "dbus.mainloop": mainloop, "dbus.mainloop.glib": glib}):
            self.assertFalse(self.suite._execute_real_bluetooth_scan("bluetooth.scan-stop", {"adapterId": "/adapter/1"})["stopped"])
            self.assertTrue(self.suite._execute_real_bluetooth_scan("bluetooth.scan-start", {"adapterId": "/adapter/1"})["started"])
            self.assertTrue(self.suite._execute_real_bluetooth_scan("bluetooth.scan-start", {"adapterId": "/adapter/1"})["alreadyScanning"])
            self.assertTrue(self.suite._execute_real_bluetooth_scan("bluetooth.scan-stop", {"adapterId": "/adapter/1"})["stopped"])
        self.assertEqual(calls, ["start", "stop", "close"])

    def test_pairing_challenges_validate_once_and_display_is_informational(self):
        events, answers, timers = [], [], []
        pair = helper.BluezPairing(lambda name, payload, operation_id=None: events.append((name, payload, operation_id)), "op", "/adapter/1", "/device/1")
        pair.loop = types.SimpleNamespace(quit=lambda: None)
        pair.glib = types.SimpleNamespace(idle_add=lambda fn: fn(), timeout_add_seconds=lambda _seconds, fn: timers.append(fn))
        pair.dbus = types.SimpleNamespace(UInt32=int)
        pair.rejected = RuntimeError
        pair._challenge("request-passkey", lambda value: answers.append(("reply", value)), lambda err: answers.append(("error", str(err))))
        challenge = events[-1][1]["challengeId"]
        pair.respond(challenge, "accept", "001234")
        self.assertEqual(answers, [("reply", 1234)])
        self.assertNotIn("001234", str(events))
        with self.assertRaises(RuntimeError):
            pair.respond(challenge, "accept", "001234")
        pair._display("display-passkey", "123456", 2)
        self.assertEqual(events[-1][0], "pairing.display")
        self.assertIsNone(pair.pending)
        pair._challenge("confirm-passkey", lambda: answers.append(("reply", None)), lambda err: answers.append(("error", str(err))), "000123")
        timers[-1]()
        self.assertEqual(answers[-1][0], "error")
        pair._finish(False, "PAIR_CANCELLED")
        pair._finish(True, None)
        self.assertEqual(sum(event[0] == "pairing.finished" for event in events), 1)

    def test_pairing_agent_lifecycle_registers_reads_back_and_cleans_up(self):
        calls, events, callbacks = [], [], {}
        device_id, adapter_id = "/org/bluez/hci0/dev_1", "/org/bluez/hci0"
        class Bus(FakeBus):
            def close(self): calls.append("close")
        class AgentObject:
            def __init__(self, _bus, _path): calls.append("export")
            def remove_from_connection(self): calls.append("unexport")
        def method(*_args, **_kwargs):
            return lambda fn: fn
        service = types.ModuleType("dbus.service")
        service.Object, service.method = AgentObject, method
        dbus = types.ModuleType("dbus")
        dbus.ObjectPath, dbus.DBusException, dbus.UInt32, dbus.Interface = str, Exception, int, FakeInterface
        dbus.service = service
        objects = {device_id: {"org.bluez.Device1": {"Adapter": adapter_id, "Paired": False}}}
        root = FakeObject({}, {"GetManagedObjects": lambda: objects})
        manager = FakeObject({}, {"RegisterAgent": lambda *_args: calls.append("register"), "UnregisterAgent": lambda *_args: calls.append("unregister")})
        device = FakeObject({"org.bluez.Device1": {"Paired": True}}, {"Pair": lambda **kwargs: callbacks.update(kwargs)})
        bus = Bus({"/": root, "/org/bluez": manager, device_id: device})
        dbus.SystemBus = lambda **_kwargs: bus
        mainloop = types.ModuleType("dbus.mainloop")
        dbus_glib = types.ModuleType("dbus.mainloop.glib")
        dbus_glib.DBusGMainLoop = lambda: object()
        dbus_glib.threads_init = lambda: None
        class Loop:
            def run(self): callbacks["reply_handler"]()
            def quit(self): calls.append("quit")
        glib = types.SimpleNamespace(MainLoop=Loop, timeout_add_seconds=lambda *_args: None, idle_add=lambda fn: fn())
        gi = types.ModuleType("gi")
        repository = types.ModuleType("gi.repository")
        repository.GLib = glib
        pair = helper.BluezPairing(lambda name, payload, operation_id=None: events.append((name, payload)), "op", adapter_id, device_id)
        modules = {"dbus": dbus, "dbus.service": service, "dbus.mainloop": mainloop,
                   "dbus.mainloop.glib": dbus_glib, "gi": gi, "gi.repository": repository}
        with patch.dict(sys.modules, modules):
            pair.start()
            pair.thread.join(2)
        self.assertFalse(pair.thread.is_alive())
        self.assertEqual([name for name, _payload in events], ["pairing.finished"])
        self.assertTrue(events[0][1]["paired"])
        self.assertEqual(calls, ["export", "register", "quit", "unregister", "unexport", "close"])

    def test_pair_finish_unblocks_cleanup_even_if_stdout_is_closed(self):
        calls = []
        def broken(*_args, **_kwargs):
            raise BrokenPipeError()
        pair = helper.BluezPairing(broken, "op", "adapter", "device")
        pair.loop = types.SimpleNamespace(quit=lambda: calls.append("quit"))
        with self.assertRaises(BrokenPipeError):
            pair._finish(False, "PAIR_CANCELLED")
        self.assertTrue(pair.finished_event.is_set())
        self.assertEqual(calls, ["quit"])

    def test_audio_never_guesses_default_or_node_serial(self):
        nodes = [{"id": 42, "type": "PipeWire:Interface:Node", "info": {"props": {"media.class": "Audio/Sink", "node.name": "speaker"}}}]
        with patch.object(helper.subprocess, "run", return_value=types.SimpleNamespace(stdout=helper.json.dumps(nodes))):
            state = self.suite._read_real_audio_state(1, {"state": "available"})
            self.assertIsNone(state["defaultSink"])
            nodes.insert(0, {"type": "PipeWire:Interface:Metadata", "metadata": [{"key": "default.audio.sink", "value": '{"name":"speaker"}'}]})
            state = self.suite._read_real_audio_state(1, {"state": "available"})
            self.assertIsNone(state["defaultSink"])

    def test_audio_write_requires_same_sink_identity_on_readback(self):
        original = {"id": "42", "serial": "100", "volumePercent": 20, "muted": False}
        changed = {"id": "42", "serial": "101", "volumePercent": 80, "muted": False}
        states = iter([{"defaultSink": original}, {"defaultSink": changed}])
        self.suite.read_state = lambda _section: next(states)
        with patch.object(helper.subprocess, "run"):
            with self.assertRaisesRegex(RuntimeError, "AUDIO_RESULT_UNKNOWN"):
                self.suite._execute_real_audio_action("audio.set-volume", {"sinkId": "42", "sinkSerial": "100", "volumePercent": 80})

    def test_checkpoint_requires_specific_device_timeout_and_confirmed_rollback(self):
        calls = []
        adapter = "/org/freedesktop/NetworkManager/Devices/7"
        checkpoint = "/org/freedesktop/NetworkManager/Checkpoint/8"
        outcomes = [{adapter: 0}]
        manager = types.SimpleNamespace(
            CheckpointCreate=lambda devices, timeout, flags: calls.append((devices, timeout, flags)) or checkpoint,
            CheckpointDestroy=lambda path: calls.append(("destroy", path)),
            CheckpointRollback=lambda path: outcomes[0],
        )
        dbus = types.SimpleNamespace(Array=lambda values, signature: values, ObjectPath=str, UInt32=int)
        checkpoint_api = helper.NetworkCheckpoint(manager, dbus)
        with self.assertRaises(ValueError):
            checkpoint_api.begin("", 120)
        with self.assertRaises(ValueError):
            checkpoint_api.begin(adapter, 0)
        self.assertEqual(calls, [])
        info = checkpoint_api.begin(adapter, 120)
        self.assertEqual(calls[0], ([adapter], 120, 0))
        self.assertEqual(info["checkpointPath"], checkpoint)
        with self.assertRaises(ValueError):
            checkpoint_api.confirm("")
        self.assertEqual(checkpoint_api.rollback(checkpoint, adapter), {adapter: 0})
        outcomes[0] = {adapter: 3}
        with self.assertRaises(RuntimeError):
            checkpoint_api.rollback(checkpoint, adapter)
        outcomes[0] = {"/other": 0}
        with self.assertRaises(RuntimeError):
            checkpoint_api.rollback(checkpoint, adapter)
        checkpoint_api.confirm(checkpoint)
        self.assertEqual(calls[-1], ("destroy", checkpoint))

    def test_prepare_checkpoint_never_changes_unmanaged_device(self):
        calls = []
        adapter = "/org/freedesktop/NetworkManager/Devices/7"
        root = FakeObject({}, {"CheckpointCreate": lambda *args: calls.append(args) or "/org/freedesktop/NetworkManager/Checkpoint/8"})
        checkpoint_path = "/org/freedesktop/NetworkManager/Checkpoint/8"
        created = int(helper.time.clock_gettime(helper.time.CLOCK_BOOTTIME) * 1000)
        self.use_bus({"/org/freedesktop/NetworkManager": root, checkpoint_path: FakeObject({"org.freedesktop.NetworkManager.Checkpoint": {"Devices": [adapter], "Created": created, "RollbackTimeout": 120}})})
        sys.modules["dbus"].Array = lambda values, signature: values
        sys.modules["dbus"].ObjectPath = str
        sys.modules["dbus"].UInt32 = int
        self.suite.os_info = {"id": "ubuntu", "version_id": "24.04"}
        self.suite._probe_network_capability = lambda *_args: self.capability
        managed = [False]
        self.suite._read_network_state = lambda *_args: {"adapters": [{"id": adapter, "managed": managed[0]}], "networks": []}
        with self.assertRaises(RuntimeError):
            self.suite._prepare_real_network_checkpoint({"adapterId": adapter, "rollbackSeconds": 120})
        self.assertEqual(calls, [])
        managed[0] = True
        result = self.suite._prepare_real_network_checkpoint({"adapterId": adapter, "rollbackSeconds": 120})
        self.assertEqual(result["checkpointPath"], "/org/freedesktop/NetworkManager/Checkpoint/8")
        self.assertEqual(result["checkpointBootId"], helper.boot_id())
        self.assertEqual(result["checkpointCreated"], created)
        self.assertEqual(len(calls), 1)

    def test_checkpoint_confirm_checks_owner_device_deadline_and_live_state(self):
        calls = []
        adapter = "/org/freedesktop/NetworkManager/Devices/7"
        path = "/org/freedesktop/NetworkManager/Checkpoint/8"
        profile_uuid = "b7a3cc9a-63d5-44d0-b7b3-63f129b9df36"
        active_path = "/org/freedesktop/NetworkManager/ActiveConnection/1"
        profile_path = "/org/freedesktop/NetworkManager/Settings/1"
        now_boot = int(helper.time.clock_gettime(helper.time.CLOCK_BOOTTIME) * 1000)
        cp = {"Devices": [adapter], "Created": now_boot, "RollbackTimeout": 120}
        self.use_bus({"/org/freedesktop/NetworkManager": FakeObject({}, {"CheckpointDestroy": lambda value: calls.append(value)}),
                      path: FakeObject({"org.freedesktop.NetworkManager.Checkpoint": cp}),
                      adapter: FakeObject({"org.freedesktop.NetworkManager.Device": {"ActiveConnection": active_path}}),
                      active_path: FakeObject({"org.freedesktop.NetworkManager.Connection.Active": {"Connection": profile_path}}),
                      profile_path: FakeObject({}, {"GetSettings": lambda: {"connection": {"uuid": profile_uuid}}, "Update2": lambda *_args: calls.append("save")})})
        sys.modules["dbus"].ObjectPath = str
        sys.modules["dbus"].UInt32 = int
        sys.modules["dbus"].Dictionary = lambda value, signature: value
        self.suite._read_network_state = lambda *_args: {"adapters": [{"id": adapter, "state": "100", "ipAddresses": ["192.0.2.1/24"], "currentNetwork": {"networkId": "/ap/1"}}], "networks": []}
        params = {"checkpointPath": path, "checkpointOwner": ":1.1", "checkpointBootId": helper.boot_id(), "checkpointCreated": now_boot, "adapterId": adapter, "networkId": "/ap/1", "action": "network.connect", "profileUuid": profile_uuid, "remember": True}
        for changed in ({"checkpointBootId": "00000000-0000-0000-0000-000000000000"}, {"checkpointCreated": now_boot + 1}, {"checkpointCreated": None}):
            with self.assertRaises(RuntimeError):
                self.suite._control_real_network_checkpoint("network.confirm", {**params, **changed})
        self.assertEqual(calls, [])
        with self.assertRaises(RuntimeError):
            self.suite._control_real_network_checkpoint("network.confirm", {**params, "checkpointOwner": ":1.999"})
        with self.assertRaises(RuntimeError):
            self.suite._control_real_network_checkpoint("network.confirm", {**params, "networkId": "/ap/other"})
        cp["RollbackTimeout"] = 0
        with self.assertRaises(RuntimeError):
            self.suite._control_real_network_checkpoint("network.confirm", params)
        self.assertEqual(calls, [])
        cp["RollbackTimeout"] = 120
        self.assertTrue(self.suite._control_real_network_checkpoint("network.confirm", params)["confirmed"])
        self.assertEqual(calls, [path, "save"])
        # Checkpoint destruction must remain successful even if persistence
        # subsequently fails; never tell the user to repeat the network switch.
        calls.clear()
        def fail_save(*_args):
            calls.append("save-failed")
            raise RuntimeError("disk/permission failure")
        bus = sys.modules["dbus"].SystemBus()
        bus.objects[profile_path].methods["Update2"] = fail_save
        sys.modules["dbus"].SystemBus = lambda: bus
        result = self.suite._control_real_network_checkpoint("network.confirm", params)
        self.assertTrue(result["confirmed"])
        self.assertFalse(result["remembered"])
        self.assertIn("不要重复切网", result["warning"])
        self.assertEqual(calls, [path, "save-failed"])

    def test_network_apply_requires_checkpoint_and_never_downgrades_enterprise(self):
        calls = []
        adapter = "/org/freedesktop/NetworkManager/Devices/7"
        network = "/org/freedesktop/NetworkManager/AccessPoint/9"
        wireless = FakeObject({"org.freedesktop.NetworkManager.Device": {"Managed": True}}, {"GetAccessPoints": lambda: [network]})
        ap = {"Ssid": b"wifi", "Flags": 1, "WpaFlags": 0, "RsnFlags": 0x200}
        self.use_bus({adapter: wireless, network: FakeObject({"org.freedesktop.NetworkManager.AccessPoint": ap})})
        dbus = sys.modules["dbus"]
        dbus.Boolean = bool
        dbus.ByteArray = bytes
        dbus.ObjectPath = str
        dbus.Dictionary = lambda value, signature: value
        manager = types.SimpleNamespace(AddAndActivateConnection2=lambda *args: calls.append(args))
        self.suite._network_checkpoint_context = lambda _params: (dbus.SystemBus(), ":1.1", manager, adapter, "checkpoint")
        self.suite._read_network_state = lambda *_args: {"adapters": [{"id": adapter, "state": "100", "ipAddresses": ["192.0.2.1/24"], "currentNetwork": {"networkId": network, "ssidDisplay": "wifi"}}], "networks": []}
        params = {"action": "network.connect", "networkId": network, "password": "secret123", "remember": False, "checkpointExpiresAt": 5, "profileUuid": "b7a3cc9a-63d5-44d0-b7b3-63f129b9df36"}
        with self.assertRaises(ValueError):
            self.suite._apply_real_network_connection(params)
        self.assertEqual(calls, [])
        ap["RsnFlags"] = 0
        ap["WpaFlags"] = 0x100
        with self.assertRaises(ValueError):
            self.suite._apply_real_network_connection(params)
        self.assertEqual(calls, [])
        ap["WpaFlags"] = 0
        ap["RsnFlags"] = 0x100
        result = self.suite._apply_real_network_connection(params)
        self.assertTrue(result["awaitingConfirmation"])
        self.assertEqual(calls[0][3], {"persist": "volatile"})
        self.assertNotIn("secret123", str(result))

    def test_disconnect_is_pending_until_explicit_checkpoint_confirmation(self):
        calls = []
        adapter = "/org/freedesktop/NetworkManager/Devices/7"
        device = FakeObject({"org.freedesktop.NetworkManager.Device": {"Managed": True}}, {"Disconnect": lambda: calls.append("disconnect")})
        self.use_bus({adapter: device})
        bus = sys.modules["dbus"].SystemBus()
        self.suite._network_checkpoint_context = lambda _params: (bus, ":1.1", None, adapter, "checkpoint")
        self.suite._read_network_state = lambda *_args: {"adapters": [{"id": adapter, "state": "30", "currentNetwork": None}], "networks": []}
        result = self.suite._apply_real_network_connection({"action": "network.disconnect", "checkpointExpiresAt": 5})
        self.assertTrue(result["awaitingConfirmation"])
        self.assertEqual(calls, ["disconnect"])

    def test_pairing_cancel_timeout_and_service_loss_finish_once(self):
        for mode in ("timeout", "service-loss", "cancel"):
            events, errors, timers = [], [], []
            pair = helper.BluezPairing(lambda name, payload, operation_id=None: events.append((name, payload)), "op", "/adapter", "/device")
            pair.loop = types.SimpleNamespace(quit=lambda: None)
            pair.glib = types.SimpleNamespace(idle_add=lambda fn: fn(), timeout_add_seconds=lambda _seconds, fn: timers.append(fn))
            pair.rejected = RuntimeError
            pair.device_props = types.SimpleNamespace(Get=lambda *_args: False)
            pair.device = types.SimpleNamespace(CancelPairing=lambda **kwargs: kwargs["reply_handler"]())
            pair._challenge("request-pin-code", lambda value: None, lambda error: errors.append(str(error)))
            challenge = pair.pending[0]
            if mode == "timeout":
                pair._expire_challenge(challenge)
            elif mode == "cancel":
                pair.cancel()
            else:
                pair._finish(False, "PAIR_RESULT_UNKNOWN")
                pair._clear_challenge()  # _run's finally unregisters and clears.
            pair._finish(True, None)
            self.assertTrue(pair.finished_event.is_set())
            self.assertFalse(pair.outcome["paired"])
            self.assertIsNone(pair.pending)
            self.assertEqual(len(errors), 1)
            self.assertEqual(len([event for event in events if event[0] == "pairing.finished"]), 1)
            with self.assertRaises(RuntimeError):
                pair.respond(challenge, "accept", "1234")


if __name__ == "__main__":
    unittest.main()
