---
title: "Beyond the payload: reverse-engineering CRC and message counters in automotive CAN-FD"
date: 2026-12-31
tags: [Automotive, CAN-FD, CRC]
excerpt: "Two changing bytes at the tail of a CAN-FD frame that looked like a CRC, and the discipline not to call it one until the whole capture agreed. The hard part was never the polynomial. It was working out what the CRC quietly covers."
cover: /images/canfd-crc-reversing/canfd-crc-reversing-cover.jpg
coverAlt: "The trailing bytes of a 64-byte CAN-FD frame highlighted, with a 16-bit CRC field and a rolling counter"
---

Most CAN work stops at the payload. You find the DBC, decode the signals, watch a byte climb as the throttle opens, and call it understood. But the payload is only half the story. The other half is how the receiving ECU decides whether to *trust* that payload, and that logic lives in the last few bytes of the frame, where nobody looks.

This is a field note on exactly those bytes. I had a 64-byte CAN-FD frame with two bytes that looked like an application CRC and one byte that looked like a counter. This is the process of confirming it, dead ends included, because the dead ends are where the real method lives. The short version: it is CRC-16/CCITT-FALSE, but the thing that made it finally fall was realising *what* it covers, not *which polynomial* it uses.

{% note "warning" %}
Everything here was done on an isolated bench capture, with authorisation. Never inject experimental frames onto a live vehicle or production bus, especially anything near steering, braking, propulsion or battery management. The capture shown below is an anonymised, self-contained sample: the CAN ID `0x123` is a placeholder and the payloads are synthetic, but every CRC in the tables is real. Compute CCITT-FALSE over the inputs described and you get the printed bytes.
{% endnote %}

## Why an ECU bothers with a second CRC

Before any reverse engineering, it helps to know why this field exists at all, because that shapes what you are looking for.

A modern vehicle is a distributed system where a sensor ECU and an actuator ECU may be several hops apart, separated by gateways that route, buffer and sometimes reformat frames. Functional-safety standards (ISO 26262) push designers to detect a whole class of communication faults end to end: a frame that is corrupted after the link-layer check, a frame that is stale, a frame that is repeated, a frame that is delivered out of order, or a frame that was meant for a different signal path and landed here by a routing bug. The CAN controller's own CRC cannot catch most of those, because it is regenerated hop by hop and says nothing about freshness or ordering.

The industry answer is an application-layer wrapper, most commonly AUTOSAR's **End-to-End (E2E) protection**. The pattern is always the same three ingredients: a **CRC** over the data for corruption, a **counter** that increments every send for freshness and ordering, and a **Data ID** that ties the check to a specific message so a valid frame cannot be replayed onto a different slot. When you see two suspicious bytes plus an incrementing byte at the tail of an automotive frame, E2E is the hypothesis to hold in mind. It is not the only possibility, but it is the prior.

## Two CRCs, and why only one is interesting

CAN-FD actually has a CRC already, so it is worth being precise about which one we are chasing.

The **link-layer CRC** is part of the frame on the wire. CAN-FD widened it from classical CAN's 15-bit field to two sizes: a **CRC-17** for data phases up to 16 bytes, and a **CRC-21** for larger payloads, selected automatically by the length. A 64-byte frame (the maximum, encoded as DLC 15 with the bit-rate-switch set so the data phase runs faster) uses CRC-21. The controller generates it on transmit and verifies it on receive, and it never appears in `candump` output. It protects the frame for exactly one hop and is invisible to software.

The **application-layer CRC** is the interesting one. The ECU firmware computes it over some portion of the payload and writes it *into* the payload, as ordinary data bytes. Because it is software, every parameter is a free variable:

- polynomial
- initial value
- input reflection (`refin`) and output reflection (`refout`)
- final XOR
- the byte order the result is stored in
- and, hardest of all, **which bytes are fed into it**

Two ECUs can both advertise "CRC-16" and produce completely unrelated values because their coverage or their constants differ. Identifying the polynomial is maybe 10% of the work. Coverage and storage are the other 90%, and this frame was a clean lesson in why.

## The frame

The traffic, anonymised:

```text
CAN ID        : 0x123   (placeholder)
Payload       : 64 bytes (CAN-FD, DLC 15)
Bytes 0–57    : application data
Bytes 58–59   : application CRC   (suspected, at first)
Byte 60       : rolling counter   (suspected, at first)
Bytes 61–63   : 00 00 00 (reserved / padding)
```

