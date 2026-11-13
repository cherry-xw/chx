#!/usr/bin/python3
"""
Chery SSH Desktop Helper for Headless Ubuntu 24.04 LTS.
Communicates exclusively over stdio UTF-8 JSON Lines (no banner, max 256KiB per line).
Diagnostics go to stderr without sensitive secrets.
"""

import json
import os
import platform
import re
import subprocess
import sys
import threading
import time
import uuid
import xml.etree.ElementTree as ET

PROTOCOL_VERSION = 1
HELPER_VERSION = "1.0.0"
MAX_LINE_BYTES = 262144
OUTPUT_LOCK = threading.Lock()

ALLOWED_ACTIONS = {
    "hello",
    "capabilities.read",
    "state.read",
    "operation.cancel",
    "operation.reconcile",
    "network.confirm",
    "challenge.respond",
    "network.scan",
    "network.prepare",
    "network.apply",
    "network.rollback",
    "network.connect",
    "network.set-enabled",
    "network.disconnect",
    "bluetooth.scan-start",
    "bluetooth.scan-stop",
    "bluetooth.set-enabled",
    "bluetooth.pair",
    "bluetooth.connect",
    "bluetooth.disconnect",
    "audio.set-volume",
    "audio.set-mute",
}


def now_ms():
    return int(time.time() * 1000)


def boot_id():
    with open('/proc/sys/kernel/random/boot_id', encoding='ascii') as source:
        value = source.read().strip()
    if not re.fullmatch(r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}', value):
        raise RuntimeError('BOOT_ID_UNAVAILABLE')
    return value


def read_os_release():
    info = {"id": "linux", "version_id": "", "pretty_name": "Linux"}
    path = "/etc/os-release"
    if not os.path.exists(path):
        return info
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                v = v.strip().strip('"').strip("'")
                if k == "ID":
                    info["id"] = v.lower()
                elif k == "VERSION_ID":
                    info["version_id"] = v
                elif k == "PRETTY_NAME":
                    info["pretty_name"] = v
    except Exception:
        pass
    return info


class NetworkCheckpoint:
    """Small fail-closed wrapper around NM-owned rollback checkpoints.

    This primitive does not perform a network mutation. Callers must first
    persist the returned identity on the desktop server before changing the
    network; until that integration exists no real network change uses it.
    """

    _PATH = re.compile(r"^/org/freedesktop/NetworkManager/Checkpoint/[0-9]+$")

    def __init__(self, manager, dbus_module):
        self.manager = manager
        self.dbus = dbus_module

    @classmethod
    def _checkpoint_path(cls, path):
        if not isinstance(path, str) or not cls._PATH.fullmatch(path):
            raise ValueError("INVALID_CHECKPOINT")
        return path

    def begin(self, adapter_id, timeout_seconds):
        if not isinstance(adapter_id, str) or not re.fullmatch(r"/org/freedesktop/NetworkManager/Devices/[0-9]+", adapter_id):
            raise ValueError("INVALID_INPUT")
        if not isinstance(timeout_seconds, int) or isinstance(timeout_seconds, bool) or not 15 <= timeout_seconds <= 600:
            raise ValueError("INVALID_INPUT")
        # Empty device arrays mean all devices to NM and are forbidden here.
        started_at = now_ms()
        path = self.manager.CheckpointCreate(
            self.dbus.Array([self.dbus.ObjectPath(adapter_id)], signature="o"),
            self.dbus.UInt32(timeout_seconds), self.dbus.UInt32(0)
        )
        return {"checkpointPath": self._checkpoint_path(str(path)),
                "checkpointExpiresAt": started_at + timeout_seconds * 1000}

    def confirm(self, path):
        # In NM an empty path can destroy every pending checkpoint. Never allow it.
        self.manager.CheckpointDestroy(self.dbus.ObjectPath(self._checkpoint_path(path)))

    def rollback(self, path, adapter_id):
        result = self.manager.CheckpointRollback(self.dbus.ObjectPath(self._checkpoint_path(path)))
        outcomes = {str(device): int(status) for device, status in result.items()}
        if adapter_id not in outcomes or any(status != 0 for status in outcomes.values()):
            raise RuntimeError("CHECKPOINT_ROLLBACK_UNCONFIRMED")
        return outcomes


class BluezPairing:
    """Per-operation BlueZ agent with a private bus and asynchronous replies."""

    def __init__(self, emit_event, operation_id, adapter_id, device_id):
        self.emit_event = emit_event
        self.operation_id = operation_id
        self.adapter_id = adapter_id
        self.device_id = device_id
        self.ready = threading.Event()
        self.start_error = None
        self.loop = None
        self.pending = None
        self.finished = False
        self.finished_event = threading.Event()
        self.outcome = None
        self.cancelled = False
        self.sources = []
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        from dbus.mainloop.glib import threads_init  # type: ignore
        threads_init()
        self.thread.start()
        if not self.ready.wait(8):
            self.cancelled = True
            if self.ready.is_set():
                self.cancel()
            raise RuntimeError("PAIR_START_UNCONFIRMED")
        if self.start_error:
            raise RuntimeError("PAIR_START_FAILED")

    def _run(self):
        bus = None
        agent = None
        manager = None
        registered = False
        try:
            import dbus  # type: ignore
            import dbus.service  # type: ignore
            from dbus.mainloop.glib import DBusGMainLoop  # type: ignore
            from gi.repository import GLib  # type: ignore

            class Rejected(dbus.DBusException):
                _dbus_error_name = "org.bluez.Error.Rejected"

            pair = self
            self.glib = GLib
            self.dbus = dbus
            self.rejected = Rejected
            self.loop = GLib.MainLoop()
            bus = dbus.SystemBus(private=True, mainloop=DBusGMainLoop())
            owner = str(bus.get_name_owner("org.bluez"))
            objects = dbus.Interface(bus.get_object(owner, "/"), "org.freedesktop.DBus.ObjectManager").GetManagedObjects()
            info = objects.get(dbus.ObjectPath(self.device_id), {}).get("org.bluez.Device1", {})
            if str(info.get("Adapter", "")) != self.adapter_id or bool(info.get("Paired", False)):
                raise RuntimeError("DEVICE_CHANGED")
            device = dbus.Interface(bus.get_object(owner, self.device_id), "org.bluez.Device1")
            self.device = device
            props = dbus.Interface(bus.get_object(owner, self.device_id), "org.freedesktop.DBus.Properties")
            self.device_props = props
            if hasattr(bus, "add_signal_receiver"):
                bus.add_signal_receiver(lambda name, old, new: self._finish(False, "PAIR_RESULT_UNKNOWN")
                                        if str(name) == "org.bluez" and str(new) != owner else None,
                                        signal_name="NameOwnerChanged", dbus_interface="org.freedesktop.DBus",
                                        path="/org/freedesktop/DBus", arg0="org.bluez")

            class Agent(dbus.service.Object):
                def check(self, path):
                    if str(path) != pair.device_id:
                        raise Rejected("device mismatch")

                @dbus.service.method("org.bluez.Agent1", in_signature="", out_signature="")
                def Release(self):
                    pair._finish(False, "AGENT_RELEASED")

                @dbus.service.method("org.bluez.Agent1", in_signature="o", out_signature="s", async_callbacks=("reply", "error"))
                def RequestPinCode(self, path, reply, error):
                    self.check(path); pair._challenge("request-pin-code", reply, error)

                @dbus.service.method("org.bluez.Agent1", in_signature="o", out_signature="u", async_callbacks=("reply", "error"))
                def RequestPasskey(self, path, reply, error):
                    self.check(path); pair._challenge("request-passkey", reply, error)

                @dbus.service.method("org.bluez.Agent1", in_signature="ou", out_signature="", async_callbacks=("reply", "error"))
                def RequestConfirmation(self, path, value, reply, error):
                    self.check(path); pair._challenge("confirm-passkey", reply, error, f"{int(value):06d}")

                @dbus.service.method("org.bluez.Agent1", in_signature="o", out_signature="", async_callbacks=("reply", "error"))
                def RequestAuthorization(self, path, reply, error):
                    self.check(path); pair._challenge("request-authorization", reply, error)

                @dbus.service.method("org.bluez.Agent1", in_signature="os", out_signature="", async_callbacks=("reply", "error"))
                def AuthorizeService(self, path, service, reply, error):
                    self.check(path); pair._challenge("authorize-service", reply, error, service_uuid=str(service))

                @dbus.service.method("org.bluez.Agent1", in_signature="os", out_signature="")
                def DisplayPinCode(self, path, value):
                    self.check(path); pair._display("display-pin-code", str(value))

                @dbus.service.method("org.bluez.Agent1", in_signature="ouq", out_signature="")
                def DisplayPasskey(self, path, value, entered):
                    self.check(path); pair._display("display-passkey", f"{int(value):06d}", int(entered))

                @dbus.service.method("org.bluez.Agent1", in_signature="", out_signature="")
                def Cancel(self):
                    pair._clear_challenge()
                    pair.emit_event("pairing.display", {"deviceId": pair.device_id, "closed": True}, operation_id=pair.operation_id)
                    pair._finish_after_readback("PAIR_CANCELLED")

            agent_path = "/org/chery/Desktop/Agent"
            agent = Agent(bus, agent_path)
            manager = dbus.Interface(bus.get_object(owner, "/org/bluez"), "org.bluez.AgentManager1")
            manager.RegisterAgent(dbus.ObjectPath(agent_path), "KeyboardDisplay")
            registered = True
            if self.cancelled:
                raise RuntimeError("PAIR_START_UNCONFIRMED")

            def completed():
                try:
                    paired = bool(props.Get("org.bluez.Device1", "Paired"))
                    self._finish(paired, None if paired else "PAIR_NOT_CONFIRMED")
                except Exception:
                    self._finish(False, "PAIR_RESULT_UNKNOWN")

            def failed(_error):
                self._finish_after_readback("PAIR_CANCELLED" if self.cancelled else "PAIRING_FAILED")

            device.Pair(reply_handler=completed, error_handler=failed, timeout=120)
            self.sources.append(GLib.timeout_add_seconds(120, lambda: (self.cancel(), False)[1]))
            self.ready.set()
            if self.cancelled:
                self.cancel()
            if not self.finished:
                self.loop.run()
        except Exception as exc:
            if not self.ready.is_set():
                self.start_error = exc
                self.ready.set()
            else:
                self._finish(False, "PAIR_RESULT_UNKNOWN")
        finally:
            if hasattr(self, "glib") and hasattr(self.glib, "source_remove"):
                for source in self.sources:
                    if source:
                        try: self.glib.source_remove(source)
                        except Exception: pass
            self.sources.clear()
            if self.pending:
                self._clear_challenge()
            if manager and registered:
                try: manager.UnregisterAgent(agent_path)
                except Exception: pass
            if agent:
                try: agent.remove_from_connection()
                except Exception: pass
            if bus:
                try: bus.close()
                except Exception: pass
            if self.start_error:
                self.finished = True
                self.outcome = {"paired": False, "errorCode": "PAIR_START_FAILED"}
                self.finished_event.set()

    def _challenge(self, kind, reply, error, display_value=None, service_uuid=None):
        if self.finished or self.pending:
            error(self.rejected("challenge busy")); return
        challenge_id = "chl_" + uuid.uuid4().hex
        self.pending = (challenge_id, kind, reply, error)
        payload = {"challengeId": challenge_id, "kind": kind, "deviceId": self.device_id,
                   "displayValue": display_value, "serviceUuid": service_uuid, "expiresAt": now_ms() + 60000}
        self.emit_event("challenge", payload, operation_id=self.operation_id)
        self.sources.append(self.glib.timeout_add_seconds(60, lambda: self._expire_challenge(challenge_id)))

    def _display(self, kind, value, entered=None):
        if self.finished:
            return
        self.emit_event("pairing.display", {"kind": kind, "deviceId": self.device_id, "displayValue": value,
                        "entered": entered}, operation_id=self.operation_id)

    def _clear_challenge(self):
        pending, self.pending = self.pending, None
        if pending:
            try: pending[3](self.rejected("cancelled"))
            except Exception: pass

    def _expire_challenge(self, challenge_id):
        if self.pending and self.pending[0] == challenge_id:
            self._clear_challenge()
            self.cancel()
        return False

    def respond(self, challenge_id, decision, value):
        done = threading.Event()
        outcome = []
        def apply():
            pending = self.pending
            if not pending or pending[0] != challenge_id:
                outcome.append(False)
            else:
                self.pending = None
                _, kind, reply, error = pending
                try:
                    if decision != "accept": error(self.rejected("rejected"))
                    elif kind == "request-pin-code" and isinstance(value, str) and re.fullmatch(r"[\x20-\x7e]{1,16}", value): reply(value)
                    elif kind == "request-passkey" and isinstance(value, str) and re.fullmatch(r"\d{1,6}", value): reply(self.dbus.UInt32(int(value)))
                    elif kind not in ("request-pin-code", "request-passkey"): reply()
                    else: error(self.rejected("invalid input")); outcome.append(False)
                    if not outcome: outcome.append(True)
                except Exception: outcome.append(False)
            done.set()
            return False
        if not self.loop or self.finished:
            raise RuntimeError("CHALLENGE_EXPIRED")
        self.glib.idle_add(apply)
        if not done.wait(5) or not outcome or not outcome[0]:
            raise RuntimeError("CHALLENGE_EXPIRED")
        return {"accepted": decision == "accept"}

    def cancel(self):
        if self.cancelled and self.finished:
            return
        self.cancelled = True
        if self.loop and not self.finished:
            def stop():
                self._clear_challenge()
                try:
                    self.device.CancelPairing(reply_handler=lambda: self._finish_after_readback("PAIR_CANCELLED"),
                                              error_handler=lambda _e: self._finish(False, "PAIR_RESULT_UNKNOWN"), timeout=5)
                except Exception:
                    self._finish(False, "PAIR_RESULT_UNKNOWN")
                return False
            self.glib.idle_add(stop)
            self.sources.append(self.glib.timeout_add_seconds(6, lambda: (self._finish(False, "PAIR_RESULT_UNKNOWN"), False)[1]))

    def _finish_after_readback(self, error_code):
        try:
            paired = bool(self.device_props.Get("org.bluez.Device1", "Paired"))
            self._finish(paired, None if paired else error_code)
        except Exception:
            self._finish(False, "PAIR_RESULT_UNKNOWN")

    def _finish(self, paired, error_code):
        if self.finished:
            return
        self.finished = True
        self.outcome = {"paired": paired, "errorCode": error_code}
        try:
            self.emit_event("pairing.finished", {"paired": paired, "deviceId": self.device_id, "errorCode": error_code}, operation_id=self.operation_id)
        finally:
            self.finished_event.set()
            if self.loop:
                self.loop.quit()


