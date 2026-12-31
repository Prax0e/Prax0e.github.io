---
title: "The chip that lied about its name"
date: 2026-12-31
tags: [Hardware, STM32, Supply Chain]
excerpt: "A microcontroller marked STM32F411 that is really a smaller, cheaper F401 underneath. The package passes every visual check, because the lie is in the laser marking, not the silicon. The silicon still knows what it is, and it will tell you if you read the right two registers."
cover: /images/relabelled-stm32/relabelled-stm32-cover.svg
coverAlt: "Marking says STM32F411, but DEV_ID 0x423 says STM32F401 and the flash size register reads 256 KiB instead of 512"
---

Counterfeit parts are the supply-chain problem that visual inspection is worst at. A relabelled microcontroller is not a clumsy clone with the wrong pinout. It is a genuine chip, usually a smaller and cheaper one from the same family, with the original marking sanded or lasered off and a more expensive part number printed on top. The package is right, the dimensions are right, the pin-1 dot is right, the font can be right. Goods-in inspection, which looks at exactly those things, waves it straight through. It was never going to catch it, because the fraud is in the ink, and inspection only ever looked at the ink.

This is a field note on the one check that does catch it: asking the silicon what it is, instead of reading what someone printed on its back. On an STM32 that is two register reads and a cross-check, and it is cheap enough to put on every incoming unit. I will walk the classic case, an F401 relabelled as an F411, with a small tool I wrote to do the comparison, and the reference values it checks against.

{% note "warning" %}
The per-unit reads shown below are illustrative: the register values are the real, datasheet-documented values for the STM32F401 and F411, but the "units" are an example batch to show the method, not a capture from one specific reel. The commands, the register addresses, and the decoding are all real and reproducible on any STM32F4 with an ST-Link. Only ever do this to parts you own or are authorised to inspect.
{% endnote %}

## Why the label is the weakest identity

A part has layers of identity, and they get harder to forge as you go down. The **printed marking** is the top layer and the easiest to fake: it is literally a laser on the package. The next question people reach for is the **debug-port IDCODE**, the first thing you see when you attach SWD. That is a trap. The SW-DP IDCODE on a Cortex-M4 STM32F4 reads `0x2BA01477`, and it identifies the ARM CoreSight debug port, which is the *same* across the entire STM32F4 line. An F401 and an F411 return identical values here. If you stop at the debug IDCODE you have confirmed nothing about which part it is.

The layer that actually identifies the part is a pair of factory-programmed registers that the die reports about itself:

<figure>
  <img src="/images/relabelled-stm32/idcode-bitfields.svg" alt="DBGMCU_IDCODE at 0xE0042000: bits 31 to 16 are REV_ID, bits 11 to 0 are DEV_ID (0x431 = F411). Flash size register at 0x1FFF7A22 is 16 bits of flash size in KiB (0x0200 = 512).">
  <figcaption>The two values a relabel cannot touch: the device ID and the on-chip flash size.</figcaption>
</figure>

**DBGMCU_IDCODE**, at `0xE0042000`, carries a 12-bit `DEV_ID` in its low bits that names the part family, and a `REV_ID` in the top half for the silicon revision. **The flash size register**, at `0x1FFF7A22` on the F4 family, is a 16-bit value giving the real on-chip flash in KiB. Neither is in the firmware, neither is writable, and neither is touched by relabelling the package. They describe the die.

## Reading them on the bench

Any ST-Link and one of the usual tools gets you both values. With OpenOCD:

```text
$ openocd -f interface/stlink.cfg -f target/stm32f4x.cfg \
      -c "init; mdw 0xE0042000; mdh 0x1FFF7A22; shutdown"
0xe0042000: 10006431
0x1fff7a22: 0200
```

`mdw` reads the 32-bit IDCODE, `mdh` reads the 16-bit flash size as a halfword. If you prefer the stlink tools, `st-info --probe` prints the same facts in one shot, with `chipid` being the `DEV_ID` and `flash` the size in bytes:

```text
$ st-info --probe
Found 1 stlink programmers
  flash:      524288 (pagesize: 16384)
  sram:       131072
  chipid:     0x0431
  dev-type:   STM32F4x1
```

STM32CubeProgrammer's CLI (`STM32_Programmer_CLI -c port=SWD`) and pyOCD (`pyocd commander`, then `read32 0xE0042000`) give you the same two numbers. Pick whichever is already installed. The point is not the tool, it is that you read the die, not the lid.

## Decoding, and the cross-check that catches it

A single value is not enough on its own, which is the whole trick to doing this well. You want the two registers to *agree with each other and with the marking*. The `DEV_ID` says which part the die is; the flash size says how much memory that die actually has; and a genuine part has a known, small set of legal flash sizes. A relabel breaks at least one of those, usually both.

Here is the reference I check against, the documented `DEV_ID` values for the common STM32F4 parts and their legitimate flash sizes:

| DEV_ID | Part family | Legit flash (KiB) |
|--------|-------------|-------------------|
| 0x423  | STM32F401xB/C | 128, 256 |
| 0x433  | STM32F401xD/E | 384, 512 |
| 0x431  | STM32F411xC/E | 256, 512 |
| 0x413  | STM32F405/407/415/417 | 512, 1024 |
| 0x419  | STM32F42x/43x | 1024, 2048 |
| 0x421  | STM32F446 | 256, 512 |
| 0x441  | STM32F412 | 512, 1024 |
| 0x458  | STM32F410 | 64, 128 |