The tail of a run of consecutive frames (bytes 58 to 63):

```text
C8 45 10 00 00 00
7F 38 11 00 00 00
6B D4 12 00 00 00
B3 5E 13 00 00 00
58 0B 14 00 00 00
54 52 15 00 00 00
C4 FF 16 00 00 00
58 C0 17 00 00 00
```

Byte 60 gives itself away: `10 → 11 → 12 → 13 …`, a clean +1 per frame, wrapping at `0xFF`. That is an 8-bit rolling counter. Bytes 58 and 59 change every frame and change unpredictably, which is consistent with a CRC riding on a changing payload but equally consistent with a dozen other things, so they stayed *suspected* until the maths backed it up. And I refused to guess byte order: `C8 45` is either `0x45C8` (little-endian) or `0xC845` (big-endian), and guessing wrong wastes an afternoon.

## Capturing it

Nothing exotic. A CAN-FD interface (PCAN-FD or any SocketCAN adapter), an isolated bench, Linux.

Bring the interface up in FD mode, with a nominal bitrate for the arbitration phase and a faster data bitrate for the payload:

```bash
sudo ip link set can0 down
sudo ip link set can0 type can \
    bitrate 500000 dbitrate 2000000 fd on
sudo ip link set can0 up
```

Those two bitrates are placeholders and must match the bus, or you get error frames and nothing useful. Then log, with `-L` for the timestamped format that round-trips cleanly:

```bash
candump -L can0 > canfd_capture.log
# optionally narrow to the ID of interest:
candump -L can0,16E:7FF > canfd_capture.log
```

A `candump -L` line looks like this (truncated for width):

```text
(1000.000000) can0 123##1A00001800000000...C84510000000
```

The parts are: a receive timestamp in parentheses, the interface, then `id##flags+data`. The double hash marks it as a CAN-FD frame, and the single nibble right after it is the FD flags byte, where bit 0 is BRS (bit-rate switch) and bit 1 is ESI (error-state indicator). A `1` there means BRS was set, which is normal for a payload sent at the faster data rate. Everything after that nibble is the 64 payload bytes in hex. Keeping the timestamps matters later, because the *rate* a counter advances at is itself a clue to what triggers it.

## Isolating the counter

Before touching the CRC, pin down the counter, because a counter you understand is a constant you can control while you vary everything else.

```python
def analyse_counter(frames, idx=60):
    values = [f[idx] for f in frames]
    anomalies = []
    for prev, cur in zip(values, values[1:]):
        step = (cur - prev) & 0xFF          # modular, so wrap reads as +1
        if step != 1:
            anomalies.append((prev, cur, step))
    return values, anomalies
```

Across the capture the step is `1` every time, including across a `0xFF → 0x00` wrap when the capture is long enough to include one. On a real bus the `anomalies` list is where the interesting behaviour shows up: a step of 0 is a repeated frame, a step greater than 1 is a dropped frame or a receiver that missed one, and a reset to a fixed value usually marks an ECU restart. Those are exactly the events a receiver is supposed to notice, so logging them is half the counter's security story already.

What a passive capture cannot tell you is *why* the counter advances: per transmission, on a fixed time base, or synchronised to another ECU. The timestamps help (a counter that tracks a 10 ms cycle is doing something different from one that tracks every send), but confirming it needs active testing on the bench, not a capture. I keep that question open rather than guessing.

## The method that matters: differential CRC solving

Here is the mistake most write-ups make. They take one frame, brute-force CRC parameters until something matches the two stored bytes, and declare victory. With a 16-bit field that is a one-in-65,536 chance of a coincidental match *per hypothesis tested*, and a parameter sweep tests far more than 65,536 hypotheses. You will always find a "match." It means nothing.

The fix is to stop testing one frame and start testing the *relationship between frames*. A CRC is affine over GF(2). For a fixed polynomial and reflection setting,

```text
CRC(m) = A(m) XOR K
```

where `A` is a linear function of the message `m`, and `K` is a constant that absorbs the initial value and the final XOR. Linearity is the lever: take two messages of the same length and the constant cancels.

```text
CRC(m1) XOR CRC(m2) = A(m1) XOR A(m2) = A(m1 XOR m2)
```