class SystemProviderSuite:
    """
    Production & read-only probing suite for headless Ubuntu 24:
    - NetworkManager over D-Bus / nmcli read-only fallback
    - BlueZ over D-Bus
    - PipeWire / WirePlumber via pw-dump + wpctl on user runtime socket
    Also supports deterministic mock injection via CHERY_HELPER_MOCK_STATE for automated contract tests.
    """

    def __init__(self, emit_event_fn):
        self.emit_event = emit_event_fn
        self.seq = 0
        self.os_info = read_os_release()
        self.uid = os.getuid() if hasattr(os, "getuid") else 1000
        self.arch = platform.machine()
        self.mock_mode = os.environ.get("CHERY_HELPER_MOCK", "") == "1"
        self.checkpoints = {}
        self.pending_challenges = {}
        self.active_pair = None
        self.discovery_sessions = {}
        self.discovery_lock = threading.RLock()
        self._previous_cpu_sample = None
        if not self.mock_mode:
            try:
                self._previous_cpu_sample = self._sample_cpu_counters()
            except Exception:
                self._previous_cpu_sample = None
        self._init_mock_state()

    def _sample_cpu_counters(self):
        with open("/proc/stat", "r", encoding="utf-8") as f:
            fields = f.readline().split()
        if fields[0] != "cpu" or len(fields) < 5:
            raise ValueError("invalid aggregate CPU sample")
        counters = [int(value) for value in fields[1:9]]
        return (sum(counters), counters[3] + (counters[4] if len(counters) > 4 else 0))

    def _init_mock_state(self):
        self.mock_network = {
            "adapters": [
                {
                    "id": "wlan0",
                    "name": "wlan0",
                    "provider": "NetworkManager",
                    "enabled": True,
                    "hardwareBlocked": False,
                    "state": "connected",
                    "currentNetwork": {
                        "networkId": "net_office_5g",
                        "ssidDisplay": "Chery-Lab-5G",
                        "security": "wpa2-psk",
                        "signal": 84,
                        "bssid": "00:11:22:33:44:55",
                        "connected": True,
                    },
                    "ipAddresses": ["192.168.1.42/24"],
                    "checkpointSupport": True,
                }
            ],
            "networks": [
                {
                    "networkId": "net_office_5g",
                    "ssidDisplay": "Chery-Lab-5G",
                    "security": "wpa2-psk",
                    "signal": 84,
                    "bssid": "00:11:22:33:44:55",
                    "connected": True,
                },
                {
                    "networkId": "net_guest_open",
                    "ssidDisplay": "Ubuntu-Test-AP",
                    "security": "open",
                    "signal": 72,
                    "bssid": "00:11:22:33:44:66",
                    "connected": False,
                },
            ],
        }
        self.mock_bluetooth = {
            "adapters": [
                {
                    "id": "hci0",
                    "name": "BlueZ hci0",
                    "address": "AA:BB:CC:DD:EE:01",
                    "powered": True,
                    "hardwareBlocked": False,
                    "discovering": False,
                }
            ],
            "devices": [
                {
                    "id": "dev_speaker_01",
                    "address": "11:22:33:44:55:66",
                    "name": "Studio Monitor BT",
                    "paired": False,
                    "connected": False,
                    "audioCapable": True,
                }
            ],
        }
        self.mock_audio = {
            "defaultSink": {
                "id": "42",
                "serial": "sink_serial_42",
                "name": "Built-in Audio Stereo",
                "volumePercent": 65,
                "muted": False,
            }
        }

    def next_seq(self):
        self.seq += 1
        return self.seq

    def shutdown(self):
        pair = self.active_pair
        if pair and not pair.finished:
            pair.cancel()
            pair.finished_event.wait(6)
        with self.discovery_lock:
            adapters = list(self.discovery_sessions)
        for adapter_id in adapters:
            try: self._stop_bluetooth_scan(adapter_id)
            except Exception: pass

    def probe_capabilities(self):
        now = now_ms()
        if self.mock_mode:
            return [
                {
                    "id": "system.helper",
                    "provider": "chery-desktop-helper",
                    "state": "available",
                    "readable": True,
                    "writable": True,
                    "reasonCode": None,
                    "providerVersion": HELPER_VERSION,
                    "details": {"os": self.os_info["id"], "versionId": self.os_info["version_id"]},
                    "observedAt": now,
                },
                {
                    "id": "network",
                    "provider": "NetworkManager",
                    "state": "available",
                    "readable": True,
                    "writable": True,
                    "reasonCode": None,
                    "providerVersion": "1.46.0",
                    "details": {"checkpointSupported": True},
                    "observedAt": now,
                },
                {
                    "id": "bluetooth",
                    "provider": "BlueZ",
                    "state": "available",
                    "readable": True,
                    "writable": True,
                    "reasonCode": None,
                    "providerVersion": "5.72",
                    "details": {"agentCapability": "KeyboardDisplay"},
                    "observedAt": now,
                },
                {
                    "id": "audio",
                    "provider": "PipeWire/WirePlumber",
                    "state": "available",
                    "readable": True,
                    "writable": True,
                    "reasonCode": None,
                    "providerVersion": "1.0.5",
                    "details": {"runtimeDir": f"/run/user/{self.uid}"},
                    "observedAt": now,
                },
            ]

        is_ubuntu_24 = (
            self.os_info["id"] == "ubuntu"
            and self.os_info["version_id"].startswith("24.")
        )
        helper_cap = {
            "id": "system.helper",
            "provider": "chery-desktop-helper",
            "state": "available" if is_ubuntu_24 else "unsupported-version",
            "readable": True,
            "writable": is_ubuntu_24,
            "reasonCode": None if is_ubuntu_24 else "UNSUPPORTED_OS_VERSION",
            "providerVersion": HELPER_VERSION,
            "details": {
                "os": self.os_info["id"],
                "versionId": self.os_info["version_id"],
                "arch": self.arch,
                "uid": self.uid,
            },
            "observedAt": now,
        }

        net_cap = self._probe_network_capability(now, is_ubuntu_24)
        bt_cap = self._probe_bluetooth_capability(now, is_ubuntu_24)
        audio_cap = self._probe_audio_capability(now, is_ubuntu_24)
        return [helper_cap, net_cap, bt_cap, audio_cap]

    def _probe_network_capability(self, now, is_ubuntu_24):
        if not is_ubuntu_24:
            return {
                "id": "network",
                "provider": "NetworkManager",
                "state": "unsupported-version",
                "readable": False,
                "writable": False,
                "reasonCode": "UNSUPPORTED_OS_VERSION",
                "providerVersion": None,
                "details": None,
                "observedAt": now,
            }
        try:
            import dbus  # type: ignore

            bus = dbus.SystemBus()
            names = bus.list_names()
            if "org.freedesktop.NetworkManager" not in names:
                return {
                    "id": "network",
                    "provider": "NetworkManager",
                    "state": "service-unavailable",
                    "readable": False,
                    "writable": False,
                    "reasonCode": "NM_NOT_RUNNING",
                    "providerVersion": None,
                    "details": None,
                    "observedAt": now,
                }
            nm_obj = bus.get_object(bus.get_name_owner("org.freedesktop.NetworkManager"), "/org/freedesktop/NetworkManager")
            props = dbus.Interface(nm_obj, "org.freedesktop.DBus.Properties")
            version = str(props.Get("org.freedesktop.NetworkManager", "Version"))
            # Read-only API/permission discovery. Never create a test checkpoint
            # or ask polkit to elevate during a probe.
            supported = False
            permitted = False
            try:
                xml = dbus.Interface(nm_obj, "org.freedesktop.DBus.Introspectable").Introspect()
                interface = ET.fromstring(str(xml)).find("./interface[@name='org.freedesktop.NetworkManager']")
                methods = {method.get("name") for method in interface.findall("method")} if interface is not None else set()
                supported = {"CheckpointCreate", "CheckpointRollback", "CheckpointDestroy", "AddAndActivateConnection2"}.issubset(methods) and hasattr(time, "CLOCK_BOOTTIME")
                permissions = dbus.Interface(nm_obj, "org.freedesktop.NetworkManager").GetPermissions()
                permitted = all(str(permissions.get(key)) == "yes" for key in (
                    "org.freedesktop.NetworkManager.checkpoint-rollback", "org.freedesktop.NetworkManager.network-control",
                    "org.freedesktop.NetworkManager.settings.modify.system"))
            except Exception:
                pass
            return {
                "id": "network",
                "provider": "NetworkManager",
                "state": "available" if supported and permitted else "permission-denied" if supported else "unsupported-version",
                "readable": True,
                "writable": supported and permitted,
                "reasonCode": None if supported and permitted else "PERMISSION_DENIED" if supported else "CHECKPOINT_UNAVAILABLE",
                "providerVersion": version,
                "details": {"checkpointSupported": supported, "checkpointTransactionVersion": 1 if supported and permitted else None,
                            "networkSwitchTransactionVersion": None, "wirelessSwitchReason": "INDEPENDENT_ROLLBACK_REQUIRED"},
                "observedAt": now,
            }
        except ImportError:
            return {
                "id": "network",
                "provider": "NetworkManager",
                "state": "missing-dependency",
                "readable": False,
                "writable": False,
                "reasonCode": "PYTHON3_DBUS_MISSING",
                "providerVersion": None,
                "details": None,
                "observedAt": now,
            }
        except Exception as e:
            return {
                "id": "network",
                "provider": "NetworkManager",
                "state": "service-unavailable",
                "readable": False,
                "writable": False,
                "reasonCode": "NM_DBUS_ERROR",
                "providerVersion": None,
                "details": {"message": str(e)},
                "observedAt": now,
            }

    def _probe_bluetooth_capability(self, now, is_ubuntu_24):
        if not is_ubuntu_24:
            return {
                "id": "bluetooth",
                "provider": "BlueZ",
                "state": "unsupported-version",
                "readable": False,
                "writable": False,
                "reasonCode": "UNSUPPORTED_OS_VERSION",
                "providerVersion": None,
                "details": None,
                "observedAt": now,
            }
        try:
            import dbus  # type: ignore

            bus = dbus.SystemBus()
            names = bus.list_names()
            if "org.bluez" not in names:
                return {
                    "id": "bluetooth",
                    "provider": "BlueZ",
                    "state": "service-unavailable",
                    "readable": False,
                    "writable": False,
                    "reasonCode": "BLUEZ_NOT_RUNNING",
                    "providerVersion": None,
                    "details": None,
                    "observedAt": now,
                }
            try:
                import dbus.service  # type: ignore
                from dbus.mainloop.glib import DBusGMainLoop  # type: ignore
                from gi.repository import GLib  # type: ignore
                pairing_available = bool(DBusGMainLoop and GLib)
            except ImportError:
                pairing_available = False
            return {
                "id": "bluetooth",
                "provider": "BlueZ",
                "state": "available" if pairing_available else "unsupported-provider",
                "readable": True,
                "writable": pairing_available,
                "reasonCode": None if pairing_available else "PYTHON3_GI_MISSING",
                "providerVersion": None,
                "details": {"discoverySupported": True, "pairSupported": pairing_available,
                            "powerControlSupported": True, "pairedDeviceActionsSupported": True},
                "observedAt": now,
            }
        except ImportError:
            return {
                "id": "bluetooth",
                "provider": "BlueZ",
                "state": "missing-dependency",
                "readable": False,
                "writable": False,
                "reasonCode": "PYTHON3_DBUS_MISSING",
                "providerVersion": None,
                "details": None,
                "observedAt": now,
            }
        except Exception as e:
            return {
                "id": "bluetooth",
                "provider": "BlueZ",
                "state": "service-unavailable",
                "readable": False,
                "writable": False,
                "reasonCode": "BLUEZ_DBUS_ERROR",
                "providerVersion": None,
                "details": {"message": str(e)},
                "observedAt": now,
            }

    def _probe_audio_capability(self, now, is_ubuntu_24):
        runtime_dir = f"/run/user/{self.uid}"
        pw_socket = os.path.join(runtime_dir, "pipewire-0")
        if not os.path.isdir(runtime_dir) or not os.path.exists(pw_socket):
            return {
                "id": "audio",
                "provider": "PipeWire/WirePlumber",
                "state": "service-unavailable",
                "readable": False,
                "writable": False,
                "reasonCode": "PIPEWIRE_SOCKET_MISSING",
                "providerVersion": None,
                "details": {"expectedSocket": pw_socket},
                "observedAt": now,
            }
        try:
            env = dict(os.environ, XDG_RUNTIME_DIR=runtime_dir, LC_ALL="C")
            proc = subprocess.run(
                ["wpctl", "--version"],
                env=env,
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if proc.returncode != 0:
                return {
                    "id": "audio",
                    "provider": "PipeWire/WirePlumber",
                    "state": "missing-dependency",
                    "readable": False,
                    "writable": False,
                    "reasonCode": "WPCTL_UNAVAILABLE",
                    "providerVersion": None,
                    "details": None,
                    "observedAt": now,
                }
            version_line = (proc.stdout or "").splitlines()[0] if proc.stdout else "wpctl"
            return {
                "id": "audio",
                "provider": "PipeWire/WirePlumber",
                "state": "available" if is_ubuntu_24 else "unsupported-version",
                "readable": True,
                "writable": is_ubuntu_24,
                "reasonCode": None if is_ubuntu_24 else "UNSUPPORTED_OS_VERSION",
                "providerVersion": version_line.strip(),
                "details": {"runtimeDir": runtime_dir},
                "observedAt": now,
            }
        except FileNotFoundError:
            return {
                "id": "audio",
                "provider": "PipeWire/WirePlumber",
                "state": "missing-dependency",
                "readable": False,
                "writable": False,
                "reasonCode": "WPCTL_NOT_INSTALLED",
                "providerVersion": None,
                "details": None,
                "observedAt": now,
            }
        except Exception as e:
            return {
                "id": "audio",
                "provider": "PipeWire/WirePlumber",
                "state": "service-unavailable",
                "readable": False,
                "writable": False,
                "reasonCode": "AUDIO_PROBE_FAILED",
                "providerVersion": None,
                "details": {"message": str(e)},
                "observedAt": now,
            }

    def _read_host_metrics(self):
        if self.mock_mode:
            total_b = 17179869184
            avail_b = 11811160064
            used_b = total_b - avail_b
            return {
                "hostname": "ubuntu24-headless",
                "kernel": "6.8.0-45-generic",
                "uptimeSeconds": 86420,
                "loadAvg": [0.24, 0.18, 0.12],
                "cpuPercent": 16,
                "memory": {
                    "totalBytes": str(total_b),
                    "availableBytes": str(avail_b),
                    "usedBytes": str(used_b),
                    "usedPercent": 31,
                },
            }

        hostname = platform.node() or None
        kernel = platform.release() or None
        uptime_seconds = None
        try:
            with open("/proc/uptime", "r", encoding="utf-8") as f:
                uptime_seconds = int(float(f.read().split()[0]))
        except Exception:
            pass

        load_avg = None
        try:
            if hasattr(os, "getloadavg"):
                la = os.getloadavg()
                load_avg = [round(la[0], 2), round(la[1], 2), round(la[2], 2)]
        except Exception:
            pass

        # /proc/stat counters are cumulative; utilization requires two samples.
        cpu_percent = None
        try:
            total, idle = self._sample_cpu_counters()
            previous = self._previous_cpu_sample
            self._previous_cpu_sample = (total, idle)
            if previous is not None:
                delta_total = total - previous[0]
                delta_idle = idle - previous[1]
                if delta_total > 0 and 0 <= delta_idle <= delta_total:
                    cpu_percent = round(100 * (delta_total - delta_idle) / delta_total)
        except (OSError, ValueError, IndexError):
            self._previous_cpu_sample = None

        total_bytes = None
        avail_bytes = None
        try:
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("MemTotal:"):
                        total_bytes = int(line.split()[1]) * 1024
                    elif line.startswith("MemAvailable:"):
                        avail_bytes = int(line.split()[1]) * 1024
        except Exception:
            pass

        memory = None
        if total_bytes is not None and avail_bytes is not None and total_bytes > 0:
            used_bytes = max(0, total_bytes - avail_bytes)
            memory = {
                "totalBytes": str(total_bytes),
                "availableBytes": str(avail_bytes),
                "usedBytes": str(used_bytes),
                "usedPercent": round(used_bytes / total_bytes * 100),
            }

        return {
            "hostname": hostname,
            "kernel": kernel,
            "uptimeSeconds": uptime_seconds,
            "loadAvg": load_avg,
            "cpuPercent": cpu_percent,
            "memory": memory,
        }

    def read_state(self, section):
        now = now_ms()
        caps = {c["id"]: c for c in self.probe_capabilities()}
        if section == "environment" or section == "overview":
            metrics = self._read_host_metrics()
            return {
                "section": "environment",
                "observedAt": now,
                "os": self.os_info["id"],
                "versionId": self.os_info["version_id"],
                "prettyName": self.os_info["pretty_name"],
                "arch": self.arch,
                "uid": self.uid,
                "helperVersion": HELPER_VERSION,
                "protocolVersion": PROTOCOL_VERSION,
                "hostname": metrics["hostname"],
                "kernel": metrics["kernel"],
                "uptimeSeconds": metrics["uptimeSeconds"],
                "loadAvg": metrics["loadAvg"],
                "cpuPercent": metrics["cpuPercent"],
                "memory": metrics["memory"],
                "capabilities": list(caps.values()),
            }
        if section == "network":
            state = self.mock_network if self.mock_mode else self._read_network_state(caps.get("network"))
            return {
                "section": "network",
                "observedAt": now,
                "capability": caps.get("network"),
                "adapters": state["adapters"],
                "networks": state["networks"],
            }
        if section == "bluetooth":
            state = self.mock_bluetooth if self.mock_mode else self._read_bluetooth_state(caps.get("bluetooth"))
            return {
                "section": "bluetooth",
                "observedAt": now,
                "capability": caps.get("bluetooth"),
                "adapters": state["adapters"],
                "devices": state["devices"],
            }
        if section == "audio":
            if self.mock_mode:
                return {
                    "section": "audio",
                    "observedAt": now,
                    "capability": caps.get("audio"),
                    "defaultSink": self.mock_audio["defaultSink"],
                }
            return self._read_real_audio_state(now, caps.get("audio"))
        raise ValueError(f"Unknown state section: {section}")

    def _read_network_state(self, capability, bus=None, owner=None):
        if not capability or not capability.get("readable"):
            return {"adapters": [], "networks": []}
        import dbus  # type: ignore

        bus = bus or dbus.SystemBus()
        # Address the current unique owner so a disappeared service is never auto-started.
        owner = owner or bus.get_name_owner("org.freedesktop.NetworkManager")
        root = bus.get_object(owner, "/org/freedesktop/NetworkManager")
        nm = dbus.Interface(root, "org.freedesktop.NetworkManager")
        root_props = dbus.Interface(root, "org.freedesktop.DBus.Properties")
        values = root_props.GetAll("org.freedesktop.NetworkManager")
        result = {"adapters": [], "networks": []}
        for path in nm.GetDevices():
            obj = bus.get_object(owner, path)
            props = dbus.Interface(obj, "org.freedesktop.DBus.Properties")
            device = props.GetAll("org.freedesktop.NetworkManager.Device")
            if int(device.get("DeviceType", 0)) != 2:
                continue
            wireless = props.GetAll("org.freedesktop.NetworkManager.Device.Wireless")
            active_ap = str(wireless.get("ActiveAccessPoint", "/"))
            current = None
            for ap_path in dbus.Interface(obj, "org.freedesktop.NetworkManager.Device.Wireless").GetAccessPoints():
                ap_props = dbus.Interface(bus.get_object(owner, ap_path), "org.freedesktop.DBus.Properties")
                ap = ap_props.GetAll("org.freedesktop.NetworkManager.AccessPoint")
                ssid = bytes(ap.get("Ssid", []))
                if not ssid:
                    continue
                wpa = int(ap.get("WpaFlags", 0))
                rsn = int(ap.get("RsnFlags", 0))
                privacy = bool(int(ap.get("Flags", 0)) & 1)
                key_flags = wpa | rsn
                security = ("unsupported-enterprise" if key_flags & (0x200 | 0x2000) else
                            "unsupported-owe" if key_flags & (0x800 | 0x1000) else
                            "wpa3-sae" if rsn & 0x400 else "wpa2-psk" if rsn & 0x100 else
                            "unsupported-wpa1" if wpa else
                            "unknown-secure" if privacy or key_flags else "open")
                item = {"networkId": str(ap_path), "ssidDisplay": ssid.decode("utf-8", "backslashreplace"),
                        "security": security, "signal": int(ap.get("Strength", 0)),
                        "bssid": str(ap.get("HwAddress", "")), "connected": str(ap_path) == active_ap,
                        "adapterId": str(path)}
                result["networks"].append(item)
                if item["connected"]:
                    current = item
            addresses = []
            for key, interface in (("Ip4Config", "org.freedesktop.NetworkManager.IP4Config"), ("Ip6Config", "org.freedesktop.NetworkManager.IP6Config")):
                config_path = str(device.get(key, "/"))
                if config_path != "/":
                    ip_props = dbus.Interface(bus.get_object(owner, config_path), "org.freedesktop.DBus.Properties")
                    for addr in ip_props.Get(interface, "AddressData"):
                        if "address" in addr and "prefix" in addr:
                            addresses.append(f'{addr["address"]}/{int(addr["prefix"])}')
            result["adapters"].append({"id": str(path), "name": str(device.get("Interface", "")),
                "provider": "NetworkManager", "enabled": bool(values["WirelessEnabled"]) if "WirelessEnabled" in values else None,
                "hardwareBlocked": not bool(values["WirelessHardwareEnabled"]) if "WirelessHardwareEnabled" in values else None,
                "state": str(int(device.get("State", 0))), "managed": bool(device["Managed"]) if "Managed" in device else None,
                "currentNetwork": current,
                "ipAddresses": addresses, "checkpointSupport": bool(capability.get("details", {}).get("checkpointSupported"))})
        return result

    def _read_bluetooth_state(self, capability):
        if not capability or not capability.get("readable"):
            return {"adapters": [], "devices": []}
        import dbus  # type: ignore

        bus = dbus.SystemBus()
        owner = bus.get_name_owner("org.bluez")
        manager = dbus.Interface(bus.get_object(owner, "/"), "org.freedesktop.DBus.ObjectManager")
        result = {"adapters": [], "devices": []}
        for path, interfaces in manager.GetManagedObjects().items():
            if "org.bluez.Adapter1" in interfaces:
                adapter = interfaces["org.bluez.Adapter1"]
                result["adapters"].append({"id": str(path), "name": str(adapter.get("Alias", adapter.get("Name", ""))),
                    "address": str(adapter.get("Address", "")), "powered": bool(adapter["Powered"]) if "Powered" in adapter else None,
                    "hardwareBlocked": None, "discovering": bool(adapter["Discovering"]) if "Discovering" in adapter else None})
            if "org.bluez.Device1" in interfaces:
                device = interfaces["org.bluez.Device1"]
                result["devices"].append({"id": str(path), "adapterId": str(device.get("Adapter", "")),
                    "address": str(device.get("Address", "")), "name": str(device.get("Alias", device.get("Name", ""))),
                    "paired": bool(device["Paired"]) if "Paired" in device else None, "connected": bool(device["Connected"]) if "Connected" in device else None})
        return result

    def _read_real_audio_state(self, now, capability):
        if not capability or capability.get("state") != "available":
            return {
                "section": "audio",
                "observedAt": now,
                "capability": capability,
                "defaultSink": None,
            }
        runtime_dir = f"/run/user/{self.uid}"
        env = dict(os.environ, XDG_RUNTIME_DIR=runtime_dir, LC_ALL="C")
        try:
            dump_proc = subprocess.run(
                ["pw-dump"],
                env=env,
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
            nodes = json.loads(dump_proc.stdout or "[]")
            default_sink_name = None
            for obj in nodes:
                if obj.get("type") == "PipeWire:Interface:Metadata":
                    for item in obj.get("metadata", []):
                        if item.get("key") == "default.audio.sink":
                            val = item.get("value")
                            if isinstance(val, str):
                                try:
                                    val = json.loads(val)
                                except ValueError:
                                    val = None
                            if isinstance(val, dict):
                                default_sink_name = val.get("name")
            sink_node = None
            for obj in nodes:
                if obj.get("type") == "PipeWire:Interface:Node":
                    props = obj.get("info", {}).get("props", {})
                    if props.get("media.class") == "Audio/Sink":
                        if default_sink_name and props.get("node.name") == default_sink_name:
                            sink_node = obj
                            break
            if not sink_node:
                return {
                    "section": "audio",
                    "observedAt": now,
                    "capability": capability,
                    "defaultSink": None,
                }
            sink_id = str(sink_node.get("id"))
            props = sink_node.get("info", {}).get("props", {})
            serial_value = props.get("object.serial")
            if serial_value is None:
                return {"section": "audio", "observedAt": now, "capability": capability, "defaultSink": None}
            sink_serial = str(serial_value)
            sink_desc = str(
                props.get("node.description")
                or props.get("node.nick")
                or props.get("node.name")
                or f"Sink {sink_id}"
            )
            vol_proc = subprocess.run(
                ["wpctl", "get-volume", sink_id],
                env=env,
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
            # Example output: "Volume: 0.65" or "Volume: 0.65 [MUTED]"
            out = (vol_proc.stdout or "").strip()
            if not out.startswith("Volume:"):
                raise RuntimeError("UNSUPPORTED_WPCTL_OUTPUT")
            parts = out.split()
            vol_float = float(parts[1])
            vol_percent = int(round(vol_float * 100))
            muted = "[MUTED]" in out
            return {
                "section": "audio",
                "observedAt": now,
                "capability": capability,
                "defaultSink": {
                    "id": sink_id,
                    "serial": sink_serial,
                    "name": sink_desc,
                    "volumePercent": vol_percent,
                    "muted": muted,
                },
            }
        except Exception:
            return {
                "section": "audio",
                "observedAt": now,
                "capability": capability,
                "defaultSink": None,
            }

    def execute_action(self, action, params, operation_id=None):
        if self.mock_mode:
            return self._execute_mock_action(action, params, operation_id)

        if action == "bluetooth.pair":
            if not isinstance(operation_id, str) or not operation_id:
                raise ValueError("INVALID_INPUT")
            supported_os = self.os_info["id"] == "ubuntu" and self.os_info["version_id"].startswith("24.")
            capability = self._probe_bluetooth_capability(now_ms(), supported_os)
            if not capability.get("readable"):
                raise RuntimeError("BLUETOOTH_UNAVAILABLE")
            if self.active_pair and not self.active_pair.finished:
                raise RuntimeError("PAIR_BUSY")
            adapter_id, device_id = params.get("adapterId"), params.get("deviceId")
            if not isinstance(adapter_id, str) or not isinstance(device_id, str):
                raise ValueError("INVALID_INPUT")
            pair = BluezPairing(self.emit_event, operation_id, adapter_id, device_id)
            self.active_pair = pair
            pair.start()
            return {"awaitingChallenge": True}

        if action == "challenge.respond":
            pair = self.active_pair
            if not pair or pair.operation_id != operation_id:
                raise RuntimeError("CHALLENGE_EXPIRED")
            return pair.respond(params.get("challengeId"), params.get("decision"), params.get("value"))

        if action == "operation.cancel" and self.active_pair and self.active_pair.operation_id == operation_id:
            pair = self.active_pair
            pair.cancel()
            if not pair.finished_event.wait(6):
                return {"cancellationRequested": True}
            if pair.outcome and pair.outcome.get("errorCode") == "PAIR_CANCELLED":
                return {"cancelled": True}
            return {"cancellationRequested": True}

        # In real headless mode, enforce capability check before any mutation
        if action.startswith("audio."):
            return self._execute_real_audio_action(action, params)

        if action == "network.scan":
            return self._scan_real_network(params)

        if action == "network.prepare":
            return self._prepare_real_network_checkpoint(params)

        if action == "network.apply":
            return self._apply_real_network_connection(params)

        if action in ("network.confirm", "network.rollback", "operation.reconcile") and params.get("checkpointPath"):
            return self._control_real_network_checkpoint(action, params)

        if action in ("bluetooth.set-enabled", "bluetooth.connect", "bluetooth.disconnect"):
            return self._execute_real_bluetooth_action(action, params)

        if action in ("bluetooth.scan-start", "bluetooth.scan-stop"):
            return self._execute_real_bluetooth_scan(action, params)

        raise RuntimeError(
            f"Action {action} requires configured system provider or mock mode"
        )

    def _scan_real_network(self, params):
        import dbus  # type: ignore

        capability = self._probe_network_capability(now_ms(), self.os_info["id"] == "ubuntu" and self.os_info["version_id"].startswith("24."))
        if not capability.get("readable"):
            raise RuntimeError("NETWORK_UNAVAILABLE")
        bus = dbus.SystemBus()
        owner = bus.get_name_owner("org.freedesktop.NetworkManager")
        state = self._read_network_state(capability, bus, owner)
        adapter_id = params.get("adapterId")
        if not any(adapter["id"] == adapter_id for adapter in state["adapters"]):
            raise KeyError("DEVICE_CHANGED")
        wifi = dbus.Interface(bus.get_object(owner, adapter_id), "org.freedesktop.NetworkManager.Device.Wireless")
        wifi.RequestScan(dbus.Dictionary({}, signature="sv"))
        # RequestScan starts an asynchronous scan; its cached list is not a completion signal.
        return {"requested": True, "networks": state["networks"], "observedAt": now_ms()}

    def _prepare_real_network_checkpoint(self, params):
        import dbus  # type: ignore

        supported_os = self.os_info["id"] == "ubuntu" and self.os_info["version_id"].startswith("24.")
        capability = self._probe_network_capability(now_ms(), supported_os)
        if not capability.get("readable"):
            raise RuntimeError("NETWORK_UNAVAILABLE")
        bus = dbus.SystemBus()
        owner = bus.get_name_owner("org.freedesktop.NetworkManager")
        state = self._read_network_state(capability, bus, owner)
        adapter_id = params.get("adapterId")
        adapter = next((item for item in state["adapters"] if item["id"] == adapter_id), None)
        if not adapter:
            raise KeyError("DEVICE_CHANGED")
        if adapter.get("managed") is not True:
            raise RuntimeError("NETWORK_DEVICE_NOT_MANAGED")
        root = bus.get_object(owner, "/org/freedesktop/NetworkManager")
        manager = dbus.Interface(root, "org.freedesktop.NetworkManager")
        checkpoint = NetworkCheckpoint(manager, dbus).begin(adapter_id, params.get("rollbackSeconds"))
        checkpoint["checkpointOwner"] = str(owner)
        checkpoint["checkpointBootId"] = boot_id()
        props = dbus.Interface(bus.get_object(owner, checkpoint["checkpointPath"]), "org.freedesktop.DBus.Properties")
        checkpoint["checkpointCreated"] = int(props.Get("org.freedesktop.NetworkManager.Checkpoint", "Created"))
        self._network_checkpoint_context({**checkpoint, "adapterId": adapter_id})
        return checkpoint

    def _network_checkpoint_context(self, params):
        import dbus  # type: ignore

        checkpoint_path = NetworkCheckpoint._checkpoint_path(params.get("checkpointPath"))
        if params.get("checkpointBootId") != boot_id():
            raise RuntimeError("CHECKPOINT_BOOT_CHANGED")
        expected_created = params.get("checkpointCreated")
        if not isinstance(expected_created, int) or isinstance(expected_created, bool) or expected_created < 0:
            raise RuntimeError("CHECKPOINT_IDENTITY_MISSING")
        adapter_id = params.get("adapterId")
        if not isinstance(adapter_id, str) or not re.fullmatch(r"/org/freedesktop/NetworkManager/Devices/[0-9]+", adapter_id):
            raise ValueError("INVALID_INPUT")
        bus = dbus.SystemBus()
        owner = str(bus.get_name_owner("org.freedesktop.NetworkManager"))
        if owner != params.get("checkpointOwner"):
            raise RuntimeError("CHECKPOINT_OWNER_CHANGED")
        root = bus.get_object(owner, "/org/freedesktop/NetworkManager")
        manager = dbus.Interface(root, "org.freedesktop.NetworkManager")
        checkpoint_obj = bus.get_object(owner, checkpoint_path)
        props = dbus.Interface(checkpoint_obj, "org.freedesktop.DBus.Properties")
        devices = [str(path) for path in props.Get("org.freedesktop.NetworkManager.Checkpoint", "Devices")]
        if devices != [adapter_id]:
            raise RuntimeError("CHECKPOINT_DEVICE_CHANGED")
        created = int(props.Get("org.freedesktop.NetworkManager.Checkpoint", "Created"))
        if created != expected_created:
            raise RuntimeError("CHECKPOINT_IDENTITY_CHANGED")
        timeout = int(props.Get("org.freedesktop.NetworkManager.Checkpoint", "RollbackTimeout"))
        if not hasattr(time, "CLOCK_BOOTTIME") or timeout <= 0:
            raise RuntimeError("CHECKPOINT_TIMEOUT_UNAVAILABLE")
        now_boot_ms = int(time.clock_gettime(time.CLOCK_BOOTTIME) * 1000)
        if created < 0 or now_boot_ms >= created + timeout * 1000:
            raise RuntimeError("CHECKPOINT_EXPIRED")
        return bus, owner, manager, adapter_id, checkpoint_path

    def _apply_real_network_connection(self, params):
        import dbus  # type: ignore

        action = params.get("action")
        if action not in ("network.connect", "network.disconnect"):
            raise ValueError("INVALID_INPUT")
        if action == "network.disconnect":
            bus, owner, _, adapter_id, _ = self._network_checkpoint_context(params)
            device = bus.get_object(owner, adapter_id)
            props = dbus.Interface(device, "org.freedesktop.DBus.Properties")
            if not bool(props.Get("org.freedesktop.NetworkManager.Device", "Managed")):
                raise RuntimeError("NETWORK_DEVICE_NOT_MANAGED")
            dbus.Interface(device, "org.freedesktop.NetworkManager.Device").Disconnect()
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                self._network_checkpoint_context(params)
                state = self._read_network_state({"readable": True}, bus, owner)
                adapter = next((item for item in state["adapters"] if item["id"] == adapter_id), None)
                if adapter and adapter["state"] in ("20", "30") and not adapter["currentNetwork"]:
                    return {"awaitingConfirmation": True, "adapterId": adapter_id,
                            "deviceState": "disconnected", "checkpointExpiresAt": params.get("checkpointExpiresAt")}
                time.sleep(1)
            raise RuntimeError("NETWORK_DISCONNECT_UNCONFIRMED")
        if not isinstance(params.get("remember"), bool):
            raise ValueError("INVALID_INPUT")
        try:
            profile_uuid = str(uuid.UUID(params.get("profileUuid", "")))
        except (ValueError, TypeError, AttributeError):
            raise ValueError("INVALID_INPUT") from None
        if profile_uuid != params.get("profileUuid"):
            raise ValueError("INVALID_INPUT")
        bus, owner, manager, adapter_id, _ = self._network_checkpoint_context(params)
        adapter_obj = bus.get_object(owner, adapter_id)
        adapter_props = dbus.Interface(adapter_obj, "org.freedesktop.DBus.Properties")
        if not bool(adapter_props.Get("org.freedesktop.NetworkManager.Device", "Managed")):
            raise RuntimeError("NETWORK_DEVICE_NOT_MANAGED")
        wireless = dbus.Interface(adapter_obj, "org.freedesktop.NetworkManager.Device.Wireless")
        network_id = params.get("networkId")
        if not isinstance(network_id, str) or network_id not in [str(path) for path in wireless.GetAccessPoints()]:
            raise KeyError("DEVICE_CHANGED")
        access_point = bus.get_object(owner, network_id)
        ap_props = dbus.Interface(access_point, "org.freedesktop.DBus.Properties").GetAll("org.freedesktop.NetworkManager.AccessPoint")
        ssid = bytes(ap_props.get("Ssid", []))
        if not 1 <= len(ssid) <= 32:
            raise ValueError("INVALID_INPUT")
        flags = int(ap_props.get("Flags", 0))
        wpa = int(ap_props.get("WpaFlags", 0))
        rsn = int(ap_props.get("RsnFlags", 0))
        key_flags = wpa | rsn
        password = params.get("password")
        settings = {
            "connection": {"id": "Chery temporary Wi-Fi", "uuid": profile_uuid, "type": "802-11-wireless", "autoconnect": dbus.Boolean(False)},
            "802-11-wireless": {"ssid": dbus.ByteArray(ssid), "mode": "infrastructure"},
            "ipv4": {"method": "auto"}, "ipv6": {"method": "auto"}
        }
        if key_flags & (0x200 | 0x2000 | 0x800 | 0x1000):
            raise ValueError("INVALID_INPUT")
        if key_flags & (0x100 | 0x400):
            if not rsn & (0x100 | 0x400):
                raise ValueError("INVALID_INPUT")
            if not isinstance(password, str) or not 8 <= len(password.encode("utf-8")) <= 63:
                raise ValueError("INVALID_INPUT")
            settings["802-11-wireless-security"] = {"key-mgmt": "sae" if rsn & 0x400 else "wpa-psk", "psk": password}
        elif flags & 1 or key_flags:
            raise ValueError("INVALID_INPUT")
        elif password:
            raise ValueError("INVALID_INPUT")
        connection = dbus.Dictionary({key: dbus.Dictionary(value, signature="sv") for key, value in settings.items()}, signature="sa{sv}")
        # Volatile profiles disappear when disconnected, including automatic
        # rollback; do not delete unrelated clients' profiles via checkpoint flags.
        options = dbus.Dictionary({"persist": "volatile"}, signature="sv")
        manager.AddAndActivateConnection2(connection, dbus.ObjectPath(adapter_id), dbus.ObjectPath(network_id), options)
        # Activation is asynchronous. Only report awaiting confirmation after
        # reading the selected AP and an address; NM owns the rollback timer.
        deadline = time.monotonic() + 50
        while time.monotonic() < deadline:
            self._network_checkpoint_context(params)
            state = self._read_network_state({"readable": True}, bus, owner)
            adapter = next((item for item in state["adapters"] if item["id"] == adapter_id), None)
            if adapter and adapter["state"] == "100" and adapter["ipAddresses"] and adapter["currentNetwork"] and adapter["currentNetwork"]["networkId"] == network_id:
                return {"awaitingConfirmation": True, "adapterId": adapter_id,
                        "ssidDisplay": adapter["currentNetwork"]["ssidDisplay"], "ipAddresses": adapter["ipAddresses"],
                        "deviceState": "connected", "checkpointExpiresAt": params.get("checkpointExpiresAt"), "remember": params["remember"]}
            if adapter and adapter["state"] == "120":
                raise RuntimeError("NETWORK_ACTIVATION_FAILED")
            time.sleep(1)
        raise RuntimeError("NETWORK_ACTIVATION_UNCONFIRMED")

    def _control_real_network_checkpoint(self, action, params):
        import dbus  # type: ignore

        if action == "operation.reconcile":
            bus = dbus.SystemBus()
            owner = str(bus.get_name_owner("org.freedesktop.NetworkManager"))
            root = bus.get_object(owner, "/org/freedesktop/NetworkManager")
            paths = [str(value) for value in dbus.Interface(root, "org.freedesktop.DBus.Properties").Get("org.freedesktop.NetworkManager", "Checkpoints")]
            same_service = params.get("checkpointBootId") == boot_id() and params.get("checkpointOwner") == owner
            present = same_service and params.get("checkpointPath") in paths
            if present:
                props = dbus.Interface(bus.get_object(owner, params["checkpointPath"]), "org.freedesktop.DBus.Properties")
                present = int(props.Get("org.freedesktop.NetworkManager.Checkpoint", "Created")) == params.get("checkpointCreated")
            if not present:
                state = self._read_network_state({"readable": True}, bus, owner)
                return {"state": "unknown", "checkpointGone": True, "requiresManualResolution": True,
                        "observedAdapters": state["adapters"], "observedAt": now_ms()}
        bus, owner, manager, adapter_id, checkpoint_path = self._network_checkpoint_context(params)
        checkpoint = NetworkCheckpoint(manager, dbus)
        if action == "network.rollback":
            return {"rolledBack": True, "outcomes": checkpoint.rollback(checkpoint_path, adapter_id)}
        state = self._read_network_state({"readable": True}, bus, owner)
        adapter = next((item for item in state["adapters"] if item["id"] == adapter_id), None)
        action_type = params.get("action")
        matches = bool(adapter and ((action_type == "network.disconnect" and adapter["state"] in ("20", "30") and not adapter["currentNetwork"]) or
                       (action_type == "network.connect" and adapter["state"] == "100" and adapter["ipAddresses"] and
                        adapter["currentNetwork"] and adapter["currentNetwork"]["networkId"] == params.get("networkId"))))
        settings_iface = None
        if matches and action_type == "network.connect":
            device_props = dbus.Interface(bus.get_object(owner, adapter_id), "org.freedesktop.DBus.Properties")
            active_path = str(device_props.Get("org.freedesktop.NetworkManager.Device", "ActiveConnection"))
            active_props = dbus.Interface(bus.get_object(owner, active_path), "org.freedesktop.DBus.Properties")
            profile_path = str(active_props.Get("org.freedesktop.NetworkManager.Connection.Active", "Connection"))
            if not re.fullmatch(r"/org/freedesktop/NetworkManager/Settings/[0-9]+", profile_path):
                raise RuntimeError("NETWORK_PROFILE_CHANGED")
            settings_iface = dbus.Interface(bus.get_object(owner, profile_path), "org.freedesktop.NetworkManager.Settings.Connection")
            settings = settings_iface.GetSettings()
            matches = str(settings.get("connection", {}).get("uuid", "")) == params.get("profileUuid")
        if action == "operation.reconcile":
            return {"state": "awaiting-user" if matches else "unknown"}
        if action_type not in ("network.connect", "network.disconnect") or not matches:
            raise RuntimeError("NETWORK_STATE_NOT_CONFIRMED")
        checkpoint.confirm(checkpoint_path)
        remembered = False
        warning = None
        if action_type == "network.connect" and params.get("remember") is True:
            try:
                # Only after CheckpointDestroy succeeded: an expired checkpoint
                # must never leave newly persisted credentials behind.
                current = settings_iface.GetSettings()
                if str(current.get("connection", {}).get("uuid", "")) != params.get("profileUuid"):
                    raise RuntimeError("NETWORK_PROFILE_CHANGED")
                settings_iface.Update2(dbus.Dictionary({}, signature="sa{sv}"), dbus.UInt32(1), dbus.Dictionary({}, signature="sv"))
                remembered = True
            except Exception:
                warning = "网络已保留，但未能确认配置已保存；请检查目标 NetworkManager，不要重复切网。"
        return {"confirmed": True, "adapterId": adapter_id, "networkId": params.get("networkId"), "remembered": remembered, "warning": warning}

    def _execute_real_bluetooth_action(self, action, params):
        import dbus  # type: ignore

        supported_os = self.os_info["id"] == "ubuntu" and self.os_info["version_id"].startswith("24.")
        capability = self._probe_bluetooth_capability(now_ms(), supported_os)
        if not capability.get("readable"):
            raise RuntimeError("BLUETOOTH_UNAVAILABLE")
        state = self._read_bluetooth_state(capability)
        adapter_id = params.get("adapterId")
        if not any(item["id"] == adapter_id for item in state["adapters"]):
            raise KeyError("DEVICE_CHANGED")
        bus = dbus.SystemBus()
        owner = bus.get_name_owner("org.bluez")
        if action == "bluetooth.set-enabled":
            if not isinstance(params.get("enabled"), bool):
                raise ValueError("INVALID_INPUT")
            props = dbus.Interface(bus.get_object(owner, adapter_id), "org.freedesktop.DBus.Properties")
            props.Set("org.bluez.Adapter1", "Powered", dbus.Boolean(params["enabled"]))
            updated = self._read_bluetooth_state(capability)
            adapter = next((item for item in updated["adapters"] if item["id"] == adapter_id), None)
            if not adapter or adapter["powered"] != params["enabled"]:
                raise RuntimeError("BLUETOOTH_STATE_NOT_CONFIRMED")
            return adapter
        device_id = params.get("deviceId")
        device = next((item for item in state["devices"] if item["id"] == device_id and item["adapterId"] == adapter_id), None)
        if not device:
            raise KeyError("DEVICE_CHANGED")
        if action == "bluetooth.connect" and device["paired"] is not True:
            raise RuntimeError("BLUETOOTH_NOT_PAIRED")
        remote = dbus.Interface(bus.get_object(owner, device_id), "org.bluez.Device1")
        if action == "bluetooth.connect":
            remote.Connect()
        else:
            remote.Disconnect()
        updated = self._read_bluetooth_state(capability)
        result = next((item for item in updated["devices"] if item["id"] == device_id and item["adapterId"] == adapter_id), None)
        if not result or result["connected"] is not (action == "bluetooth.connect"):
            raise RuntimeError("BLUETOOTH_STATE_NOT_CONFIRMED")
        return result

    def _execute_real_bluetooth_scan(self, action, params):
        import dbus  # type: ignore
        import dbus.mainloop.glib  # type: ignore

        adapter_id = params.get("adapterId")
        supported_os = self.os_info["id"] == "ubuntu" and self.os_info["version_id"].startswith("24.")
        capability = self._probe_bluetooth_capability(now_ms(), supported_os)
        if not capability.get("readable"):
            raise RuntimeError("BLUETOOTH_UNAVAILABLE")
        state = self._read_bluetooth_state(capability)
        adapter = next((item for item in state["adapters"] if item["id"] == adapter_id), None)
        if not adapter:
            raise KeyError("DEVICE_CHANGED")
        if action == "bluetooth.scan-stop":
            return {"stopped": self._stop_bluetooth_scan(adapter_id)}
        if adapter.get("powered") is not True:
            raise RuntimeError("BLUETOOTH_NOT_POWERED")
        with self.discovery_lock:
            if adapter_id in self.discovery_sessions:
                return {"started": False, "alreadyScanning": True}
            dbus.mainloop.glib.threads_init()
            bus = dbus.SystemBus(private=True)
            try:
                owner = bus.get_name_owner("org.bluez")
                remote = dbus.Interface(bus.get_object(owner, adapter_id), "org.bluez.Adapter1")
                remote.StartDiscovery()
                timer = threading.Timer(30, self._expire_bluetooth_scan, args=(adapter_id,))
                timer.daemon = True
                self.discovery_sessions[adapter_id] = (bus, remote, timer)
                timer.start()
            except Exception:
                self.discovery_sessions.pop(adapter_id, None)
                bus.close()
                raise
        return {"started": True, "durationSeconds": 30}

    def _expire_bluetooth_scan(self, adapter_id):
        try:
            self._stop_bluetooth_scan(adapter_id)
        except Exception:
            # Closing the private bus connection releases this client's BlueZ session.
            pass

    def _stop_bluetooth_scan(self, adapter_id):
        with self.discovery_lock:
            session = self.discovery_sessions.pop(adapter_id, None)
        if not session:
            return False
        bus, remote, timer = session
        timer.cancel()
        try:
            remote.StopDiscovery()
        finally:
            bus.close()
        return True

    def _execute_real_audio_action(self, action, params):
        state = self.read_state("audio")
        sink = state.get("defaultSink")
        if not sink:
            raise KeyError("DEVICE_NOT_FOUND")
        if str(params.get("sinkId")) != sink["id"] or str(params.get("sinkSerial")) != sink["serial"]:
            raise ValueError("DEVICE_CHANGED")
        runtime_dir = f"/run/user/{self.uid}"
        env = dict(os.environ, XDG_RUNTIME_DIR=runtime_dir, LC_ALL="C")
        if action == "audio.set-volume":
            vol = int(params.get("volumePercent", 0))
            if vol < 0 or vol > 100:
                raise ValueError("INVALID_VOLUME")
            subprocess.run(
                ["wpctl", "set-volume", sink["id"], f"{vol}%"],
                env=env,
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
        elif action == "audio.set-mute":
            muted = bool(params.get("muted"))
            subprocess.run(
                ["wpctl", "set-mute", sink["id"], "1" if muted else "0"],
                env=env,
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
        updated = self.read_state("audio")
        current = updated.get("defaultSink")
        if not current or current.get("id") != sink["id"] or current.get("serial") != sink["serial"]:
            raise RuntimeError("AUDIO_RESULT_UNKNOWN")
        if ((action == "audio.set-volume" and abs(current.get("volumePercent", -100) - params["volumePercent"]) > 1) or
                (action == "audio.set-mute" and current.get("muted") is not params["muted"])):
            raise RuntimeError("AUDIO_RESULT_UNKNOWN")
        return current

    def _execute_mock_action(self, action, params, operation_id):
        now = now_ms()
        if action == "network.scan":
            adapter_id = params.get("adapterId")
            if adapter_id != "wlan0":
                raise KeyError("DEVICE_CHANGED")
            return {"networks": self.mock_network["networks"], "observedAt": now}

        if action == "network.connect":
            adapter_id = params.get("adapterId")
            network_id = params.get("networkId")
            remember = bool(params.get("remember", False))
            if adapter_id != "wlan0":
                raise KeyError("DEVICE_CHANGED")
            target_net = None
            for n in self.mock_network["networks"]:
                if n["networkId"] == network_id:
                    target_net = n
                    break
            if not target_net:
                raise KeyError("DEVICE_CHANGED")
            checkpoint_expires = now + 120 * 1000
            for n in self.mock_network["networks"]:
                n["connected"] = n["networkId"] == network_id
            self.mock_network["adapters"][0]["currentNetwork"] = dict(target_net, connected=True)
            self.checkpoints[operation_id] = {
                "operationId": operation_id,
                "adapterId": adapter_id,
                "networkId": network_id,
                "remember": remember,
                "checkpointExpiresAt": checkpoint_expires,
                "confirmed": False,
            }
            return {
                "awaitingConfirmation": True,
                "adapterId": adapter_id,
                "ssidDisplay": target_net["ssidDisplay"],
                "security": target_net["security"],
                "ipAddresses": ["192.168.1.42/24"],
                "deviceState": "connected",
                "checkpointExpiresAt": checkpoint_expires,
                "remember": remember,
            }

        if action == "network.confirm":
            cp = self.checkpoints.get(operation_id)
            if not cp or cp["checkpointExpiresAt"] <= now:
                raise RuntimeError("CHECKPOINT_EXPIRED")
            cp["confirmed"] = True
            return {
                "confirmed": True,
                "adapterId": cp["adapterId"],
                "networkId": cp["networkId"],
                "observedAt": now,
            }

        if action == "network.set-enabled":
            adapter_id = params.get("adapterId")
            enabled = bool(params.get("enabled"))
            if adapter_id != "wlan0":
                raise KeyError("DEVICE_CHANGED")
            self.mock_network["adapters"][0]["enabled"] = enabled
            self.mock_network["adapters"][0]["state"] = "connected" if enabled else "disconnected"
            return self.mock_network["adapters"][0]

        if action == "network.disconnect":
            adapter_id = params.get("adapterId")
            if adapter_id != "wlan0":
                raise KeyError("DEVICE_CHANGED")
            self.mock_network["adapters"][0]["state"] = "disconnected"
            self.mock_network["adapters"][0]["currentNetwork"] = None
            return self.mock_network["adapters"][0]

        if action == "bluetooth.scan-start":
            self.mock_bluetooth["adapters"][0]["discovering"] = True
            return {"discovering": True, "devices": self.mock_bluetooth["devices"]}

        if action == "bluetooth.scan-stop":
            self.mock_bluetooth["adapters"][0]["discovering"] = False
            return {"discovering": False, "devices": self.mock_bluetooth["devices"]}

        if action == "bluetooth.set-enabled":
            powered = bool(params.get("enabled"))
            self.mock_bluetooth["adapters"][0]["powered"] = powered
            return self.mock_bluetooth["adapters"][0]

        if action == "bluetooth.pair":
            device_id = params.get("deviceId")
            dev = next((d for d in self.mock_bluetooth["devices"] if d["id"] == device_id), None)
            if not dev:
                raise KeyError("DEVICE_CHANGED")
            challenge_id = f"chl_{uuid.uuid4().hex[:10]}"
            expires_at = now + 60000
            self.pending_challenges[challenge_id] = {
                "challengeId": challenge_id,
                "operationId": operation_id,
                "deviceId": device_id,
                "expiresAt": expires_at,
            }
            self.emit_event(
                "challenge",
                {
                    "challengeId": challenge_id,
                    "kind": "confirm-passkey",
                    "deviceId": device_id,
                    "displayValue": "482910",
                    "expiresAt": expires_at,
                },
                operation_id=operation_id,
            )
            return {
                "awaitingChallenge": True,
                "challengeId": challenge_id,
                "deviceId": device_id,
            }

        if action == "challenge.respond":
            challenge_id = params.get("challengeId")
            decision = params.get("decision")
            ch = self.pending_challenges.pop(challenge_id, None)
            if not ch or ch["expiresAt"] <= now:
                raise RuntimeError("CHALLENGE_EXPIRED")
            if decision != "accept":
                raise PermissionError("PAIRING_REJECTED")
            dev = next(
                (d for d in self.mock_bluetooth["devices"] if d["id"] == ch["deviceId"]),
                None,
            )
            if dev:
                dev["paired"] = True
            return {"paired": True, "device": dev}

        if action == "bluetooth.connect":
            device_id = params.get("deviceId")
            dev = next((d for d in self.mock_bluetooth["devices"] if d["id"] == device_id), None)
            if not dev:
                raise KeyError("DEVICE_CHANGED")
            dev["connected"] = True
            return dev

        if action == "bluetooth.disconnect":
            device_id = params.get("deviceId")
            dev = next((d for d in self.mock_bluetooth["devices"] if d["id"] == device_id), None)
            if not dev:
                raise KeyError("DEVICE_CHANGED")
            dev["connected"] = False
            return dev

        if action == "audio.set-volume":
            sink = self.mock_audio["defaultSink"]
            if (
                str(params.get("sinkId")) != sink["id"]
                or str(params.get("sinkSerial")) != sink["serial"]
            ):
                raise ValueError("DEVICE_CHANGED")
            vol = int(params.get("volumePercent", 0))
            if vol < 0 or vol > 100:
                raise ValueError("INVALID_INPUT")
            sink["volumePercent"] = vol
            return dict(sink)

        if action == "audio.set-mute":
            sink = self.mock_audio["defaultSink"]
            if (
                str(params.get("sinkId")) != sink["id"]
                or str(params.get("sinkSerial")) != sink["serial"]
            ):
                raise ValueError("DEVICE_CHANGED")
            sink["muted"] = bool(params.get("muted"))
            return dict(sink)

        if action == "operation.reconcile":
            cp = self.checkpoints.get(operation_id)
            if cp:
                return {
                    "operationId": operation_id,
                    "state": "succeeded" if cp["confirmed"] else "awaiting-user",
                    "checkpointExpiresAt": cp["checkpointExpiresAt"],
                }
            return {"operationId": operation_id, "state": "unknown"}

        if action == "operation.cancel":
            self.checkpoints.pop(operation_id, None)
            return {"cancelled": True}

        raise ValueError(f"Unsupported action: {action}")


def write_json_line(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    with OUTPUT_LOCK:
        sys.stdout.write(raw + "\n")
        sys.stdout.flush()


def main():
    def emit_event(event_name, payload, operation_id=None):
        msg = {
            "v": PROTOCOL_VERSION,
            "event": event_name,
            "seq": suite.next_seq(),
            "payload": payload,
        }
        if operation_id:
            msg["operationId"] = operation_id
        try:
            write_json_line(msg)
        except (BrokenPipeError, OSError):
            pass

    suite = SystemProviderSuite(emit_event)

    while True:
        raw_line = sys.stdin.buffer.readline(MAX_LINE_BYTES + 1)
        if not raw_line:
            break
        if len(raw_line) > MAX_LINE_BYTES:
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": None,
                    "ok": False,
                    "error": {
                        "code": "FRAME_TOO_LARGE",
                        "message": "stdio line exceeds 256KiB limit",
                        "retryable": False,
                    },
                }
            )
            break

        try:
            req = json.loads(raw_line.decode("utf-8"))
        except Exception:
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": None,
                    "ok": False,
                    "error": {
                        "code": "INVALID_JSON",
                        "message": "Malformed JSON line",
                        "retryable": False,
                    },
                }
            )
            continue

        if not isinstance(req, dict) or not isinstance(req.get("params", {}), dict):
            write_json_line({"v": PROTOCOL_VERSION, "id": None, "ok": False,
                             "error": {"code": "INVALID_INPUT", "message": "Expected JSON object and params object", "retryable": False}})
            continue
        req_id = req.get("id")
        version = req.get("v")
        action = req.get("action")
        params = req.get("params") or {}
        operation_id = req.get("operationId")

        if version != PROTOCOL_VERSION:
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "code": "UNSUPPORTED_PROTOCOL_VERSION",
                        "message": f"Expected protocol version {PROTOCOL_VERSION}",
                        "retryable": False,
                    },
                }
            )
            continue

        if action not in ALLOWED_ACTIONS:
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "code": "UNKNOWN_ACTION",
                        "message": f"Action {action} is not allowed",
                        "retryable": False,
                    },
                }
            )
            continue

        try:
            if action == "hello":
                caps = suite.probe_capabilities()
                write_json_line(
                    {
                        "v": PROTOCOL_VERSION,
                        "id": req_id,
                        "ok": True,
                        "result": {
                            "protocolVersion": PROTOCOL_VERSION,
                            "helperVersion": HELPER_VERSION,
                            "os": suite.os_info["id"],
                            "versionId": suite.os_info["version_id"],
                            "arch": suite.arch,
                            "uid": suite.uid,
                            "capabilities": caps,
                        },
                    }
                )
            elif action == "capabilities.read":
                write_json_line(
                    {
                        "v": PROTOCOL_VERSION,
                        "id": req_id,
                        "ok": True,
                        "result": {"capabilities": suite.probe_capabilities()},
                    }
                )
            elif action == "state.read":
                section = params.get("section", "environment")
                state = suite.read_state(section)
                write_json_line(
                    {
                        "v": PROTOCOL_VERSION,
                        "id": req_id,
                        "ok": True,
                        "result": state,
                    }
                )
            else:
                result = suite.execute_action(action, params, operation_id)
                write_json_line(
                    {
                        "v": PROTOCOL_VERSION,
                        "id": req_id,
                        "ok": True,
                        "result": result,
                    }
                )
        except KeyError as e:
            code = str(e).strip("'\"") or "DEVICE_CHANGED"
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "code": code,
                        "message": f"目标设备或网络已变化 ({code})",
                        "retryable": False,
                    },
                }
            )
        except PermissionError as e:
            code = str(e).strip("'\"") or "PERMISSION_DENIED"
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "code": code,
                        "message": "系统操作被拒绝或无权限",
                        "retryable": False,
                    },
                }
            )
        except ValueError as e:
            code = str(e).strip("'\"")
            err_code = code if code in ("DEVICE_CHANGED", "INVALID_INPUT") else "INVALID_INPUT"
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "code": err_code,
                        "message": "目标系统操作失败；请检查对应服务和账号权限。",
                        "retryable": False,
                    },
                }
            )
        except RuntimeError as e:
            code = str(e)
            safe_code = code if re.fullmatch(r"[A-Z][A-Z0-9_]{1,79}", code) else "HELPER_EXECUTION_FAILED"
            write_json_line({"v": PROTOCOL_VERSION, "id": req_id, "ok": False,
                             "error": {"code": safe_code, "message": "目标系统操作失败或结果无法确认；请重新检测。", "retryable": False}})
        except Exception as e:
            error_name = getattr(e, "get_dbus_name", lambda: "")()
            denied = error_name in ("org.freedesktop.DBus.Error.AccessDenied", "org.freedesktop.NetworkManager.PermissionDenied", "org.bluez.Error.NotAuthorized")
            write_json_line(
                {
                    "v": PROTOCOL_VERSION,
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "code": "PERMISSION_DENIED" if denied else "HELPER_EXECUTION_FAILED",
                        "message": "系统操作被拒绝或无权限。" if denied else "目标系统操作失败；请检查对应服务和账号权限。",
                        "retryable": False,
                    },
                }
            )

    suite.shutdown()


if __name__ == "__main__":
    main()