An F411 must report `DEV_ID` `0x431`. So when a part marked `STM32F411CEU6` comes back with `0x10006431` and `0x0200`, the DEV_ID is `0x431` and the flash is 512 KiB, both consistent with the marking. Genuine. When it comes back `0x10006423` and `0x0100`, the DEV_ID is `0x423`, which is an F401xB/C, and the flash is 256 KiB. The marking says F411 and the silicon says F401, twice over.

<figure>
  <img src="/images/relabelled-stm32/label-vs-silicon.svg" alt="A chip marked STM32 F411CEU6 that passes goods-in because package, marking and dimensions match. Reading its registers returns DEV_ID 0x423 (F401xB/C) and 256 KiB flash: a smaller, cheaper chip wearing an F411 label.">
  <figcaption>The marking passes every visual check. The registers do not lie.</figcaption>
</figure>

I wrote a small checker so this is not an eyeball exercise per unit. It takes the IDCODE and flash-size values, decodes them, and compares against the part marking, flagging anything where the silicon and the label disagree. Run across an example batch, all marked `STM32F411CEU6`:

```text
$ python3 stm32id.py --batch batch_example.csv
unit  marking          IDCODE     DEV_ID  silicon                 flash  verdict
-----------------------------------------------------------------------------------
U01  STM32F411CEU6    0x10006431 0x431   STM32F411xC/E            512K  ok
U02  STM32F411CEU6    0x10006431 0x431   STM32F411xC/E            512K  ok
U03  STM32F411CEU6    0x10006423 0x423   STM32F401xB/C            256K  COUNTERFEIT
     -> DEV_ID 0x423 is STM32F401xB/C, marking claims STM32F411
U04  STM32F411CEU6    0x10006431 0x431   STM32F411xC/E            512K  ok
U05  STM32F411CEU6    0x10006423 0x423   STM32F401xB/C            256K  COUNTERFEIT
     -> DEV_ID 0x423 is STM32F401xB/C, marking claims STM32F411
U06  STM32F411CEU6    0x30006431 0x431   STM32F411xC/E            512K  ok
```

Two relabelled units out of six, each caught by the silicon reporting a part number that is not the one on the lid, and the flash size agreeing with the silicon rather than the label. `U06` shows a different `REV_ID` (`0x3000` versus `0x1000`) but a genuine `DEV_ID`, which is normal: silicon revisions vary within a legitimate reel and are not a counterfeit signal on their own.

<figure>
  <img src="/images/relabelled-stm32/decision-flow.svg" alt="Per-unit inspection flow: read IDCODE and flash size register, check DEV_ID matches the marking, check flash size is in range for that DEV_ID. Both yes is a genuine PASS; either no is COUNTERFEIT, quarantine and raise a supplier claim.">
  <figcaption>The whole check, per unit. Two reads, two comparisons, a verdict.</figcaption>
</figure>

## Confirming it past the registers

If you want to be certain rather than merely confident, the smaller flash is physically provable, which is useful when money or a supplier dispute is on the line. A genuine F411 with 512 KiB has valid flash from `0x08000000` to `0x08080000`. The relabelled F401 with 256 KiB ends at `0x08040000`. Try to program or read above that boundary and the real part accepts it while the fake faults or, worse, silently aliases the access back into its real 256 KiB. A short erase-program-verify sweep past the 256 KiB mark separates them with no ambiguity, and it is exactly the condition that bites in the field: firmware laid out for a 512 KiB part, with a second image slot above `0x08040000`, simply has nowhere to live on the counterfeit, so the update writes into nothing and the device stays on the old version. The relabel does not just fail an audit, it breaks the product.

RAM size and peripheral presence give you further independent confirmation for families where they differ, but for the F401-versus-F411 case the two registers plus the flash-boundary test are already three independent agreements, which is plenty to act on.

## Making it routine

The reason this is worth writing up is that the fix is so cheap relative to the risk. Counterfeit silicon of unknown provenance is a quality and security liability you cannot quantify, and for anything maintained by firmware update a part with the wrong flash size is a guaranteed future field return. Against that, the check is two register reads at the same bench station that already flashes the board. So the recommendation is simply to automate it: have the production flashing script read `DBGMCU_IDCODE` and the flash size register, compare both against the expected part for that board, and refuse to proceed on a mismatch. Visual inspection stays, but it is no longer the thing standing between a relabelled die and your product. The silicon gets the final word, because the silicon is the one thing in the supply chain that cannot be relabelled.

That closes out this short run of posts. The [secure-boot bypass](/secure-boot-verify-install/) was a bug in the code, the [glitch-statistics piece](/glitch-statistics/) was a bug in how the measurements were read, and this one is a bug in trusting a label over the thing it is stuck to. Different layers, same habit: check what is actually there, not what you were told is there.

## References

- STM32F4 reference manuals RM0368 (F401) and RM0383 (F411) for the DBGMCU_IDCODE and flash-size register definitions and addresses.
- The respective STM32F401 and F411 datasheets for the device-ID values and legitimate flash sizes.
- SAE AS6171 and IDEA-STD-1010, the standard test methods and visual-inspection guidance for suspect and counterfeit electronic parts, for the laboratory confirmation that backs an electrical finding.