So for each candidate `(polynomial, refin, refout)` I compute `A` with init = 0 and XOR-out = 0, and check whether the *difference* of two stored CRCs equals `A` of the *difference* of the two messages. I never need to know the real init or final XOR to rule a polynomial in or out. Run it across many frames with differing payloads and the surviving set collapses: a real polynomial survives every pair, a coincidence survives one or two.

A compact version of the solver:

```python
def _reflect(b, width):
    return int(f'{b:0{width}b}'[::-1], 2)

def A(data, poly, refin, refout):      # CRC with init=0, xorout=0
    crc = 0
    for b in data:
        crc ^= (_reflect(b, 8) if refin else b) << 8
        for _ in range(8):
            crc = ((crc << 1) ^ poly) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return _reflect(crc, 16) if refout else crc

def solve(frames, coverage, order="little"):
    msgs   = [coverage(f) for f in frames]
    stored = [int.from_bytes(f[58:60], order) for f in frames]
    survivors = []
    for poly in range(0x10000):
        for refin in (0, 1):
            for refout in (0, 1):
                a0 = A(msgs[0], poly, refin, refout)
                if all((A(msgs[i], poly, refin, refout) ^ a0) == (stored[i] ^ stored[0])
                       for i in range(1, len(msgs))):
                    survivors.append((hex(poly), refin, refout))
    return survivors
```

`coverage` is a function that extracts the bytes you believe are fed to the CRC. That one argument is the whole ballgame, as it turned out.

## The dead ends (this is the useful part)

I ran the solver across every frame in the capture, trying each coverage I could justify:

```python
covers = {
    "data":              lambda f: f[0:58],
    "data+ctr":          lambda f: f[0:58] + f[60:61],
    "ctr+data":          lambda f: f[60:61] + f[0:58],
    "data+reserved":     lambda f: f[0:58] + f[61:64],
    "data+ctr+reserved": lambda f: f[0:58] + f[60:64],
    "frame, crc zeroed": lambda f: f[0:58] + b"\x00\x00" + f[60:],
    "canid+data (BE)":   lambda f: bytes([0x01,0x23]) + f[0:58],
    "canid+data (LE)":   lambda f: bytes([0x23,0x01]) + f[0:58],
}
```

For each of those, both byte orders, all four reflection combinations, every one of the 65,536 polynomials, with the init/XOR constant free. I also tried truncated IEEE CRC-32 (high and low words) and plain additive checksums with and without the counter.

**Zero matches. Across all of them.** For a while I was convinced the field was keyed, a truncated MAC, or computed over a non-contiguous set of signal bytes I could not see without the firmware.

The breakthrough came from a property of my own method rather than from another guess. The differential cancels any **constant prefix**, because a fixed run of bytes before the variable data just drives the register to a fixed state, and a fixed state folds into `K`. In other words, if the CRC were CCITT over `[some constant] + data`, my `data` coverage would already have found it, because the constant would have been invisible to the differential. It did not find it. Therefore the constant, if one existed, was not a prefix.

An **appended constant** behaves differently. After the variable data the register is in a data-dependent state, and clocking a constant suffix through it applies more rounds from that varying state. That is *not* absorbed by `K`, and crucially it is *not* reproduced by running the differential over the un-suffixed data, because the extra rounds change the result. None of my coverage hypotheses had put anything after the counter. That was the gap.

So I tried `data (0–57) + counter + <two mystery bytes>` appended, and asked what two bytes an automotive ECU would append. The answer the E2E prior had been pointing at the whole time: a **Data ID**, and the natural value for it is the message's own CAN ID.

With the counter and a two-byte Data ID appended, the solver stops being ambiguous:

```text
>>> solve(frames, lambda f: f[0:58] + f[60:61] + bytes([0x23, 0x01]))
[('0x1021', 0, 0)]
```

One survivor across the whole capture: polynomial `0x1021`, no reflection. That is CCITT-FALSE, and now there is no coincidence left to explain away.

## The confirmed algorithm

| Parameter | Value |
|---|---|
| Polynomial | `0x1021` |
| Initial value | `0xFFFF` |
| Reflect in / out | none / none |
| Final XOR | `0x0000` |
| Coverage | bytes 0–57 **+** byte 60 (counter) **+** Data ID as two bytes, little-endian |
| Data ID | the message's CAN ID (here the placeholder `0x0123` → `23 01`) |
| CRC storage | little-endian, bytes 58–59 |

