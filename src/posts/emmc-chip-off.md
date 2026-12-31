---
title: "Chip-off: reading an eMMC that won't come up any other way"
date: 2026-12-31
tags: [Hardware, eMMC, Flash]
excerpt: "When the board is dead and the clip won't fit, the eMMC comes off. A field log of the flux, the heat, the reballing, and the first read that lied about its own size."
cover: /images/emmc-chip-off-cover.png
coverAlt: "Chip-Off Forensics: a Nexus 5 board, a SanDisk SDIN8DE4-16G eMMC, a BGA-153 reballing stencil and a USB eMMC reader on a cutting mat"
---

In the [TL-WR850N write-up](/tl-wr850n-uart/) I pulled the firmware off a router without removing anything. The flash was an 8-pin SOIC, the board was happy to be powered with a clip sitting on the chip, and `flashrom` read it in place. That is the easy end of the spectrum. The whole exercise worked *because* the package let me cheat.

This one didn't. The target was a dead phone, a Nexus 5 that wouldn't boot, wouldn't charge past a black screen, and gave me nothing over USB. No `adb`, no `fastboot`, no screen to unlock, no debug header to solder to. Its storage is a SanDisk **SDIN8DE4-16G**, an eMMC in a 153-ball BGA. There is no clip for that. The balls are underneath the package on a 0.5 mm grid; the only way to get at them is to take the chip off the board and read it in a socket. That's chip-off, and it's a different kind of patience than soldering a UART header.

This is a log of doing it on hardware I own, mistakes left in, because the mistakes are the part nobody writes down.

<figure>
  <img src="/images/chip-off-process.svg" alt="Chip-off process: identify and protect, flux, heat, lift, clean, reball, seat, read, analyse">
  <figcaption>The whole arc. The heat steps are where it goes wrong: short bursts, not a long soak.</figcaption>
</figure>

## Why chip-off and not ISP

There's a middle path between a SOIC clip and full removal: **ISP** (in-system programming), where you solder fine wires onto test points (CLK, CMD, DAT0, VCC, VCCQ, GND) and talk to the eMMC while it's still on the board. When it works, it's lovely. It didn't here. The Nexus 5's eMMC test pads are tiny and partly tucked under the shield, and a half-dead board means the PMIC may not bring up the rails cleanly, so even perfect wiring can read garbage. ISP also fights you when the host SoC tries to initialise the same chip you're trying to talk to; you end up isolating power rails, and at that point you're already doing surgery.

So the decision was: if I'm going to modify the board anyway, I'd rather have the chip *off* it and sitting in a reader where the only variables left are mine. Chip-off removes the host from the equation entirely. The eMMC doesn't know or care that its motherboard is dead. It's a self-contained NAND-plus-controller package that will happily enumerate for anything that drives the bus at the right voltage.

{% note "warning" %}
Only do this to devices you own. Taking a storage chip off a board and imaging it is, by design, a way around every lock the device had. That's exactly why the legal line matters.
{% endnote %}

## The eMMC, briefly

Worth knowing what's under the lid before you heat it. An eMMC is not raw NAND; it's a managed device: a NAND array plus a controller that handles wear-levelling, ECC and bad blocks, and presents a clean block device over a simple MMC bus (CLK, CMD, and DAT0-DAT7). The JEDEC standard (JESD84) defines the register set you'll meet later: **CID** (card identity: manufacturer, product name, serial), **CSD** (card-specific data) and **EXT_CSD** (the big extended config block). The managed layer is good news for chip-off: you don't touch NAND geometry, ECC or spare bytes. Once the package reads, you get LBAs, not pages.

The flash is partitioned into a **user area** (the bulk: OS, apps, your data), two small **boot partitions** (Boot0/Boot1) and the **RPMB**, a replay-protected block meant for keys and counters. For this read, the user area is where everything interesting lives.

