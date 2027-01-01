---
title: "Inside the flash: a firmware analysis field guide"
date: 2027-01-01
tags: [Hardware, Firmware, Reverse Engineering]
excerpt: "Firmware is where an embedded device keeps its secrets, its bugs and its passwords. This is the whole methodology I use to take an image apart, from the information I need before I start, through getting the bytes off the chip, to the filesystem and the things worth finding in it."
cover: /images/firmware-field-guide/firmware-field-guide-cover.svg
coverAlt: "A hex dump fading into the outline of an SPI flash chip"
---

Almost everything interesting about an embedded device lives in its firmware. The boot chain, the services it runs, the accounts it ships with, the keys it trusts, the bug you are looking for: all of it is sitting in a flash chip a few millimetres across. Get the image off that chip and take it apart properly and you are no longer guessing at the device from the outside, you are reading its source of truth.

This is the method I actually use, start to finish, written as a field guide rather than a tutorial. The running example is my own TL-WR850N router, the one I [dumped and rooted](/tl-wr850n-uart/) in an earlier post, because it is a clean, public, mine-to-break target. The method is the point, not the device.

{% note "warning" %}
Everything here is general methodology, shown on hardware I own and on firmware anyone can download. Only ever pull and analyse images from devices you own or are authorised to test. A firmware image is full of live secrets, so treat anything you extract as sensitive until you have checked it.
{% endnote %}

## What you need before you touch the image

The mistake beginners make is opening the image first and asking questions later. Four facts decide almost everything you do next, and three of them you can often learn before you even have the dump.

**The CPU architecture and endianness.** MIPS, ARM, sometimes x86, occasionally RISC-V now. This decides which disassembler mode to use, which QEMU to reach for, and how every multi-byte value in the image reads. Endianness in particular trips people up: the MT7628 in the router is MIPS *little*-endian (mipsel), while plenty of other MIPS routers are big-endian, and loading a little-endian image as big-endian gives you pages of garbage that look almost right. You usually get this from the SoC part number plus a datasheet.

**The flash layout.** A flash chip is one flat address space, and the bootloader carves it into regions: a bootloader, one or more kernels, a root filesystem, a config or nvram area, sometimes a separate radio or calibration block. Knowing the map tells you where the filesystem starts so you are not carving blind.

<figure>
  <img src="/images/firmware-field-guide/flash-layout.svg" alt="A 4 MB SPI flash carved into boot, kernel, rootfs, config, ispconfig and radio partitions with offsets">
  <figcaption>The router's 4 MB flash, carved into MTD partitions. The big rootfs band is where the interesting files live.</figcaption>
</figure>

**Whether it is compressed, encrypted or signed.** These are different problems. Compression you just unpack. A signature you usually work around rather than forge (see the [verify-versus-install gap](/secure-boot-verify-install/)). Encryption is the one that can actually stop you at the door, and the first job is to find out which of the three you are facing, because they look similar from the outside.

**How the vendor ships updates.** The OTA or update file is often the easiest image you will ever get, because the vendor hands it to you. It is also the format most likely to be signed or encrypted, which tells you something about the device before you open the case.

## Getting the image

There are four routes onto the bytes, roughly in order of how much they cost you.

**Download it.** The vendor's update or recovery image, straight off their support site. Zero hardware, and it is the right first move every time: even if it is encrypted, you learn the header format and the update mechanism. The catch is that it is often a packaged update, not a raw flash image, so it needs unpacking before it looks like the chip.

**Read the chip in place.** For SPI NOR this is a SOIC-8 clip and a cheap CH341A, and `flashrom` does the rest, which is exactly how I pulled the router's 4 MB image:

```text
$ flashrom --programmer ch341a_spi -r dump.bin
Found Eon flash chip "EN25QH32" (4096 kB, SPI) on ch341a_spi.
Reading flash... done.
```

For larger parts the idea is the same with different plumbing: NAND and eMMC need a proper reader, and eMMC often means lifting the chip, which is a [chip-off job](/emmc-chip-off/) in its own right.

**Ask the bootloader.** If U-Boot gives you a console, it will often read flash to RAM and dump it over the serial line, or load from TFTP. Slow, but it needs no clip and no desoldering, and it runs on the device's own terms.

