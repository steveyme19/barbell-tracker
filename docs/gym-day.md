# Gym day: the pod on a real bar

The checklist for a gym session with the pod (roadmap phase 2). Its job is raw data: the app's
numbers are relative until phase 3 gives a reference. Written 2026-10-31 for the first session,
used 10-31 and 11-02.

**Current build (updated 2026-12-20):** the pod runs fw_build 11 (3b9f018, flashed 12-19 with
`firmware/flash.py`), which talks CRP (D45). The Pixel's app was built on 12-19 from the same code
(D44 to D49). They are built as a pair: an APK from before 11-04 can't talk to this pod, and this APK
can't talk to a pod flashed from `podlink-v1-final`. **But this APK and this pod have never run
together on record:** the 12-19 APK was only checked over DevTools (no pod), and the phone-and-pod
checks (11-07) ran on older builds of both. The home check below is their first run together. On
the phone the 10-31 and 11-02 sets were last replayed on 11-03's build (8 / 6 / 3 / 5 / 10 reps, both
deadlift sets 3); since then the node suite (parity, stopcue) checks the same code, but no one has
replayed them on the phone. Nothing on this build has been to a gym. An APK from 4a79eea (D50 and
D51, same pod protocol, so the same pair) was built 12-25 and is waiting for the Pixel on USB: install
it with `adb install -r` (keeps the stored sessions) before the gym, then replay. Don't install the
12-20 one (1154c47): D51 superseded it.

## Before leaving

- **Charge both.** Put the pod on USB the night before (`charging no` on the USB status line means
  full; 90 min awake is roughly 15 mAh of 400). It sat from 11-08 to 12-14 with only sleeps, and the
  last reading (4.04 V, 12-19) was on USB, which says nothing about the cell at rest. Charge the
  phone to 100%: the app keeps its screen on for the whole session.
- **Vibration on:** Settings > Sound & vibration > Vibration & haptics. The double buzz is how you
  know a set closed.
- **Pack:** a USB-C cable and a power bank (the real fix for any pod that a bump won't wake), a
  2.5 mm hex key and a paperclip (the reset pinhole is under the puck: take its 2 M3 screws out
  first), a fridge magnet, paper or a notes app.
- **Don't** use `o` or the phone's SLEEP mode 1 for the trip: only USB wakes the pod from those once
  the puck is on. In a bag it wakes at every bump and sleeps again about 10 min after it stops
  moving, so it may arrive awake; that's fine (a bump wakes it at any charge above the 3.30 V
  cutoff, D38).