<figure>
  <img src="/images/emmc-architecture.svg" alt="eMMC architecture: host over the MMC bus to a package containing controller plus NAND, with CID/CSD/EXT_CSD registers and the Boot0/Boot1/RPMB/user-area map">
  <figcaption>What's under the lid: a managed device that hands the host LBAs, not NAND pages.</figcaption>
</figure>

## Two layers both called "partition"

This is the bit that confuses people new to eMMC, and it's worth getting straight before you image anything, because it tells you what a `dd` actually captures.

There are **two** completely different things the word "partition" refers to here:

**Hardware partitions**, defined by the eMMC standard itself. The chip exposes a handful of physically separate regions (**Boot0**, **Boot1**, the **RPMB**, up to four general-purpose areas, and the big **user area**) and the host switches between them by writing the `PARTITION_CONFIG` byte in EXT_CSD. These are a property of the chip, not of any filesystem. The important consequence for chip-off: a plain `dd` of the device reads the **user area only**. Boot0/Boot1 and RPMB are addressed separately, and many eMMC readers expose them as their own device nodes (or not at all), so if you dump once and assume you have everything, you've quietly skipped the boot and replay-protected regions.

**Logical partitions**, the GPT (or MBR) sitting *inside* the user area. This is the familiar kind: `boot`, `recovery`, `system`, `vendor`, `userdata`, `cache`, `modem` and friends on an Android device. The eMMC controller has no idea these exist; to it the user area is one flat block device, and the GPT is just the first few sectors of that block, exactly like the partition table on any disk. This is the layer `mmls` and `binwalk` show you.

<figure>
  <img src="/images/emmc-partition-layers.svg" alt="Two partition layers: eMMC hardware partitions (Boot0, Boot1, RPMB, user area) and the GPT logical partitions inside the user area (aboot, boot, recovery, system, vendor, modem, persist, cache, userdata)">
  <figcaption>The hardware partitions are the chip's; the GPT partitions live inside the user area. A dd of the user area gives you the second layer, not the first.</figcaption>
</figure>

So the mental model is: the chip gives you a few hardware regions; the one you care about (user area) contains a normal partition table; and that table is where the OS, the config and the user's data are split up. Keep the two layers separate in your head and the dumps stop being surprising.

## Practising on something that didn't matter

I didn't start on the phone. The first thing that comes off should be a chip you don't care about, and I had a dead DDR module with an Elpida RAM chip on it, similar BGA mass, nobody's data at stake. Good thing, too, because my first attempt was wrong in a way that would have killed the real target.

I set the hot-air station to **350 °C** and parked it over the chip for the better part of **7-10 minutes**, waiting for the whole thing to let go at once. It didn't lift cleanly. Long soaks at that temperature do two bad things: they cook the PCB underneath (you can smell it), and on anything assembled with **underfill epoxy** (the structural glue mobile makers run under BGAs so the solder joints survive being dropped) they don't actually free the chip, because it's the epoxy holding it, not just the solder. I was heating a part that was glued down and wondering why it wouldn't move.

The lesson from the scrap chip, before I touched the phone:

- **Underfill is the real enemy on mobile boards**, not the solder. If the chip resists after the solder should be molten, you're fighting glue, and more heat just damages everything around it.
- **Short bursts and test**, don't soak. Heat, nudge, back off, heat again, instead of one long bake.
- A preheater doing the bulk warming from below means the top-side air can do less work and stay lower.

## Taking the eMMC off

With that out of my system, the phone. Board out of the chassis, everything plastic or heat-sensitive nearby covered in **Kapton tape**, board clamped so it isn't moving when I've got tweezers in one hand and a hot-air wand in the other.

First flux mistake: I reached for a **Wel Fix** paste flux I had lying around. Wrong tool: it's a cheap rework paste that boils off and chars fast at BGA temperatures, leaving a crust instead of helping heat move. Switched to a proper no-clean gel, **Amtech NC-559** (the Mechanic UV-559 equivalent works the same), applied generously around all four sides of the package so it wicks under and carries heat into the ball array.

