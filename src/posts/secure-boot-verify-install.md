---
title: "Signed, verified, and still not the code that ran"
date: 2026-12-31
tags: [Hardware, Secure Boot, Firmware]
excerpt: "A secure-boot update can check a signature, print OK, and then install completely different bytes. The signature was never the weak part. The weak part was trusting an unsigned header to say where the firmware lives. I built a small bootloader from scratch to make the bug do its thing on my own bench."
cover: /images/secure-boot-verify-install/secure-boot-verify-install-cover.svg
coverAlt: "Verify reads offset 0x100 which is signed, install reads offset 0x2100 which is unsigned"
---

Secure boot is sold as one promise: the device runs only firmware the vendor signed. People hear that and picture the whole thing standing or falling on the signature, so that is where the attention goes. Curve choice, key length, where the private key lives. All worth caring about. None of it is where these things usually break.

They break in the plumbing around the signature. The check itself passes, honestly and correctly, and then a second piece of code goes and installs something the check never looked at. This is a field note on that exact gap, the one where the bytes you *verify* and the bytes you *install* are not the same bytes. To get my hands on it properly I did not poke at anyone's product. I wrote my own small bootloader with the bug built in, on purpose, so I could watch it pass a real signature check and still run attacker code.

{% note "warning" %}
Everything below runs on my own workbench against code I wrote. The bootloader, the image format and the signing key are all mine, and the whole thing runs as a host model so the logic is the star rather than a soldering iron. The bug class is a known one (verified region versus installed region, a time-of-check to time-of-use gap in the update path); the point of rebuilding it is to understand it from the inside, not to hand anyone a working attack on a shipped device.
{% endnote %}

## The thing nobody checks

A signed firmware image is not just a blob with a signature stapled on. It has structure, and the structure is where this lives. Mine looks like a stripped-down version of what most update formats land on:

```text
offset 0x00   outer header   (magic, where things are)   <- not signed
offset 0x40   manifest       (version, length, payload hash, signature)   <- signed
offset 0x100  payload        (the actual firmware)
```

Two parts matter. The **manifest** is the signed part. It carries the firmware version, the payload length, and a SHA-256 of the payload, and an ECDSA P-256 signature covers all of that. Change one byte of the manifest or of the payload it describes and the signature stops matching. That part is solid.

The **outer header** is the unsigned part. It is transport metadata, the envelope, saying where in the file the manifest and payload sit. Nothing signs it, because conceptually it is just packaging. And that is the whole problem in one sentence: the packaging says where the firmware is, and nobody signed the packaging.

So the question that cracks it open is small and mechanical. When the bootloader verifies, which of these two sources tells it where to look? And when it later installs, which one does *that* step use? If the answer is different for the two steps, the signature is checking one place while the copy reads another.

<figure>
  <img src="/images/secure-boot-verify-install/verify-vs-install.svg" alt="One staged image. image_verify hashes the fixed signed offset 0x100 and passes. install_copy reads offset and length from the unsigned outer header, pointing at an appended attacker blob. The slot ends up holding attacker code while the signature reported OK.">
  <figcaption>The verify step and the install step read the layout from different places. One is signed, one is not.</figcaption>
</figure>

## The two functions, side by side

Here is the verify half of my bootloader. It does the right thing. It computes the payload hash at a *fixed, hardcoded* offset, for the length stated in the *signed* manifest, and compares against the signed hash:

```c
/* THE SECURE HALF: hash the real payload at the FIXED offset, for the SIGNED length */
static int image_verify(const uint8_t *img, long n, uint32_t min_ver, struct manifest *out) {
    struct outer o; memcpy(&o, img, sizeof o);
    ...
    if (!verify_sig(out)) { fprintf(stderr, "REJECT: signature invalid\n"); return -1; }
    uint8_t h[32];
    sha256(img + PAYLOAD_OFFSET, out->payload_len, h);   /* fixed offset, signed length */
    if (memcmp(h, out->payload_sha256, 32) != 0) { ...; return -1; }
    return 0;
}
```

There is nothing wrong with it. `PAYLOAD_OFFSET` is a constant, `out->payload_len` came out of the manifest that the signature just vouched for, and the hash has to match a value that is also inside that manifest. You cannot get past this function with modified firmware.

