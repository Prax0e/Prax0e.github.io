---
title: "From UART to root on a TP-Link TL-WR850N"
date: 2026-12-27
tags: [Hardware, IoT, UART]
excerpt: "A cheap router, a labelled serial header, and a login I couldn't pass, so I pulled the flash off the board and read the password out of it instead."
cover: /images/tl-wr850n-uart-cover.jpg
coverAlt: "TP-Link TL-WR850N with its PCB exposed and UART wires attached to the serial header"
---

Cheap routers are the easiest hardware you'll ever get root on, and the TL-WR850N is a good example of why. It cost almost nothing, it had been sitting in a drawer since my last ISP swap, and TP-Link had left me a fully labelled serial header on the PCB: TX, RX, GND, VCC, silk-screened like an invitation.

This is the whole chain: onto the UART console, stopped cold at a login prompt, around it by lifting the flash off the board, and back to the console with the router's own root password. None of it is novel, and that's the point. This is the baseline that anyone with five minutes of physical access and a logic analyzer already has.

{% note "warning" %}
Only open and probe hardware you own. This is my own router. The credentials and keys a console like this prints are real secrets on a device still in service.
{% endnote %}

## Finding the console

With the case open, the board reads itself. The SoC is a MediaTek **MT7628NN**, the N-variant of their router-on-a-chip line: a single 580 MHz MIPS 24KEc core with the Wi-Fi, the switch and a couple of UARTs all on die. Next to it, an ESMT chip for the 32 MB of RAM, and an 8-pin SOIC that is almost always the SPI flash. The giveaway, though, was a row of four through-holes near the edge, and TP-Link had labelled them: TX, RX, GND, VCC.

I don't trust silk-screen blindly, since labels get mirrored or refer to the chip's point of view rather than mine, so the multimeter comes out first. Continuity to the shield finds GND; the pad marked VCC sits at about 3.3 V, which tells me the whole thing is a 3.3 V part and that my FT232RL has to be set to match. TX and RX I take from the label and sanity-check against the boot behaviour later.

The wiring is the one bit people reliably get wrong the first time: TX and RX **cross over**, because one side's transmit is the other's receive, and VCC stays disconnected because the router already has its own supply.

<figure>
  <img src="/images/tl-wr850n-wiring.svg" alt="Router TX to adapter RX, router RX to adapter TX, grounds joined, VCC left open">
  <figcaption>Three wires carry the whole session.</figcaption>
</figure>

The part newcomers overthink is the baud rate. A UART has no clock line, so both ends have to independently agree on timing, and if they don't you get a screen of garbage that *looks* like a dead port but isn't. You can brute-force the usual five rates, but I'd rather measure once than guess five times, so I clipped a logic analyzer onto TX, captured the boot, and read it in PulseView. The narrowest clean pulse is one bit wide; here it came out around 8.7 µs, which is 115200. The decoder turned the same capture straight into the U-Boot banner, so there was nothing left to assume. 8N1, like almost everything in this class.

With that settled, the console is one command away. Open the terminal *first*, then power the router, so the early bootloader lines aren't lost:

```bash
screen /dev/ttyUSB0 115200
```

The log scrolls: DRAM calibration, the kernel, then TP-Link's userspace bringing up the firewall and WAN. It's chatty to a fault; even trimmed, it leaks the shape of the whole configuration before anyone has logged in:

```text
[ oal_ipt_addDnsRules ] cmd: iptables -t nat -A PREROUTING -d 192.168.0.1 -p udp --dport 53
[ oal_net_addDNS ]      cmd: echo "nameserver [redacted]" > /var/tmp/resolv.conf
[ oal_wan_startPpp ]    cmd: pppd pppoe unit 0 eth0.2 username_len [redacted] password_len [redacted] nodetach

starting pid 729, tty '': '/sbin/getty -L ttyS1 115200 vt100'

TL-WR850N login:
```

That last line, `getty` on `ttyS1` at 115200, is the firmware confirming the port and the baud rate I'd measured. And then it stops at a login.

## The wall

A username and password, and I had neither. I could have tried the usual `admin/admin` or the `admin/1234` that half these TP-Link units ship with, but guessing is beneath the exercise. The more interesting route, and the one that works no matter what the password has been changed to, is to stop talking to the running system and read the password straight out of the chip it boots from.

## Lifting the flash

That 8-pin SOIC is a serial flash, so I don't even need to desolder it. A SOIC-8 clip over the chip and a CH341A programmer is enough to talk to it in place, and `flashrom` identifies it immediately:

```text
$ flashrom --programmer ch341a_spi -r data.bin
Found Eon flash chip "EN25QH32" (4096 kB, SPI) on ch341a_spi.
Reading flash... done.
```

4 MB, dumped to `data.bin`. Before unpacking anything, a quick look at the shape of the image tells me what I'm dealing with. Overall entropy is high, close to random, which is what you expect from a mostly-compressed firmware:

```text
$ ent data.bin
Entropy = 7.845150 bits per byte.
```

But the average isn't the interesting part; the *edges* are. `binwalk -E` plots entropy across the image, and the dips are where the structure lives: the bootloader and the squashfs, sitting in a sea of compressed data:

```text
$ binwalk -E data.bin
DECIMAL    HEX        ENTROPY
67584      0x10800    Rising entropy edge
1472512    0x167800   Falling entropy edge
1507328    0x170000   Rising entropy edge
```

## Unpacking the firmware

`binwalk` carves the root filesystem, a SquashFS image at `0x170000`, and extracts it:

```text
$ ls _data.bin.extracted/
10200   10200.7z   170000.squashfs   squashfs-root
```

Inside `squashfs-root` is a stock embedded-Linux tree: `bin etc lib sbin usr var web linuxrc`. The `web` directory is the router's admin UI; `etc` is where the credentials live.

## The password was never hidden

In `etc`, next to the live `passwd`, sits a `passwd.bak`, and it hands over everything:

```text
$ cat squashfs-root/etc/passwd.bak
admin:$1$$iC.dUsGpxNNJGeOm1dFio/:0:0:root:/:/bin/sh
dropbear:x:500:500:dropbear:/var/dropbear:/bin/sh
nobody:*:0:0:nobody:/:/bin/sh
```

Two things jump out. First, `admin` has UID 0: it isn't a limited management account, it *is* root. Second, its password is a textbook MD5-crypt hash (`$1$`), which is `-m 500` in hashcat and effectively free to crack. rockyou doesn't take a second:

```text
$ hashcat -a 0 -m 500 hash.txt rockyou.txt
$1$$iC.dUsGpxNNJGeOm1dFio/:1234
Status...........: Cracked
Hash.Mode........: 500 (md5crypt, MD5 (Unix))
```

`1234`. On a root account. Baked into the firmware image so that every unit of this revision shares it until someone changes it, and most people never will, because they never see this account. It isn't the one exposed in the web UI.

## Back to the console, with a key

Same UART, same `screen` session, this time with something to type:

```text
TL-WR850N login: admin
Password:
login[729]: root login on 'ttyS1'
~ #
```

A root shell. The first thing worth pulling from the running system is the flash layout, which lines up with what `binwalk` showed offline and names the partitions the dump didn't:

```text
~ # cat /proc/mtd
dev:    size     erasesize  name
mtd0: 00010000 00010000 "boot"
mtd1: 00160000 00010000 "kernel"
mtd2: 00260000 00010000 "rootfs"
mtd3: 00010000 00010000 "config"
mtd4: 00010000 00010000 "ispconfig"
mtd5: 00010000 00010000 "radio"
```

`rootfs` is the big squashfs I'd just unpacked. `config` is the one that matters next: it holds the live settings, including the Wi-Fi key and the web password as actually set by the user, separate from the firmware default I cracked.

## Why this is worse than it looks

No single step here is a clever exploit. What gets you root is the *stack* of ordinary decisions:

- the serial console is left enabled and talking in production;
- the `admin` account runs as UID 0;
- its password is stored with a fast hash and set to `1234`;
- and the flash is a standard SPI part you can read in-circuit in minutes.

Each one is defensible on its own. Together they mean physical access is root access, with no exploit and no soldering. TP-Link eventually agreed: this exact weakness, credentials recoverable through the accessible serial interface, is **CVE-2026-4346**, fixed in firmware `V3_0.9.1 Build251205`. If you run one of these, update it.

The standard answer for builders is **ETSI EN 303 645**, whose provision 5.6-4 is blunt: a physically accessible debug interface shall be disabled in software. A labelled, populated UART header that boots straight to a root login is the textbook thing it's warning about. Beyond that: don't run the management account as root, don't store credentials as recoverable hashes (see CWE-312), and don't ship `1234`.

---

### References

- MediaTek MT7628 datasheet: SoC architecture, dual UART, 580 MHz 24KEc.
- NVD / TP-Link, CVE-2026-4346: cleartext/weak credentials via the accessible serial interface; fixed in `V3_0.9.1 Build251205`.
- ETSI EN 303 645, provision 5.6-4: disabling physically accessible debug interfaces.
- MITRE CWE-312: Cleartext Storage of Sensitive Information.