Preheater brought the board up to a soak temperature from below. Then top-side hot air in **short passes**, moving in small circles over the package, not holding dead-centre. The tell that the solder has actually gone liquid is that the chip will *shift* with the lightest sideways touch of the tweezers, so I'd tap, feel for that tiny float, and only lift once it moved freely. Lift **straight up**, vertically, the instant it's free. Dragging it sideways across molten balls smears solder and tears pads.

{% note "danger" %}
The moment it releases is the moment to stop heating. Every extra second of air after the chip is loose is heat going into the package and the board for no reason. Lift and kill the air.
{% endnote %}

<figure>
  <img src="/images/emmc-board-removed.jpg" alt="Phone mainboard with the eMMC removed, bare pads visible">
  <figcaption>Board with the eMMC lifted: bare BGA footprint, old solder still on the pads.</figcaption>
</figure>

<!-- IMAGE: before/after, board with chip gone, and the loose chip on the bench. Mask anything that identifies the specific unit. -->

## Looking at the balls before anything else

Chip off, flipped over under the microscope. This inspection decides your next hour. What you want to see is a tidy, uniform grid of hemispheres. What you often get after a removal is balls that are flattened, smeared, bridged, or partly pulled off with the pad they were stuck to.

On a clean lift you can sometimes **dress the existing balls** (drag-solder and wick the excess flat) and seat the chip straight into the reader. Mine weren't clean enough to trust, so it got **reballed**:

- Chip and old solder cleaned off with braid and IPA until the pads were flat and bare.
- **Martview RB-01** BGA reballing stencil for this footprint, aligned over the chip.
- **0.5 mm** solder balls (matching the package pitch) placed into the stencil.
- A dab of **PPD** paste, then hot air from above until the balls reflow and pull into place by surface tension.
- Lift the stencil, inspect again: now it's a uniform grid, and it'll sit square in the socket.

<figure>
  <img src="/images/emmc-reballed.jpg" alt="Reballed eMMC under magnification showing a uniform ball grid">
  <figcaption>After reballing with a 0.5 mm stencil: uniform grid, ready for the socket.</figcaption>
</figure>

Reballing is the step people skip and then wonder why their read is flaky. A single missing or short ball on CLK or a data line and the chip either won't enumerate or enumerates wrong, which, as it turned out, is exactly the failure I hit next for a different reason.

<figure>
  <img src="/images/emmc-min-signals.svg" alt="Minimum eMMC signals to a reader: VCC, VCCQ, GND, CLK, CMD, DAT0, with DAT1-7 only adding speed">
  <figcaption>You don't need all 153 balls to read it: in 1-bit mode it's VCC, VCCQ, GND, CLK, CMD and DAT0. Those are the joints that must be perfect.</figcaption>
</figure>

## The first read lied about its size

Chip into a BGA-153 eMMC socket, socket into a USB eMMC reader, reader into the laptop. `dmesg -w` in one terminal, and power on.

The kernel saw *something* (it enumerated), but it came up as a **~30 MB** device. The chip is 16 GB. A read that size is a read of nothing; the controller handshaked badly and the host fell back to a bogus capacity.

```text
<!-- reconstructed from memory, replace with your actual dmesg -->
mmcblk0: mmc0:0001 SDIN8 30.6 MiB
mmcblk0: error -110 transferring data
```

This is the single most common chip-off failure and it's almost never the chip. A capacity that's wildly wrong, or `-110` timeouts, or an ID that reads as all-`0xFF`, points at the physical interface: a ball that isn't making contact, the chip not seated flat, or marginal VCCQ. The fixes, in the order I tried them:

- **Reseat.** Out of the socket, check the balls again under the scope, back in, clamp down evenly. A socket that isn't closed square is enough to lose a line.
- **Check the voltage.** eMMC wants a clean VCC (~3.3 V) and VCCQ (1.8 V or 3.3 V depending on mode). A reader set to the wrong VCCQ, or sagging under load, gives you exactly this half-working enumeration. Confirmed the reader was supplying the right rails.
- **Slow it down** if the reader allows, forcing a lower bus speed trades throughput for a read that actually completes.

