"""
Find a lost pod: this computer beeps when the pod moves.

    python find_pod.py                          # the first BarPod found; Ctrl+C once it's in your hand
    python find_pod.py --address=EF:D6:D5:3A:30:27 --seconds=600
    python find_pod.py --selftest               # the detector on made-up samples, the rest on the simulated pod

The pod has no buzzer, and at room range its signal strength says little. So this connects over
Bluetooth, starts a stream and beeps the moment the pod's own IMU feels a touch: pat or lift each
bag, jacket and drawer near the laptop, and the beep says which one holds it (a harder shake is a
higher beep). First used 2026-12-01: found in three minutes.

Before listening it prints what the pod knows, which already narrows the search:
  - its battery, and whether it is on USB power (then it is plugged in somewhere);
  - how long it has been awake and what woke it. "motion, 9 min ago" means something moved it then;
  - which face is up, and whether it is still (flat and still: on a surface, not in a pocket).

A pod on its cell sleeps after 10 min without motion, and a sleeping pod is off the air. Motion
wakes it, so keep jostling things: this keeps scanning and gives one long beep when the pod is
back, then listens again. While it runs the pod's session hold is on (30 min idle limit instead
of 10, docs/ble.md 6), so a pod that is awake stays findable; a normal end (Ctrl+C, --seconds)
sends STOP and BYE, which release it.

Needs bleak (requirements.txt), and Bluetooth headphones off: their audio link starves the
laptop's scanning (D28). The beep is winsound on Windows, the terminal bell elsewhere.
"""

import asyncio
import signal
import statistics
import sys
import threading
import time

import crp
import log_ble
import podlink as pl

try:
    import winsound
except ImportError:                    # not Windows
    winsound = None

FLAGS = ("address", "seconds")
BASE_N = 200                           # samples for the rest levels: about 1 s
GYRO_DPS = 15.0                        # a touch: this far from the gyro's rest reading (its noise is ~1 deg/s)
ACC_MS2 = 0.35                         # ... or |a| this far from its rest value (rest wiggle is ~0.02 m/s^2)
HIT_GAP_S = 1.5                        # motion after this long a quiet is a new hit (one printed line each)
WAKE = {0: "power-on", 1: "motion", 2: "USB", 3: "the reset pin"}
FACES = ("+x", "-x", "+y", "-y", "+z", "-z")


class Detector:
    """Motion against the pod's own rest levels. The first BASE_N samples give them, as medians, so
    a nudge during that second doesn't spoil them: |a| at rest, and the gyro's offset per axis (a
    few deg/s on this IMU, which a fixed threshold on the raw reading would count as motion)."""

    def __init__(self):
        self.first = []
        self.g = None                  # |a| at rest, m/s^2
        self.gyro0 = None              # the gyro's rest reading per axis, deg/s
        self.up = None                 # the face that points up, "+z" = lid up
        self.hits = 0
        self.last_t = None             # sample time of the latest motion

    def feed(self, s):
        """One sample. Returns its strength (1.0 = just over a threshold) if it is motion, else 0.
        `hits` counts bursts: motion after HIT_GAP_S of quiet, by the samples' own clock."""
        a = (s["ax"] ** 2 + s["ay"] ** 2 + s["az"] ** 2) ** 0.5
        if self.g is None:
            self.first.append(s)
            if len(self.first) == BASE_N:
                self.g = statistics.median((x["ax"] ** 2 + x["ay"] ** 2 + x["az"] ** 2) ** 0.5 for x in self.first)
                self.gyro0 = [statistics.median(x[k] for x in self.first) for k in ("gx", "gy", "gz")]
                mean = [statistics.median(x[k] for x in self.first) for k in ("ax", "ay", "az")]
                along = [mean[0], -mean[0], mean[1], -mean[1], mean[2], -mean[2]]
                self.up = FACES[along.index(max(along))]
                self.first = None
            return 0.0
        gyro = max(abs(s[k] - z) for k, z in zip(("gx", "gy", "gz"), self.gyro0))
        strength = max(gyro / GYRO_DPS, abs(a - self.g) / ACC_MS2)
        if strength < 1.0:
            return 0.0
        if self.last_t is None or s["t"] - self.last_t > HIT_GAP_S:
            self.hits += 1
        self.last_t = s["t"]
        return strength


_beeping = threading.Lock()


def beep(freq, ms):
    """One beep, off the event loop (winsound.Beep blocks). One already sounding swallows the next."""
    def run():
        try:
            if winsound:
                winsound.Beep(int(freq), int(ms))
            else:
                print("\a", end="", flush=True)
        finally:
            _beeping.release()
    if _beeping.acquire(blocking=False):
        threading.Thread(target=run, daemon=True).start()