That is a textbook AUTOSAR E2E-*style* protection: CCITT-FALSE, a message-slot identifier folded in, and the rolling counter inside the checked region. The exact byte ordering (data, then counter, then the appended Data ID) is the one that empirically validates, rather than a claim of conformance to a specific numbered profile. The Data ID is derived directly from the CAN ID, low byte first.

<figure>
  <img src="/images/canfd-crc-reversing/canfd-crc-construction.svg" alt="A 64-byte CAN-FD frame split into application data (bytes 0 to 57), a 16-bit little-endian CRC (bytes 58 to 59), an 8-bit counter (byte 60) and reserved bytes 61 to 63. Below it, the CRC input is assembled as data plus counter plus the CAN ID as a little-endian Data ID, fed into CRC-16/CCITT-FALSE, and the result stored back at bytes 58 to 59.">
  <figcaption>The field layout, and what actually feeds the CRC: data, then the counter, then the CAN ID as a little-endian Data ID.</figcaption>
</figure>

```python
def crc16_ccitt(data, poly=0x1021, init=0xFFFF):
    crc = init
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ poly) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc

def expected_crc(frame, can_id):
    data    = frame[0:58]                                     # application data
    counter = frame[60:61]                                    # rolling counter
    data_id = bytes([can_id & 0xFF, (can_id >> 8) & 0xFF])    # CAN ID, little-endian
    crc = crc16_ccitt(data + counter + data_id)
    return bytes([crc & 0xFF, (crc >> 8) & 0xFF])             # stored little-endian
```

### Worked example

Take the first sample frame, CAN ID `0x123`. The 61-byte CRC input is the 58 data bytes, then the counter `10`, then the Data ID `23 01`:

```text
A0 00 01 80 00 00 00 00 40 3F 00 00 00 00 00 00
00 00 00 00 40 00 00 00 00 00 00 00 00 00 00 00
00 10 00 00 00 00 00 00 00 00 00 00 00 00 00 00
00 00 00 00 00 00 00 00 00 00   10   23 01
```

`crc16_ccitt(...) = 0x45C8`, stored little-endian as `C8 45`, which is exactly the bytes at offsets 58 and 59.

### Validation across the capture

| Counter | data[0:4] | Stored (58–59) | Calculated |
|---|---|---|---|
| `0x10` | `A0 00 01 80` | `C8 45` | `C8 45` |
| `0x11` | `A0 01 01 80` | `7F 38` | `7F 38` |
| `0x12` | `A0 00 02 80` | `6B D4` | `6B D4` |
| `0x13` | `A0 02 01 80` | `B3 5E` | `B3 5E` |
| `0x14` | `A0 00 01 80` | `58 0B` | `58 0B` |
| `0x15` | `A0 01 02 80` | `54 52` | `54 52` |
| `0x16` | `A0 03 01 80` | `C4 FF` | `C4 FF` |
| `0x17` | `A0 00 01 80` | `58 C0` | `58 C0` |

Every frame matches, across varying payloads and a full counter sweep. The negative control matters just as much: feed the *wrong* Data ID (`0x124`) and every frame fails (frame 0 computes `5F DC` instead of `C8 45`), so the match is not a degenerate "any input works" artefact. The Data ID is genuinely part of the computation, and it genuinely is the CAN ID.

## Reproduce it yourself

The whole thing is one standalone script: parse a `candump -L` log, pull the frames for one ID, check every CRC, and flag counter anomalies. No third-party packages.