After reseating and confirming the rails, the next enumeration came up at the real capacity.

```text
<!-- reconstructed, replace with your actual fdisk -l / lsblk -->
$ sudo fdisk -l /dev/sdX
Disk /dev/sdX: 14.68 GiB, 15762194432 bytes, 30785536 sectors
```

Fourteen-and-change gibibytes for a "16 GB" part, correct once you account for the vendor's base-10 marketing and the capacity the controller reserves. Now it was worth reading.

## Confirming it's the chip the datasheet describes

Before imaging, a quick sanity check that the device identifying itself to me matches the part marking on the package: if the CID manufacturer ID and product name line up with the SDIN8DE4 datasheet, I know I'm reading the right chip and the controller is talking straight.

```text
<!-- replace with your actual CID / extcsd output -->
$ sudo mmc extcsd read /dev/sdX | head
$ cat /sys/block/sdX/device/{cid,name,manfid}
```

The manufacturer ID and product name matched the markings. Good, now image it.

## Imaging

The read itself is the least dramatic part, which is how you want it. A full raw image of the user area, 4 MB blocks, progress on:

```bash
sudo dd if=/dev/sdX of=nexus5_emmc.bin bs=4M status=progress conv=noerror,sync
```

`conv=noerror,sync` tells `dd` to keep going past a bad read and pad the gap, so one weak block doesn't abort a half-hour image, and the padding keeps every later offset correct, which matters when you carve partitions. Then hash it immediately, before you touch it, so everything downstream is working from a verified copy:

```bash
sha256sum nexus5_emmc.bin
```

From here the physical work is done and it's pure forensics on a file. The chip can go back in a drawer.

## Unpacking the image

<figure>
  <img src="/images/firmware-pipeline.svg" alt="Pipeline: raw image and hash, sanity check, partition map, mount or carve, analyse">
  <figcaption>The rest is forensics on a file.</figcaption>
</figure>

First, confirm the file is what I think it is rather than 15 GB of zeros:

```bash
file nexus5_emmc.bin
hexdump -C nexus5_emmc.bin | head
```

Then map the partitions. An Android eMMC image is a GPT with a long list of named partitions; `binwalk` for a quick pass and `mmls` (from Sleuth Kit) for the authoritative table:

```bash
binwalk nexus5_emmc.bin
mmls nexus5_emmc.bin
```

<!-- PASTE: your actual binwalk / mmls partition table here -->

From there it's mounting or carving the partitions you care about by offset (`boot`, `system`, `recovery`, `cache`, `userdata`) and reading what's inside.

<!-- FINDING: fill in what you actually recovered from this image.
     Keep it to what's generic/non-sensitive. Even "the plaintext
     partitions read fine but userdata was FDE-encrypted, so the
     image alone doesn't give up user data" is a complete and honest
     finding. Do NOT carry anything over from project work. -->

## Why this matters

Strip away the heat and the flux and the point is simple: **chip-off reads the storage directly, so it walks straight past anything the running device used to protect it.** A lock screen, a disabled USB interface, a locked bootloader, a dead SoC: none of them are in the path anymore. The data isn't protected by the phone being unbootable; it was only ever protected by the phone's software choosing not to hand it over. Take the chip off and that choice isn't theirs to make.

The thing that *does* stop you is encryption that isn't keyed to anything on the eMMC. Full-disk (or file-based) encryption whose key is sealed in the SoC (fused into hardware, or held in a secure element) means the chip-off image is ciphertext and stays ciphertext, because the key never lived in the flash you just read. That's the real lesson for anyone building a device: the storage medium is not a trust boundary. Assume it will be read, and make sure the only thing a reader gets is encrypted bytes they can't key.