def say(msg):
    print(f"{time.strftime('%H:%M:%S')}  {msg}", flush=True)


async def listen(target, give_up):
    """One connection: the connection order (docs/ble.md 7), a stream, then beep on motion until
    the link drops or give_up(). A normal end releases the pod's hold with STOP and BYE."""
    det = Detector()
    hits_said = [0]

    def on_sample(s):
        strength = det.feed(s)
        if strength:
            beep(min(700 + 250 * strength, 2600), 110)
            if det.hits > hits_said[0]:
                hits_said[0] = det.hits
                say(f"MOVED: that's the pod (hit {det.hits})")

    stream = pl.PodStream(on_sample, lambda kind, info: say(f"the pod says it is going to sleep ({info})") if kind == "sleep" else None)
    link = await target.link()
    down = asyncio.Event()
    s = crp.Session(link, tap=stream.packet)
    session_down = link.on_down                     # the Session's, set when it was made
    link.on_down = lambda: (down.set(), session_down())
    await link.open()
    try:
        peer = await s.hello()
        if peer["device_id"] != pl.DEVICE_ID:
            raise RuntimeError(f"not a BarPod: HELLO device_id 0x{peer['device_id']:08x}")
        clock = asyncio.get_running_loop().time
        _, info, _ = await log_ble.read_retry(s, pl.REG_INFO, clock)
        _, status, _ = await log_ble.read_retry(s, pl.REG_STATUS, clock)
        st = pl.decode_frame(status)
        say(f"connected to {target}: battery {st['battery_mv'] / 1000:.2f} V, "
            f"{'on USB power' if st['flags'] & pl.S_USB else 'on its cell'}, awake {st['ticks_now'] / 32768 / 60:.1f} min, "
            f"woke by {WAKE.get(info[24], info[24])}")
        await s.write(pl.REG_PUSH, b"\x01")
        await s.write(pl.REG_CTRL, stream.command())
        beep(880, 150)
        said_rest = False
        t_note = time.time()
        while not give_up() and not down.is_set():
            await asyncio.sleep(0.25)
            if det.up is not None and not said_rest:
                said_rest = True
                say(f"it lies {det.up} up ({'lid up' if det.up == '+z' else 'lid down' if det.up == '-z' else 'on its side'}). "
                    f"Listening: pat or lift things near the laptop. A beep = you moved the pod.")
            if time.time() - t_note > 30:
                t_note = time.time()
                say(f"  still listening ({det.hits} hit(s) so far)")
        if not down.is_set():                       # our own end: release the hold (docs/ble.md 6)
            try:
                st = await s.write(pl.REG_CTRL, bytes([pl.OP_STOP]), timeout=2)
                await s.close()                     # BYE
                await asyncio.sleep(0.2)
                say(f"released the pod (STOP answered {crp.STATUS_NAMES.get(st, st)}): it sleeps after 10 min of rest again")
            except crp.CrpError as e:               # the link went just now: nothing to release it over
                say(f"couldn't release the pod's hold ({e}); it clears at the pod's next sleep")
    finally:
        try:
            await link.close()
        except Exception:
            pass
    return det.hits


async def find(target, give_up):
    """Listen; whenever the link drops (asleep, out of range), scan until the pod is back."""
    hits = 0
    while not give_up():
        try:
            hits += await listen(target, give_up)
            if not give_up():
                say("the link dropped: the pod went to sleep, or out of range")
        except Exception as e:                      # no pod found, a connect that failed: scan again
            say(f"no connection: {type(e).__name__}: {str(e)[:150]}")
        waited = False
        while not give_up():
            try:
                link = await target.link()          # a scan, up to 10 s
            except Exception:
                link = None
            if link is not None:
                if waited:
                    beep(1320, 400)
                    say("the pod is back on the air: something just woke it")
                break
            if not waited:
                say("it isn't advertising: asleep, most likely. Jostle whatever might hold it; a long beep says it woke.")
            waited = True
    return hits