```python
#!/usr/bin/env python3
import re, sys

def crc16_ccitt(data, poly=0x1021, init=0xFFFF):
    crc = init
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ poly) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc

def expected_crc(frame, can_id):
    data_id = bytes([can_id & 0xFF, (can_id >> 8) & 0xFF])
    crc = crc16_ccitt(frame[0:58] + frame[60:61] + data_id)
    return bytes([crc & 0xFF, (crc >> 8) & 0xFF])

LINE = re.compile(r'\(([\d.]+)\)\s+\S+\s+([0-9A-Fa-f]+)##.(\S+)')

def parse(path, want_id):
    frames = []
    for line in open(path):
        m = LINE.search(line)
        if m and int(m.group(2), 16) == want_id:
            frames.append((float(m.group(1)), bytes.fromhex(m.group(3))))
    return frames

def main(path, can_id):
    frames = parse(path, can_id)
    print(f"{len(frames)} frames on 0x{can_id:X}")
    bad = prev = 0
    for i, (ts, f) in enumerate(frames):
        if len(f) != 64:
            continue
        ok = expected_crc(f, can_id) == f[58:60]
        bad += not ok
        if i and (f[60] - prev) & 0xFF != 1:
            print(f"  counter jump at {ts:.3f}: {prev:#04x} -> {f[60]:#04x}")
        prev = f[60]
        if not ok:
            print(f"  CRC mismatch at {ts:.3f}: stored {f[58:60].hex()} "
                  f"calc {expected_crc(f, can_id).hex()}")
    print("all CRCs valid" if not bad else f"{bad} CRC mismatches")

if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2], 16))   # ./verify.py canfd_capture.log 123
```

Point it at a log and it either confirms the model silently or tells you exactly which frame and which field broke it. That second behaviour is the useful one on the bench: once you *have* the model, the same script becomes a live integrity monitor and a fuzzing oracle.

## Cross-checking against the DBC

A reverse-engineered layout is a hypothesis until something independent agrees with it. Here I was later able to check the recovered field positions against the vehicle's own signal database.

The database agrees exactly. Every CRC signal in it is declared with a start bit of **464 and a length of 16**, and every message counter with a start bit of **480 and a length of 8**. Bit 464 is byte 58 and bit 480 is byte 60, so those are the same offsets I had pulled from raw traffic. The signals are also marked `@1+`, which in DBC notation means little-endian (Intel) byte order and unsigned, matching the storage order I had to discover the hard way. The last three bytes (61 to 63) are declared as nothing, which is why the captured tail always showed `00 00 00`. So the structural half of the finding, *where* the CRC and counter live and how the CRC word is stored, is no longer inference.

Two things the database notably does *not* settle, which is worth being precise about:

- **It does not specify the algorithm.** The format supports a per-signal function-type attribute that can tag a field as a CRC, a Data ID, a 16-bit counter and so on (the enumeration literally lists `CRC-8`, `CRC-8-SAE_J1850`, `CRC-32`, `DataID`, `MsgCounter16` and more). In this file none of the integrity signals actually carry that tag, and there is no stored polynomial, init value or Data ID. A couple of CRC signals even carry a boilerplate comment referencing an SAE J1850 checksum, but J1850 is a *CRC-8* and cannot occupy a 16-bit field, so that comment is an artefact, not a spec. The algorithm came from the capture validation, not from the database.
- **The specific message is absent from this version of the database.** Neighbouring IDs are present; this exact frame's is not. So the database corroborates the *convention* every message on this bus follows, not this one frame.

That is a clean division of evidence: the capture analysis proved the algorithm, the database proved the layout. Neither alone would have been enough to publish with confidence. For what it is worth, the shape (CCITT-FALSE, 8-bit counter, 16-bit Data ID) lines up most closely with AUTOSAR E2E Profile 5, which also uses CRC-16/CCITT and an 8-bit counter, though I would not claim byte-for-byte conformance without the configuration.

## Why this matters for security

Now that the algorithm is known, the tempting conclusion is "the bus is protected." It is not, and knowing *exactly* how it is built is what tells you why.

A CRC detects *accidental* corruption. It is not a MAC, and there is no key. The instant you know the algorithm, which is the entire point of the exercise above, you can compute a valid CRC for any payload you like. Here it is worse than the generic case, because the one piece of per-message "identity" in the construction is the Data ID, and the Data ID *is the CAN ID*, printed on the arbitration field of every single frame. There is nothing an attacker does not already have. Forge a payload, set the next counter value, recompute CCITT over `data + counter + <CAN ID, LE>`, and the frame is indistinguishable from genuine to any receiver relying on this field.

The counter is the more interesting half. It is inside the CRC's coverage, so it cannot be tampered with independently of the CRC, which is good. And a rolling counter genuinely helps a receiver spot replays, drops and reordering. But its value as a control depends entirely on the receiver:

- **Counter width.** Eight bits wraps every 256 messages. On a 10 ms cycle that is under three seconds, so the replay window a receiver must tolerate is short, but it exists.
- **Accepted window.** A receiver that accepts any counter "ahead" of the last one it saw, within a generous margin, is far weaker than one that demands exactly +1.
- **Timeout and reset behaviour.** If the receiver silently resynchronises to whatever counter it sees after a gap, an attacker can create that gap (bus-off, flood, or simply arriving first after an ignition cycle) and then inject freely.

