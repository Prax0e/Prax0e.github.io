---
title: "Most of my faults were not faults"
date: 2026-12-31
tags: [Hardware, Fault Injection, Statistics]
excerpt: "A voltage-glitch campaign that looked like a 30% fault rate was really 1.3%. The chip resetting is not the chip computing the wrong answer, and a best setting picked from thousands of noisy points is not a measurement. This is the statistics of glitching, done on a campaign I simulated so every number is checkable."
cover: /images/glitch-statistics/glitch-statistics-cover.svg
coverAlt: "Headline fault rate 30.1 percent, of which resets and noise are 28.8 percent and real controlled faults only 1.29 percent"
---

Voltage glitching has a satisfying story. You dip the power rail for a few nanoseconds at just the right moment, a security check that should have failed instead passes, and you are through. The demos are great. What the demos skip is that most of the work is not causing a glitch, it is deciding whether the thing you just saw was a glitch at all, or the chip falling over, or the noise floor, or your own measurement setup talking to itself.

This is a field note on that second part, the statistics. I did not glitch a real chip for it. I do not own the bench to do fault injection properly yet (no oscilloscope, which is the honest reason), so instead I wrote a small simulator of a glitch campaign, with the usual traps built in, and then analysed it the way you would analyse a real one. Because the data is synthetic I know the ground truth, which is exactly what you never have on the bench, and that makes it a good teacher. Every number below comes out of running the simulator, and the code is linked at the end so you can run it yourself.

{% note "warning" %}
The campaign here is a model, not a capture from hardware. It is built to reproduce how glitch statistics mislead you, not to characterise any specific chip. The lessons (separate your outcome classes, do not trust a max-picked best point, watch for confounds, subtract a control) carry straight over to real data. The specific percentages are properties of my simulator and nothing else.
{% endnote %}

## The setup the model pretends to be

The simulated target is a board running a trivial workload: read a sequence number, compute a predictable value, reply over UART with the value and a CRC. A crowbar dips the 3V3 rail. The sweep walks three knobs, the way a real overnight campaign does:

```text
depth   : 1.5 to 2.5 V   (the voltage the rail dips to; lower = deeper)
width   : 40 to 200 ns
offset  : 600 to 1600 ns after a trigger
8 attempts per point, 2079 points, 16632 attempts total
```

The ground truth I baked in, which the analysis is supposed to recover: a real fault needs the dip to land in a narrow time window near 1050 ns *and* a depth sweet spot near 1.8 V. Too shallow and nothing happens. Too deep and the chip just resets. One probe fixture couples well, the other barely. Hold those facts; the whole point is how easy it is to get a confident answer that contradicts every one of them.

## Trap one: a reset is not a fault

The first number anyone quotes is the fault rate, and the lazy definition of fault is "any attempt where the device did not reply normally." By that definition this campaign has a 30.1% fault rate. That number is wrong in the way that matters, because it lumps together outcomes that mean completely different things.

An attempt can end four ways, and only one of them is useful to an attacker:

- the device **replies with the correct value**: nothing happened
- the device **does not reply at all**: it reset, or hung. Safe failure. The chip restarted, it did not do anything wrong
- the device **replies but the CRC is garbage**: the frame got mangled in transit, not a computation fault
- the device **replies, cleanly, with the wrong value**: this is the real thing, a controlled fault, the computation was corrupted and the device kept running

Split the same 16632 attempts by what actually happened and the 30.1% falls apart:

<figure>
  <img src="/images/glitch-statistics/fault-decomposition.svg" alt="A bar of all 16632 attempts: 69.9 percent clean replies, then the 30.1 percent reported as faults broken into resets and no-reply 21.5 percent, stale late replies 4.8 percent, bad-CRC frames 2.5 percent, and real controlled faults only 1.29 percent.">
  <figcaption>The 30.1% headline, decomposed. Four fifths of it is the chip resetting.</figcaption>
</figure>

The resets and no-reply attempts alone are 21.5%. Bad-CRC frames are another 2.5%. And there is a sneaky category: 4.8% are **stale replies**, where an attempt right after a reset returns the *previous* reply, arriving late. A naive parser compares that late value against the current expected value, sees a mismatch, and records a fault. It is not a fault. It is last round's correct answer showing up a beat late.

Strip all of that out and the real controlled-fault rate is **1.29%**, 214 attempts out of 16632. That is a factor of twenty-three smaller than the headline. Both numbers are computed from the same log; the only difference is refusing to call a reset a fault.

## Trap two: the best setting that was not

Once you have a fault rate per point, the obvious move is to pick the point with the highest rate and call it the best setting for the next campaign. The simulator's best point, chosen that way, is depth 1.8 V, width 180 ns, offset 1050 ns, with a fault rate of **88%**. Seven faults out of eight attempts. You would absolutely write that down and build the next study around it.

Then you repeat that exact setting 200 times, and it gives 46.5%.

<figure>
  <img src="/images/glitch-statistics/regression-to-mean.svg" alt="Two points with 95 percent confidence intervals. The 8-attempt max-picked point sits at 88 percent with an interval from 53 to 98 percent. The 200-attempt repeat of the same point sits at 46.5 percent with an interval from 39.7 to 53.4 percent.">
  <figcaption>The same setting. Eight attempts said 88%, two hundred said 46%. The 88% was never real.</figcaption>
