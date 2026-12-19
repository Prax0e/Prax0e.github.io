---
title: "Finding UART on an IoT board: a write-up template"
date: 2026-12-15
tags: [Hardware, IoT]
excerpt: "A reusable structure for hardware write-ups, from recon to shell, using UART discovery as the example."
---

A template I use to keep hardware write-ups consistent. Copy this file, rename it, and fill in each section.

## 1. Target

What the device is, firmware version, and where you bought it. A board photo goes here:

<figure>
  <img src="/images/sample-board.svg" alt="Placeholder board photo">
  <figcaption>Main PCB, top side. Header J3 circled.</figcaption>
</figure>

## 2. Recon

Identify the SoC, flash and any unpopulated headers. For a likely UART header, check with a multimeter:

- **GND**: continuity to a shield or ground plane
- **VCC**: steady 3.3 V
- **TX**: fluctuates during boot as text is sent
- **RX**: usually pulled high, quiet

## 3. Connecting

```bash
# FTDI adapter at 3.3 V. Cross TX→RX, RX→TX, share GND, leave VCC off.
picocom -b 115200 /dev/ttyUSB0
```

If the output is garbage, try other baud rates (57600, 38400, 9600) or measure the shortest bit time with a logic analyser.

## 4. Findings

What you got (boot log, bootloader prompt, root shell) and why it matters.

## 5. Impact and disclosure

{% note "danger" %}
State the vendor contact dates and the fix status before publishing details.
{% endnote %}

## 6. Timeline

| Date       | Event                    |
|------------|--------------------------|
| YYYY-MM-DD | Reported to vendor       |
| YYYY-MM-DD | Vendor acknowledged      |
| YYYY-MM-DD | Fix released / CVE assigned |
| YYYY-MM-DD | Published                |