This is exactly where E2E stops and **SecOC (Secure Onboard Communication)** begins. SecOC replaces the CRC with a truncated **MAC** (typically AES-CMAC) keyed with a secret the attacker does not have, and pairs it with a **freshness value** that is cryptographically bound in rather than sent in the clear. E2E plus a counter is an *integrity and liveness* mechanism for safety faults; it was never meant to stop an adversary, and it does not. Recognising which of the two a bus actually uses is often the single most important finding of an ECU assessment.

So on an authorised, isolated bench, the questions worth asking the ECU are behavioural, not mathematical:

- Does it actually reject a frame with a bad CRC, or log it and carry on?
- How strictly does it police counter progression: is a skip rejected, or tolerated?
- Is a replayed `(counter, payload)` pair detected, or accepted?
- What does the counter do across a reset, and does the receiver resynchronise blindly?

The maths tells you *how* the ECU validates. The bench tells you whether that validation is worth anything. The second question is the security finding; the first is only the prerequisite. If any of this turns into a demonstrated weakness on a real ECU, document the component, firmware version, repro conditions and impact, and go through the manufacturer's coordinated disclosure process before publishing specifics.

## Where this stands

| Item | Status |
|---|---|
| 64-byte payload, CRC/counter in the tail | confirmed |
| Byte 60 = incrementing 8-bit counter | confirmed |
| Bytes 58–59 = application CRC | **confirmed** |
| Algorithm | **CRC-16/CCITT-FALSE** (`0x1021`, init `0xFFFF`, no reflection, XOR-out `0`) |
| Coverage | **bytes 0–57 + counter + Data ID (CAN ID, LE)** |
| CRC storage | **little-endian, bytes 58–59** |
| Validated against | the full capture, varied payloads and a counter sweep, with a failing negative control |
| Layout cross-check | DBC confirms CRC @ bit 464 (byte 58, 16-bit LE) and counter @ bit 480 (byte 60, 8-bit) |

The headline is not the polynomial. CCITT-FALSE was the first thing I tried, and it was "wrong" for most of this investigation. The headline is that **coverage is the hard part**, and that a disciplined differential method plus one domain hunch (automotive integrity fields carry a Data ID, and the Data ID is usually the CAN ID) is what turned a wall of non-matches into a single, reproducible answer.

## What I would test on the bench next

A capture proves the transmit side. The receive side, where the security actually lives, needs active testing on an isolated bench:

1. **Bad-CRC rejection.** Replay a valid frame with one CRC bit flipped and watch whether the signal updates or a DTC is set.
2. **Counter strictness.** Send `+2`, `+0` (repeat) and a decrement, and see which the receiver tolerates.
3. **Replay.** Capture a genuine frame and re-send it unchanged after the real one; a strict counter should reject it.
4. **Reset resynchronisation.** Power-cycle the target and watch how it re-acquires the counter, and whether an injected frame can win that race.
5. **Wrong Data ID.** Send the correct construction but with a different Data ID, to confirm the receiver actually checks it rather than ignoring it.

Each of those is a yes/no answer the maths cannot give you, and together they are the difference between "there is a CRC and a counter" and "the bus is protected."

The takeaway I keep coming back to: understanding what an ECU *says* is signal decoding. Understanding how it decides what to *believe* is security research. They are not the same skill, and the second one lives in the bytes everyone skips.

---

### References

- ISO 11898-1, Controller Area Network: data-link layer, and the link-layer CRC-17/CRC-21 split in CAN-FD.
- ISO 26262, road vehicles functional safety: the fault model that motivates end-to-end communication protection.
- AUTOSAR E2E Protocol specification: the Data-ID, CRC and counter construction, including Profile 5 (CRC-16/CCITT, 8-bit counter).
- AUTOSAR SecOC specification: MAC plus freshness, the cryptographic alternative to a CRC.
- Greg Cook, CRC RevEng and the catalogue of parametrised CRC models.
- Ross N. Williams, "A Painless Guide to CRC Error Detection Algorithms."
- SocketCAN kernel documentation, and `can-utils` (`candump`, `cansend`).