- **Home check, the day before** (the first time this APK and this pod run together). Close the
  laptop's Bluetooth tools first: the pod takes one connection and keeps it while a client holds a
  session.
  1. Pod off USB, the app closed (the lid-down sleep waits while USB or a session holds the pod).
     Lay it lid-down and still: after about 6 s it sleeps with **3 blue blinks** (a sleep a bump
     wakes; the LEDs face the table, so you may only see the glow). Red 3 times would mean a sleep a
     bump won't wake: plug it in.
  2. Knock it to wake it (Start finding it in step 3 is the proof the bump wake works on the cell),
     then open the app. The pod button should read "Pod: BarPod-...". If it
     reads "Connect pod", tap it once. Don't tap it when it already names the pod: a tap switches
     it to "Pod: the nearest one" (that's only for a new pod; a second tap switches back).
  3. **Start session.** No banner should stay up. The big card reads "Ready. Do your first set."
     and doesn't change for a bump; open **Tools** instead: the live acceleration trace should jump
     when you knock the pod, and the sample count at the bottom should keep rising.
  4. Wait 20 s, then **End session**.
  - If Start says "No pod found", bump the pod firmly and Start again. If it says "Your pod didn't
    answer (another pod is nearby)", set the button to "Pod: the nearest one" and Start again.
  - Each launch of this APK logs a `triggerEvent` error before the page loads (12-19, probably
    older, never checked). If the app misbehaves at the gym, it's the first suspect.

## At the bar

1. **Test the bar's end faces** with the fridge magnet and wipe them. The puck needs flat, clean
   steel (about 4 kg sideways hold). Check the clearance to the J-hooks, uprights and walls at
   that end.
2. **Plates and collars first, then the pod** on the sleeve end. It sticks out past the sleeve, so
   it comes off for every plate change. Hold it in your hand or set it down still. Never leave it
   on the floor near a loaded bar.
3. **Phone** face-up on the pod's side of the bar, 1 to 2 m away, the app in front. Don't pocket
   it, don't switch apps (film on another device), no Bluetooth earbuds this time.
4. **Bump the pod, then Start session.** Type the exercise exactly: `Squat`, later `Deadlift`.
   Change it only after the last squat set's double buzz.
5. **Weight (lb)** for the next set once the previous set's card has appeared. Exercise and
   weight carry over from the last session, so retype the weight before the first set too.
6. **Stop at loss: clear it** so the field is empty (empty is off; it never shows 0). It starts at
   20 on a fresh install and keeps whatever was last typed, so it is probably armed. The stop buzz
   is new on a real bar. Its known false red (a still the newest samples made could anchor a rep
   wrongly: a synthetic deadlift read 41.9% live against 20.1% whole) is fixed in the code by D50,
   but not on the phone: the 12-19 build is from before it. And a live reading can still run over
   the most the set could have reached by then: by 2 to 7 points on the 10-31 sets (the squat cued
   15% at most 13.0%, the deadlift 10% at most 7.9%), by up to 15 on synthetic ones (D50's "what's
   left"). Keep it off until a build with D50 is on the phone. If you try it anyway, write down when
   it buzzed and whether the set really slowed that much.

## Every set

- **Before the first rep:** squat, stand still 2 s after the walkout; deadlift, the bar still on
  the floor 2 s before you grip it (see Deadlift below). Skip the old roll-the-bar gesture.
- **After the last rep:** squat, hold lockout 1 s, then walk in. Deadlift, leave the bar still on
  the floor for 2 to 3 s. Then **hands off the pod until the double buzz**, then take it off for
  plates. Touching it sooner adds a fake slow rep (a 10-31 test set did exactly this). The buzz
  comes 15 s after the bar's last motion, not the last rep: a clanging rerack, plates going on the
  same bar or someone leaning on the rack restarts the 15 s, so 20 s or more is normal.
- **Deadlifts:** lowered under control, no drops: the IMU clips at 8 g and the magnets can let go.
  Don't roll the bar between reps. More below.
- **The buzzes:** one short when the app finds the set's first rep, two short when the set closes
  (or when End closes one still open), two long for the stop at the loss target (only while Stop
  at loss is set). One short buzz and never a double means the app decided that movement wasn't
  a set (no card; it's kept as `drop-*.csv`): note it.
- **RPE:** decide it before looking at the phone, then type it on the set's card. 10 only for a
  true set to failure (squat only, safeties set). No deadlift sets to failure.
- **A "?" on the velocity loss** means the app doesn't trust that number. The line under the card's
  numbers says why: it names a gap ("data gap 0.3 s at 0:14", "link lost at ...", "pod restarted at
  ..."), or with none listed, "a gap in the data in or near the set" (D47) or "the data ended before
  the set did" (D49), then "velocity loss uncertain, no stop cue". The reps are still shown, but the
  set stays out of the load-velocity profile. Note it on paper with the set number. While a set's
  loss reads uncertain the app gives no stop buzz (D46: a false stop is worse than a missed one),
  but a "?" that only appears when the set closes (a gap after it, an early End) can follow a stop
  buzz that already went out.
- **Notes on paper:** anything odd (a set with no card within about 20 s, a missed rep, a
  phantom set), and the true rep count of every set: a card can be a rep short with no mark (an
  early End, below). **Don't tap "Not a set"**: it deletes the raw file. Since 10-31 a segment the
  app drops is saved anyway as `drop-*.csv`.

## Deadlift (updated 2026-11-03, D44)

Since D44 both filmed 11-02 sets read right against the video. The app reads raw today (no pod
calibration installed): set 1 -1/+3/+11%, set 2 +1/-4/+2% a rep (calibrated -1/+1/+6% and
+3/-2/-3%). That covers hands on the bar between reps or letting go (11-02's set 2, which logged no
set before), slow heavy pulls, a hitch at lockout and a grind through two stalls. What's left:
- Raw, a rep after a set-down that turns the sleeve can read about 11% high and 5 cm long (11-02
  set 1 rep 3: the accel's x/y bias), until a real calibration run (puck off) is installed.
- A heavy single reads right on synthetic sets calibrated, but raw about +15% (ROM +10 cm).
- Touch-and-go is synthetic only and only fast: slow touch-and-go, or touch-and-go after letting go
  of the bar, can miscount.

So:
- **Dead stops, hands on or off between reps:** both read right. Let go of the bar between reps if
  you want to; reset your grip as usual. Touch-and-go only fast, and check the count.
- **Before the first rep:** leave the bar still on the floor for 2 s before you grip it. A long setup
  with your hands on the bar and no still is corrected now, but the still is the cleaner start.
- **After the last rep:** as before, 2 to 3 s still on the floor, hands off the pod until the double
  buzz.
- **Film the sets** as for bench (below): the plate square to the camera, rim to rim, the whole set.
- **Read the closed card,** not the live numbers.

## Bench (added 2026-11-01, from synthetic sets: no real bench recording yet)

Since D43 (2026-11-01, still on synthetics) paused bench, heavy paused triples and singles, hard chest
bounces, soft reracks and a fumbled rerack read right on the card. What's left: fast touch-and-go
reps with a lockout pause read low (4 to 8% at 0.8 m/s, up to 14% on a 1 m/s warm-up); touch-and-go
with no lockout stop, or an ease-down out of lockout, can still read one rep 20% low or count the
unrack; a very soft chest touch can lose a paused single; and the live view is rougher than the
card. So:

- **Name:** `Bench` for touch-and-go, `Paused bench` for paused sets. Both track as bench, and separate
  names keep their load-velocity lines apart. A name without "bench" in it (Larsen, Spoto, floor
  press) is left to the sensor's machine or free-weight guess.
- **Safeties** below your lowest touch point. A knock the bar takes there (a jolt the gyro sees) is
  taken for the rerack and closes the set.
- **Unrack** with the smallest lift that clears the hooks (under 15 cm), carry, lock out, hold 1 to 2 s,
  and keep still for the last second before the first descent (no still at all before it: no card).
- **Bounce or pause as you like.** Chest pauses of 0.3 to 2 s and lockout breaths up to 8 s read
  right; a chest bounce is fine unless it twists the sleeve hard. On a paused rep let the bar settle
  into the chest (a touch that barely sinks can lose a paused single).
- **Touch-and-go:** stop at lockout about 0.5 s before each descent; don't ease down out of lockout
  without a stop (no stop: one rep can read 20% low; a short ease-down can count the unrack as a rep).
- **Tempo:** a 3 to 4 s lowering still gives no card. Lower in under 2 s for now.
- **Last rep:** hold lockout about 0.5 s, then rerack. Gently is fine now, and so is re-aiming after a
  missed hook. Then hands off the pod until the double buzz (about 15 s): only after a clanging rerack
  is 5 s enough; after a gentle one, taking it off sooner loses the last rep or adds one.
- **Read the closed card,** not the live numbers: while a paused rep is the newest it can show 36 to 50%
  low for a few seconds.
- **Missed rep:** the spotter takes it straight to the hooks, or lower it onto the safeties. Write
  "miss" and the true count.
- **Film every set** on a second phone propped so it can't move: the lens at bar height (between chest
  and lockout), square to the plate face on the pod's side (the plate looks round), the 1x lens,
  landscape, the highest frame rate. The whole plate rim to rim through the whole set (its 450 mm is
  the scale; on 10-31 only its top edge was in frame), its logo in view or a strip of tape near the
  rim. Start before the unrack, stop after the double buzz, say the set number.
- **Notes per set:** load, the true rep count, touch-and-go or paused (and about how long), lockout
  breaths, the card's count, anything odd (a bounce, a soft rerack, a missed hook, a spot).

## If something goes wrong

- "Pod link lost, reconnecting (the pod buffers 38 s).": **don't lift and don't End while it's
  up.** The pod holds 38 s from the last sample the phone got, and the banner shows a few seconds
  after the drop, so back within about 30 s of the banner, nothing is lost. Longer, and the start
  of the outage is gone for good: a set within 15 s of that hole gets a "?" (D47), and a set lifted
  entirely inside it is lost with no card. Ending while the link is down throws away whatever the
  pod hasn't sent yet.
- "Pod asleep (idle): bump the bar to wake it.": bump the bar and wait for the banner to clear,
  then another 20 s before the next set: the sleep reads as a gap, and a set that starts within
  15 s of it gets a "?". (With a session running the pod only sleeps after 30 min without motion.)
- "Pod asleep (low battery): charge it over USB.": the 3.30 V cutoff. Only USB brings it back (a
  reset just blinks red 3 times and it sleeps again), so run it off the power bank for the rest
  of the session.
- "Pod asleep (IMU lost): plug in USB or press its reset button.": plug it into the power bank;
  once it streams again you can unplug it (an awake pod runs on). The reset pinhole is under the
  puck (2 M3 screws, the 2.5 mm key). Press once: a double press enters the bootloader, where it
  won't stream or show in the app. One more press should leave it (the usual for this bootloader,
  not checked on this pod); if not, it waits for the laptop and `firmware/flash.py`.
- "Pod battery low: charge it after this session." is only a warning.
- The app died: bump the pod, reopen the app and tap Resume. Finished sets are already saved; the
  set in progress when it died is lost, so redo it. If it died before the first set closed there
  is no Resume: just Start a new session. A card that reads "Kept as stored: ..." after a Resume is
  a set the app couldn't bring back (the reason follows the colon); it is kept, not lost (D48), but
  it has no RPE box: write its RPE on paper.
- The pod fell: check the case. Cracked or swollen means stop using it (a LiPo).

## After

**End session after the last set's double buzz, with no link banner up, and before you take the pod
off.** Ending any time before that buzz can cut the set off: its loss may get a "?" and stay out of
the profile (D49), or its last rep may simply be missing (your paper count catches that). On a build
with D51 a "?" marks most of those, but not a deadlift rep the app hasn't found yet: with hands on
the bar between reps it finds the last one only once the bar is back on the floor (about 2 s after the
lockout on a slow lowering). Taking the pod off first
and then ending can close the handling as one more segment, usually just a `drop-*.csv`, sometimes a
stray card with a "?" that isn't a real set. Before the buzz it can also give the real last set a "?"
(D51: the pod lifted and laid down can read like one more rep; the reps stay right). If no double buzz comes
within about 20 s of the bar going still, the segment closed with no reps: note it and End. Bring the
phone back to the laptop; the session folder is
`/sdcard/Documents/BarTracker/session-<stamp>/` (set CSVs, `drop-*.csv`, `session.csv`,
`pod.json`, `link.json`), pulled into `analysis/data/` (P2).

## Known limits this session (not bugs to chase at the gym)

- Since D40 (after the 10-31 session) bar lifts use the gyro-tracked vertical and anchor each
  rep on its turnarounds, so touch-and-go squats and floor-to-floor deadlifts count without a
  still between reps. Still: leave the bar still for 2 to 3 s after the last rep (the set's end
  anchor), and hands off the pod until the double buzz.
- No pod calibration is applied yet (the app can since D42: `calib_pod.py`, then `--install` and a
  rebuild); squat MCV reads about 3% high against video (D40), and only 0.3 of that is the pod's scale.
  11-01's estimate pins z, which barely matters on the bar: keep recording raw.
- Seen on 10-31: the pod ran 40 min on its cell (4.06 V throughout), the camera in front of the
  app cost nothing (0 lost), one set lost 72 samples (flagged). On the bench 11-07, on that day's
  builds (before the 11-10 link cleanup, fw_build 11 and the plugin's give-up): the app on the Pixel
  with its screen off for 25 s, and the pod's planned sleep-and-reset mid-session with the app back
  by itself 15 s later, nothing lost; a 40.7 min laptop Bluetooth soak, 0 gaps. Not run on this
  build's APK yet. Untested in the app: a radio dropout with the pod awake (the 38 s ring resume was
  only checked from the laptop and Chrome), and long screen-off stretches.
- A gentle pickup may not wake a sleeping pod (11-07: a slow hand lift didn't; D26's threshold).
  Bump it firmly, and wait for the banner to clear before the first set. The bump wake on the cell
  below 3.50 V (D38's 12-18 reversal) hasn't been bench-checked; the home check covers it above
  that.