**Desolder and read.** The last resort: take the chip off, drop it in a socketed reader, dump it clean. Most reliable, most destructive, and usually unnecessary if an in-circuit read works.

Whatever the route, take two dumps and compare them. A flaky clip gives you bit errors that will waste an afternoon downstream, and `sha256sum` on two reads tells you in a second whether the read was clean.

## First contact: what kind of image is this?

Before unpacking anything, I want the shape of the image. Three quick looks.

`file` is almost always useless on a raw firmware blob (it will say "data"), but it is worth a second to rule out the easy case where someone handed you a plain tarball or a known container.

Entropy tells you the nature of the bytes. `ent` gives you one number for the whole file:

```text
$ ent dump.bin
Entropy = 7.845150 bits per byte.
```

Close to 8 bits per byte means the data is either compressed or encrypted. Low and uneven means plain data, headers, code. The single number hides the structure, though, and the structure is the point, so `binwalk -E` plots entropy across the image:

```text
$ binwalk -E dump.bin
```

Read the plot, not the average. Compressed regions sit high but still have edges, little cliffs where one section ends and another begins. Truly encrypted data is high *and* featureless, a flat line with no internal structure at all, because good encryption has no seams. That distinction is how you tell "I need to decompress this" from "I am missing a key", and it is worth more than any single tool.

Then the signature scan:

```text
$ binwalk dump.bin
DECIMAL    HEXADECIMAL   DESCRIPTION
----------------------------------------------------------------
0          0x0           U-Boot legacy image, ...
1507328    0x170000      Squashfs filesystem, little endian, ...
```

`binwalk` walks the image looking for magic numbers and hands you a map: here is the bootloader, here is a uImage header, here is a SquashFS at `0x170000`. That offset is the one that matters, because that is where the filesystem lives.

## The anatomy of an image

Once you can read the map, the regions are always variations on the same few things.

**The bootloader.** Usually U-Boot. Small, low entropy, sits at offset zero. Interesting for its environment (the `bootargs` it passes the kernel often name the root filesystem, the console and the partition layout) more than its code.

**The kernel.** Frequently wrapped in a U-Boot legacy image header, whose magic is `0x27051956`, followed by a compressed Linux kernel (LZMA or gzip). The header carries the load address and entry point, which you need later if you ever disassemble it.

**The root filesystem.** The prize. The type tells you a lot:

| Filesystem | Writable? | Usually holds | Unpack with |
|------------|-----------|---------------|-------------|
| SquashFS   | no        | the main read-only rootfs | `unsquashfs` |
| JFFS2      | yes       | config / nvram | `jefferson` |
| UBIFS      | yes       | config on NAND | `ubi_reader` |
| CramFS     | no        | small legacy rootfs | `binwalk` / mount |
| YAFFS2     | yes       | older NAND rootfs | `yaffs2` tools |

SquashFS read-only images are by far the most common main rootfs, and they carry everything you care about: the binaries, the startup scripts, the web interface, the keys.

**Config and nvram.** A separate, writable partition (JFFS2 or UBIFS) where the device keeps the settings a user changes: the admin password as actually set, the Wi-Fi key, the WAN credentials. On the router this is the `config` band, and it is a different and often more valuable target than the firmware defaults baked into the rootfs.

**Magic numbers worth recognising on sight:** `hsqs`/`sqsh` for SquashFS, `0x1985` for JFFS2, `UBI#` for UBIFS, `1f 8b` for gzip, the `]\x00\x00` shape of raw LZMA, `0x27051956` for a U-Boot image. When `binwalk` misses something, scanning for these by hand with a hex editor finds the thing it skipped.

## Carving and unpacking

With the map in hand, pull the filesystem out. `binwalk -e` will try to do the whole thing automatically:

```text
$ binwalk -e dump.bin
```

It is convenient and it is also the step that most often goes wrong, so I like to do the important extraction by hand too. `dd` carves the region `binwalk` found, and the right tool unpacks it:

```text
$ dd if=dump.bin of=rootfs.sqsh bs=1 skip=$((0x170000))
$ unsquashfs -d rootfs rootfs.sqsh
```

Now there is a filesystem tree on disk: `bin etc lib sbin usr var www` and the rest. For JFFS2 config partitions it is `jefferson` instead of `unsquashfs`; for UBIFS it is `ubi_reader`. Nested images (a rootfs inside an update wrapper inside a gzip) just mean repeating the loop: carve, decompress, look again.