def selftest():
    """The detector on made-up samples: a pod at rest with a real gyro offset is silent, a tap and
    a slow turn are each one hit, and the face that is up is named."""
    import random
    rng = random.Random(7)
    ok = True

    def check(good, msg):
        nonlocal ok
        print(f"{'PASS' if good else 'FAIL'}  {msg}")
        ok = ok and bool(good)

    def rest(t, bias=(0.8, -3.3, 2.2), up=(0.0, 0.5, 10.1)):
        return {"t": t, "ax": up[0] + rng.gauss(0, 0.01), "ay": up[1] + rng.gauss(0, 0.01), "az": up[2] + rng.gauss(0, 0.01),
                "gx": bias[0] + rng.gauss(0, 0.5), "gy": bias[1] + rng.gauss(0, 0.5), "gz": bias[2] + rng.gauss(0, 0.5)}

    d = Detector()
    quiet = [d.feed(rest(k / 210)) for k in range(2000)]
    check(not any(quiet) and d.hits == 0 and d.up == "+z" and abs(d.g - 10.11) < 0.05,
          f"a pod at rest, lid up: no motion in 2000 samples, up is {d.up}, |a| at rest {d.g:.2f}")
    t = 2000 / 210
    tap = []
    for k in range(10):                             # a tap: |a| off by 0.6 m/s^2 for 50 ms
        s = rest(t + k / 210)
        s["az"] += 0.6
        tap.append(d.feed(s))
    check(all(x >= 1.0 for x in tap) and d.hits == 1, f"a tap (|a| off by 0.6 m/s^2) is motion, one hit ({d.hits})")
    for k in range(10, 500):                        # 2.3 s of rest, then a slow turn at 25 deg/s
        d.feed(rest(t + k / 210))
    turn = []
    for k in range(500, 540):
        s = rest(t + k / 210)
        s["gx"] += 25
        turn.append(d.feed(s))
    check(all(turn) and d.hits == 2, f"a slow turn (25 deg/s) after 2 s of quiet is a second hit ({d.hits})")
    d2 = Detector()                                 # a gyro with a 20 deg/s offset: still not motion
    biased = [d2.feed(rest(k / 210, bias=(20.0, -3.3, 2.2), up=(0.0, 0.5, -10.1))) for k in range(1000)]
    check(not any(biased) and d2.up == "-z", f"a 20 deg/s gyro offset at rest is not motion (the rest levels take it out); lid down reads {d2.up}")
    d3 = Detector()                                 # a nudge during the first second must not spoil the levels
    for k in range(BASE_N):
        s = rest(k / 210)
        if 50 <= k < 70:
            s["az"] += 2.0
            s["gx"] += 80
        d3.feed(s)
    later = [d3.feed(rest((BASE_N + k) / 210)) for k in range(600)]
    check(not any(later) and abs(d3.g - 10.11) < 0.05, f"a nudge during the first second doesn't spoil the rest levels (|a| {d3.g:.2f}, no false motion after)")

    # the whole path on the simulated pod (log_ble_sim.py): connect, the order, a stream, and a
    # normal end that releases the pod's session hold with STOP and BYE
    global say, beep
    import log_ble_sim as sim_mod
    said, real = [], (say, beep)
    say, beep = said.append, lambda freq, ms: None
    try:
        sim = sim_mod.Sim(seed=201)
        t0 = sim.clock()
        sim_mod.run_sim(sim, listen(sim_mod.SimTarget(sim, "ble"), lambda: sim.clock() - t0 > 6))
    finally:
        say, beep = real
    pod = sim.b.pods[0]
    check(pod.hold is False and len(pod.ble.cmd_log) == 1 and len(pod.ble.drain_heads) == 1 and not sim.b.connected
          and any("released the pod (STOP answered OK)" in x for x in said) and any("connected to" in x for x in said),
          f"on the simulated pod: connected, streamed, and a normal end released the hold (hold {pod.hold}, "
          f"STOPs the pod saw {len(pod.ble.drain_heads)}, still connected {sim.b.connected})")
    print("PASS" if ok else "FAIL")
    return ok


def main():
    if "--help" in sys.argv or "-h" in sys.argv:
        print(__doc__)
        return 0
    if "--selftest" in sys.argv:
        return 0 if selftest() else 1
    stray = [a for a in sys.argv[1:] if not a.startswith(tuple(f"--{k}=" for k in FLAGS))]
    if stray:
        sys.exit(f"unknown argument(s) {' '.join(stray)}: every flag is --name=value (see --help)")
    val = lambda name: next((a.split("=", 1)[1] for a in sys.argv if a.startswith(f"--{name}=")), None)
    seconds = float(val("seconds") or 1500)         # 25 min: about the pod's idle limit with the hold on
    target = log_ble.BleTarget(val("address"))
    t0 = time.time()
    quit_now = [False]

    def on_int(*_):                                 # first Ctrl+C: release the pod and leave; a second one kills it
        quit_now[0] = True
        signal.signal(signal.SIGINT, signal.default_int_handler)
    signal.signal(signal.SIGINT, on_int)
    give_up = lambda: quit_now[0] or time.time() - t0 >= seconds
    say(f"looking for the pod ({seconds:.0f} s, Ctrl+C when you have it)")
    hits = asyncio.run(find(target, give_up))
    say(f"done: {hits} hit(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