Now the install half, the function that actually writes the slot once verification has passed:

```c
/* THE BROKEN HALF: copy from the UNSIGNED outer header's offset/len */
static void install_copy(const uint8_t *img, long n) {
    struct outer o; memcpy(&o, img, sizeof o);
    ...
    memcpy(slot, img + o.payload_offset, o.payload_len);   /* uses the OUTER header */
    ...
}
```

Read those two lines against each other. `image_verify` hashes `img + PAYLOAD_OFFSET`. `install_copy` copies from `img + o.payload_offset`, and `o` is the outer header, the part nothing signed. On an honest image those two addresses are the same, so everything looks fine forever in testing. The attacker's whole job is to make them different.

## Making them different

The image builder is where I craft that. For an honest build, the outer header simply agrees with the manifest: payload at `0x100`, same length. For an attack build, I leave the genuine, correctly signed payload sitting at `0x100` so verification sails through, then I append a second blob on the end and rewrite the unsigned outer header to point there instead:

```python
# attack image: append decoy, point the UNSIGNED outer header at it
decoy_off = len(img)
img += decoy_fw
pay_off, pay_len = decoy_off, len(decoy_fw)
outer = struct.pack("<IIIII", IMG_MAGIC, MAN_OFF, len(manifest), pay_off, pay_len)
```

No key involved. I never touch the manifest, never touch the genuine payload, never forge a signature. I only edit the envelope, which is my right because the envelope is not signed. Building it prints the divergence plainly:

```text
wrote fw_attack.img: 16640 bytes | manifest says payload@0x100 len 8192 \
                                  | outer header says payload@0x2100 len 8192
```

The signed manifest still describes the firmware at `0x100`. The outer header now says the firmware is at `0x2100`, which is my appended blob.

## Watching it pass

First the honest path, so there is a baseline. A genuine v13 over a device sitting at v12:

```text
[normal update] staged image fw_v13.img (8448 bytes)
  verify: signature OK, version 13 >= floor 12
  verify: region = offset 0x100 len 8192 (fixed, from signed manifest)
  verify: hash   = b8f650d119f40d23cdb9c9cfc605fc0a24f3a47c8809c10247da58e3b6577bb1
  install: region = offset 0x100 len 8192 (from UNSIGNED outer header)
  install: hash   = b8f650d119f40d23cdb9c9cfc605fc0a24f3a47c8809c10247da58e3b6577bb1
  install: post-copy self-check PASS
[result] slot installed, running firmware is now:
         "v13 GENUINE signed release"
```

Verified hash and installed hash are identical, because the two offsets agree. This is the only case anyone ever tests, and it works, which is exactly why the bug ships.

Now the attack image through the same unmodified bootloader:

```text
[normal update] staged image fw_attack.img (16640 bytes)
  verify: signature OK, version 13 >= floor 13
  verify: region = offset 0x100 len 8192 (fixed, from signed manifest)
  verify: hash   = b8f650d119f40d23cdb9c9cfc605fc0a24f3a47c8809c10247da58e3b6577bb1
  install: region = offset 0x2100 len 8192 (from UNSIGNED outer header)
  install: hash   = 9bed67d2529c7016b07a0ab271291274b3d02821caab72c0c8055a4733696f1d
  install: post-copy self-check PASS
[result] slot installed, running firmware is now:
         "ATTACKER CODE never signed"
```

The signature check verified `b8f6...`, the genuine firmware, and reported OK. The install step then wrote `9bed...`, a completely different set of bytes, into the slot. A look at the slot afterwards removes any doubt about what landed:

```text
0000000   F   W   v   1   A   T   T   A   C   K   E   R       C   O   D
0000016   E       n   e   v   e   r       s   i   g   n   e   d  \0  \0
```

Unsigned code, running on a device whose boot log says the signature was fine.

The detail that makes this nasty is the line I labelled `post-copy self-check PASS`. A common instinct is to add a check after the copy: re-hash the slot and make sure the write worked. Mine does that too, and it passes, because it hashes the copied bytes against *themselves*. It confirms the copy was faithful, not that the copied bytes were ever the signed ones. A self-referential check is reassuring and worthless. It has to compare against the signed hash, or it is just checking that `memcpy` did its job.