</figure>

Two things went wrong and they compound. First, 7 out of 8 is a tiny sample, and its 95% confidence interval runs from 53% to 98%. An interval that wide is not a measurement, it is a shrug. Second, and worse, I did not pick a random point, I picked the *maximum* over 2079 of these noisy little eight-shot estimates. Selecting the maximum of thousands of noisy numbers is biased upward by construction: even if every point were identical, chance alone hands a few of them a high score, and the max is guaranteed to be one of those lucky ones. So the reported best is systematically inflated, and the "amazing" 88% regresses to the real 46% the moment you measure it honestly.

The fix is boring and non-negotiable: you confirm a candidate setting on fresh attempts, with enough of them to carry a tight interval, before you believe any rate attached to it.

## Trap three: the knob you were not turning

Here is the one that actually scares me, because the conclusion looks data-driven and is completely backwards. Group the effect rate by probe fixture. Fixture F1 shows effects on 50.4% of attempts. Fixture F2 shows 5.8%. Tempting reading: F1 is the good fixture, use it.

Except the two fixtures never covered the same ground:

<figure>
  <img src="/images/glitch-statistics/fixture-confound.svg" alt="A depth axis from 1.5 to 2.5 volts. Fixture F1 covers only the deep region 1.5 to 2.0 volts with a 50.4 percent effect rate. Fixture F2 covers only the shallow region 2.1 to 2.5 volts with a 5.8 percent effect rate. The two ranges do not overlap.">
  <figcaption>F1 only ever ran deep dips, F2 only ran shallow ones. Fixture and depth are the same variable here.</figcaption>
</figure>

Because the sweep was re-clipped partway, F1 only ever ran the deep dips and F2 only ran the shallow ones. Deep dips cause more disturbance regardless of fixture. So is the 50.4% because F1 is better, or because F1 happened to run the deep end where everything misbehaves? You cannot tell from this data, because the experiment never varied fixture and depth independently. They are confounded, and any statement of the form "F1 faults more" is really "deep dips fault more, and also F1, we cannot say in what proportion." The only cure is in the design: vary one thing at a time, or at least balance the two so each fixture sees the full depth range.

## Trap four: no control, no baseline

Last one, quick but load-bearing. Run the campaign with the glitch *disabled*, same everything else. If those glitch-off attempts show effects, that effect rate is your baseline noise, and it has to be subtracted from everything before you claim the glitch did anything. My controls come in at 0.5%. Small, but it means a point sitting at 1% "fault rate" is barely above the noise and probably nothing. Without the control you would never know where the floor is. A campaign with no glitch-off control is not interpretable, full stop.

## What the data actually supports

Strip the four traps away and the same log that "proved" a 30% fault rate at an 88% best setting says something much narrower and much truer. Real controlled faults happen about 1.3% of the time overall. They are not spread across a wide forgiving window; they cluster hard around one offset:

<figure>
  <img src="/images/glitch-statistics/timing-window.svg" alt="Counts of real controlled faults by glitch offset. Near zero out at 600 and 1600 nanoseconds, rising to a sharp peak around 1000 to 1100 nanoseconds.">
  <figcaption>Where the real faults live. Timing is not loose, it is the whole game.</figcaption>
</figure>

Nearly all of them land between 950 and 1150 ns, peaking at 1050, exactly the window I hid in the model. The honest conclusion is the opposite of the loose-window story: timing is critical, there is a real depth sweet spot near 1.8 V rather than "deeper is better," and the true best-point fault rate is somewhere around 45%, not 88%. That is still a useful target for a follow-up, but only because it survived being measured twice.

If I compress the method into a checklist for reading any glitch campaign, mine or otherwise:

- **Classify every outcome.** Reset, hang, garbled reply, stale reply, and real wrong-but-valid answer are five different things. Only the last is a fault. Count them separately or your top-line number is fiction.
- **Never trust a max-picked point.** Re-run your candidate on fresh attempts, enough to get a tight confidence interval. Report the interval, not just the rate.
- **Hunt for confounds.** If two variables always moved together, you measured their sum, not either one. Balance the sweep so each setting is seen across the others.
- **Always run a glitch-off control** and subtract its baseline before claiming an effect.
- **State what the result cannot tell you.** A rate measured on one board, one firmware, one temperature is about that board. It is a bound set by your effort, not a law.

None of this needs an oscilloscope. It needs the discipline to not let a dramatic number through the door until it has been measured twice and had its reset count subtracted. The glitch is the easy part. Not fooling yourself about what it did is the job.

This follows on from the [secure-boot write-up](/secure-boot-verify-install/), where the bug was in the code; here it is in the measurement. The next one swings back to hardware: catching a microcontroller that is lying about which part it is, by asking the silicon directly instead of trusting the printed label.

## References

- Riscure and others have long made the point that a no-response outcome and a controlled fault are different events; any serious fault-injection methodology separates them.
- On max-selection bias and regression to the mean, any treatment of the "winner's curse" in multiple comparisons applies directly: picking the maximum of many noisy estimates overstates it.
- On confounding and the need for controls, standard design-of-experiments texts. The glitch-off control is just a negative control by another name.