In standards terms this is the same CWE-312 (cleartext storage of sensitive information) territory as the router post: if credentials, tokens or keys sit in plaintext in a partition, chip-off hands them over wholesale, and it's precisely the class of weakness that device-security baselines like **ETSI EN 303 645** push back on when they call for secure storage of sensitive parameters rather than relying on the device staying sealed.

## What a harder target looks like

A consumer phone is the gentle version. Higher-assurance embedded devices (think modern automotive ECUs or industrial controllers) lay out the same eMMC very differently, and it's worth knowing what a well-built one does so you know what you're up against. None of this is exotic; it's all in public specs and vendor app notes.

- **A/B redundant slots.** Safety-critical devices often carry two copies of the bootloader and rootfs (`_a` / `_b`) so a failed update can roll back. In an image you'll see pairs of partitions, and the inactive slot can differ from the active one, useful because the "spare" copy is sometimes less locked down than the live one.
- **A verified-boot certificate chain.** Rather than trusting whatever is on the flash, the ROM verifies each stage against a chain of signatures. ARM's **Trusted Board Boot Requirements (TBBR)**, part of Trusted Firmware-A, is the common scheme: a set of X.509 certificates (trusted key, firmware keys, content certs) carried in the boot image, typically on modern elliptic-curve keys. You can carve and parse them (`binwalk -e`, then `openssl x509 -inform DER -text`) to understand the trust model, but reading the public certs doesn't get you signing capability.
- **Storage encrypted with a key that never touches the flash.** The strong design is full-disk or per-partition encryption whose key is derived from **OTP/eFuse** secrets fused into the SoC, often with a per-sector tweak (e.g. the memory-cipher engines ST and others build into their application processors). Pull the eMMC and you get ciphertext; the key lived in silicon you didn't image, so an off-chip dump stays opaque. A naive single-key, single-IV decrypt attempt will fail the moment a per-sector IV is in play: the superblock won't check out even if the outer key is right.
- **RPMB used as intended.** The replay-protected block is where a careful design parks anti-rollback counters and small secrets, authenticated by a key the host SoC holds, something a bare chip-off read can't forge.

The contrast is the whole point for a defender: the phone gave up its storage because nothing stood between the flash and the reader. A device that fuses its keys into the SoC, verifies its boot chain, and uses RPMB turns the same physical attack into "congratulations, you have 15 GB of ciphertext." Chip-off doesn't get weaker; the device gets designed so that winning the chip-off buys you nothing.

## References

- JEDEC **JESD84**: Embedded Multi-Media Card (eMMC) standard (CID/CSD/EXT_CSD register definitions, bus protocol). <https://www.jedec.org/>
- SanDisk **iNAND Extreme e.MMC** data sheet (SDIN8DE4 family, 153-ball BGA, 11.5 × 13 mm). SanDisk / Western Digital.
- **CWE-312**: Cleartext Storage of Sensitive Information. <https://cwe.mitre.org/data/definitions/312.html>
- **ARM Trusted Firmware-A, Trusted Board Boot Requirements (TBBR)**, for the verified-boot certificate chain. <https://trustedfirmware-a.readthedocs.io/>
- **ETSI EN 303 645**: Cyber Security for Consumer IoT, Baseline Requirements (secure storage of sensitive security parameters).
- Companion read: [UART to root on the TP-Link TL-WR850N](/tl-wr850n-uart/), the in-circuit end of the same spectrum.

## Cheat sheet

A one-page eMMC chip-off reference, free to save and share: what it is, the key registers and regions, the removal-to-analysis process, the tools, and the firmware pipeline, all on a single sheet.

<figure>
  <a href="/images/emmc-chip-off-cheatsheet.png">
    <img src="/images/emmc-chip-off-cheatsheet.png" alt="eMMC chip-off high-level cheat sheet: what it is, key concepts, the ten-step process, architecture, tools required, and the firmware-analysis pipeline">
  </a>
  <figcaption>Click to open full size, then right-click to save.</figcaption>
</figure>