## What I grep for first

An extracted rootfs is a small Linux system, and there are a handful of places that pay off almost every time. This is the "required information" the device would rather you did not have.

**Accounts and hashes.** `/etc/passwd`, `/etc/shadow`, and the backup copies vendors leave lying around like the `/etc/passwd.bak` that handed me the router's root hash. A `$1$` MD5-crypt hash is effectively free to crack; even `$6$` SHA-512 falls to a wordlist if the password is weak.

**Keys and certificates.** Search the whole tree for private keys and certs:

```text
$ grep -rInE "BEGIN (RSA |EC )?PRIVATE KEY|BEGIN CERTIFICATE" rootfs/
$ find rootfs/ -name "*.pem" -o -name "*.key" -o -name "*.crt"
```

A private key shipped in firmware is shared across every unit of that model, which means it is not really a secret at all.

**Hardcoded secrets and endpoints.** API keys, backend URLs, update servers, hardcoded credentials in config files and CGI scripts. `strings` over the binaries plus `grep` over the config files finds most of it; a secret-scanner like trufflehog sweeps the rest.

**Startup and the attack surface.** `/etc/init.d` and the `rcS` script tell you what runs at boot and therefore what is listening. The web root (`/www`, `/web`) is where the CGI and the management logic live, and `busybox` tells you which applets exist and what version, which maps straight to known CVEs.

## Running it: emulation

Reading the filesystem is static analysis. To watch a binary actually behave, emulate it.

For a single userspace binary, `qemu-user` with the right architecture and the firmware's own libraries is often enough to run one CGI handler or daemon and throw inputs at it:

```text
$ qemu-mipsel -L rootfs/ rootfs/usr/bin/somebinary
```

For the whole system, the firmware-analysis toolkits built on QEMU (the firmadyne lineage) will bring up the rootfs far enough to serve its own web interface on your host, so you can poke the real management app without the real hardware. It does not always work, routers do unusual things at boot, but when it does it turns static reading into a live target.

## Into the disassembler

For the bug itself you end up in a disassembler. `file` or `readelf -h` on a binary confirms the architecture and endianness you worked out earlier, and the uImage header or the U-Boot `bootargs` give you the kernel's load address if you are going after the kernel. Ghidra or radare2 takes it from there. Two habits save the most time: load at the correct base so the cross-references resolve, and when a vendor has published more than one firmware version, diff the two. A patched bug shows up as a changed function, and the diff points you straight at what they fixed and, by extension, what was broken before.

## Encryption and signing, and why they often do not save the device

If the entropy plot was flat and featureless, the image is encrypted, and now the question is where the key lives. More often than it should, the answer is embarrassing: in the same flash, in a nearby partition, in the bootloader that has to decrypt the image anyway. Encryption only helps if the key is somewhere the attacker with the chip cannot reach, and on a device you physically hold that is a high bar.

Signing is a different promise, and it is the one people over-trust. A signature proves the bytes are the vendor's; it does nothing if the code that checks the signature and the code that installs the firmware disagree about which bytes those are. That is a whole [failure mode on its own](/secure-boot-verify-install/), and it is why "it is signed" is the start of the analysis, not the end of it.

## The defender's side

If you build these things, the image in a reader is the threat model, so: do not ship private keys or certificates in the rootfs, keep credentials out of firmware defaults and out of cleartext config, disable the console and the backup password files in production, and remember that encryption without a root of trust the attacker cannot reach buys you very little. The honest goal is not to make the flash unreadable, which you cannot, but to make sure that reading it reveals nothing that matters.

## Close

None of this is exotic. It is a clip, a few free tools, and a method you repeat until the image gives up its structure. The skill is in the order: know what you are looking at before you open it, read entropy before you carve, and go looking for the handful of things that pay off before you lose a day in a disassembler. Do that and most consumer firmware opens up in an afternoon.

### References

- binwalk, `unsquashfs`, `jefferson`, `ubi_reader` documentation for carving and extraction.
- `flashrom` supported-hardware list for in-circuit reads.
- U-Boot image format (legacy `uImage` header, magic `0x27051956`).
- The firmadyne / firmware-analysis-toolkit lineage for full-system emulation.