## The same shape, one function over

Once you are looking for "two callers, one forgot something," the rollback protection falls out of the same mould. The anti-rollback floor stops a device accepting firmware older than what it already ran, so an attacker cannot reinstall a version whose bugs were since fixed. My normal path reads the stored floor and enforces it. Then there is a service path, the kind of UART recovery entry most bootloaders expose at reset, and it calls the very same verify function, but with one argument changed:

```c
uint32_t floor = strcmp(argv[1],"service")==0 ? 0u : floor_read();
```

The normal path passes the real floor. The service path passes zero. Same verification, same signature requirement, but a floor of zero accepts every signed version ever shipped, including the old vulnerable ones. The signature is still genuine, so nothing looks wrong:

```text
normal path refuses the downgrade:
REJECT: version 9 below floor 13
[result] update refused

service path accepts the very same signed v9:
[service update] staged image fw_v9.img (8448 bytes)
  verify: signature OK, version 9 >= floor 0
[result] slot installed, running firmware is now:
         "v9 GENUINE but vulnerable"
```

<figure>
  <img src="/images/secure-boot-verify-install/two-paths.svg" alt="Two install paths calling the same verify. The normal path reads and enforces the version floor and rejects v9 over v13. The service path, reachable over UART at reset, passes a floor of zero and accepts v9.">
  <figcaption>Same signature check, two callers. The recovery path hands it a floor of zero.</figcaption>
</figure>

Neither of these is a crypto break. Both are a trust-boundary break: a value that a security decision depends on (where the payload is, what the version floor is) is taken from somewhere the attacker controls or from a caller that quietly waived it.

## Fixing it

The fixes are small, which is the good news and also the frustrating part, because they are small enough that they should have been there. Install from the signed values, not the envelope. After copying, compare the installed slot against the *signed* hash rather than against itself. And make every path, service included, use the real floor. My fixed build is the same program with those three changes, and it turns the attack into:

```text
[normal update] staged image fw_attack.img (16640 bytes)
  verify: signature OK, version 13 >= floor 13
  verify: region = offset 0x100 len 8192 (fixed, from signed manifest)
  install: region = offset 0x100 len 8192 (from SIGNED manifest)
  install: installed slot matches the signed hash, committed
[result] slot installed, running firmware is now:
         "v13 GENUINE signed release"
```

Same attack image, but now the installer reads from the signed offset, so the appended blob is simply never looked at, and the genuine v13 installs. The downgrade over the service path now hits the real floor and gets `REJECT: version 9 below floor 13`, exactly like the normal path. A genuine update still installs cleanly, which is the part you have to re-check after any fix like this, because the easy mistake is to harden the thing into refusing legitimate images too.

If I had to compress the lesson into things to look for next time I read an updater:

- The offset and length used to **verify** must be the same ones used to **install**. If either comes from an unsigned header, that is the bug.
- A post-install integrity check has to compare against the **signed** hash. Comparing the slot against itself proves nothing.
- Every entry point that installs firmware (normal, recovery, factory, service) has to enforce the **same** version floor. One lenient caller is the whole hole.
- Treat the unsigned outer header as hostile transport data, never as a source of truth for a security decision.

The signature was fine the whole time. It always is. The gap is in the ordinary-looking C around it, and that is exactly where it is worth reading slowly.

This is the first of a short run of posts pulled from the same stretch of secure-boot and hardware work. Next I want to write up something from the measurement side, where a glitch campaign's headline numbers fell apart once I split "the chip gave a wrong answer" from "the chip just reset," which are very different things wearing the same label. If you want the companion hardware piece, the [UART to root write-up](/tl-wr850n-uart/) is the other end of the same spectrum: no crypto at all, just a serial port that trusted whoever showed up.

## References

- NIST SP 800-193, Platform Firmware Resiliency Guidelines (protection, detection and recovery for device firmware).
- The time-of-check to time-of-use (TOCTOU) class, CWE-367, which is the family this verify-versus-install gap belongs to.
- For the signing side, any ECDSA P-256 with SHA-256 reference; here the signer uses the Python `cryptography` library and the bootloader verifies with OpenSSL, so both ends are real.
