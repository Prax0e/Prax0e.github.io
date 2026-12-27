---
title: "Same capture, different exposure: two WPA2 networks off the air"
date: 2026-12-27
tags: [Wireless, WiFi, WPA2]
excerpt: "Same rig, same process, two home networks, and the air told me how each one was configured before I ever looked at a password. What a WPA2 handshake gives away, and what actually decides whether that matters."
cover: /images/wpa2-config-exposure/wpa2-config-exposure-cover.jpg
coverAlt: "A Flipper Zero with an ESP32 Wi-Fi module and antennas, beside the ESP32 Marauder menu"
---

Most of what I know about WPA2 I learned from slides: four-way handshake, PBKDF2, don't use TKIP. What I wanted this time was to watch it happen on real hardware, on networks I own, and see how much of a network's security posture is sitting in plain air before anyone types a password.

So I built one capture rig and pointed it at two of my own networks in turn. Same device, same process, same commands. The outcomes were different, and the interesting part wasn't that either network got "broken," because nothing did. It was how much each one told me about itself, unprompted, and how little of that depended on the encryption being strong.

{% note "warning" %}
Everything here is on my own networks, in a controlled, permission-based lab. No encryption was broken and no traffic was decrypted. Capturing or cracking handshakes on networks you don't own is illegal in most places, full stop.
{% endnote %}

## The rig

The capture side is a Flipper Zero with an ESP32 Wi-Fi module running **Marauder**, the firmware for wireless analysis. It does two jobs here: it listens, and it nudges. Clients re-authenticate constantly, on wake, on roam, on a dropped frame, and a passive listener can simply wait for that, or encourage it by knocking a client off so it reconnects. Either way, what I'm after is the moment a station and an AP set up their session.

Nothing on the Flipper decrypts anything. It writes a capture, and the analysis happens offline on a laptop. One capture feeds two tools: Wireshark to read how the network is configured, and the hashcat toolchain to test, against my own networks, whether the captured handshake would survive an offline guess.

<figure>
  <img src="/images/wpa2-config-exposure/capture-pipeline.svg" alt="Flipper plus ESP32 running Marauder captures to pcapng, which feeds Wireshark for RSN/EAPOL inspection and hcxpcapngtool to produce a .hc22000 file for hashcat">
  <figcaption>The whole pipeline. The capture is passive analysis; the offline step ran only against my own networks.</figcaption>
</figure>

## The network advertises itself

Before any handshake, an AP is already broadcasting how it wants to be talked to. Every beacon and probe response carries a **Robust Security Network** information element, element ID 48, and it is sent unauthenticated and in the clear, because a client has to read it to know how to connect. In Wireshark it decodes into exactly the fields that define the network's security. The **group** and **pairwise cipher suites** are each a four-byte selector, `00:0f:ac` followed by a type byte, where `02` is TKIP and `04` is CCMP (AES). The **AKM suite** says how you authenticate: `02` for PSK, `01` for 802.1X, `08` for SAE on WPA3. And the **RSN Capabilities** bits are where Protected Management Frames is marked required, optional, or, as I'd find in both cases, absent.

<figure>
  <img src="/images/wpa2-config-exposure/rsn-ie-structure.svg" alt="RSN information element field layout: Element ID 48, Length, Version, Group Cipher Suite, Pairwise count and list, AKM count and list, RSN Capabilities, optional PMKID and group management cipher, with suite selectors shown as a 3-byte OUI plus a type byte">
  <figcaption>The element laid out in wire order. Each cipher or AKM selector is four bytes, and every extra one lengthens the element, which is why the two networks end up with different tag lengths.</figcaption>
</figure>

The selectors are the whole vocabulary, and there's a nice quirk in them: the same `00:0f:ac` type byte means different things depending on whether it sits in a cipher field or an AKM field.

| `00:0f:ac` type | as a cipher suite | as an AKM suite |
|:---:|---|---|
| 01 | WEP-40 | 802.1X (EAP) |
| 02 | TKIP | PSK |
| 04 | CCMP-128 (AES) | FT-PSK |
| 06 | BIP-CMAC-128 (PMF) | PSK-SHA256 |
| 08 | GCMP-128 | SAE (WPA3) |

None of that needs a password. It's posture, read straight off the air. So the first thing I did on each network wasn't to attack anything; it was to filter on the RSN element and read what the AP was telling the room.

## Network A, the permissive one

<figure>
  <img src="/images/wpa2-config-exposure/sc1-rsn.png" alt="Wireshark RSN Information element: group cipher TKIP, pairwise TKIP and AES (CCM), AKM PSK, RSN Capabilities 0x0000">
  <figcaption>Network A's RSN element. The group cipher is the tell.</figcaption>
</figure>

Three things stand out, and none of them is the pairwise cipher everyone fixates on. The first is that the **group cipher is TKIP**. Group cipher has to be the lowest common denominator every associated client can speak, so a TKIP group cipher means the network is still holding the door open for TKIP-only devices, the deprecated 2004-era stream cipher the Wi-Fi Alliance has been telling people to stop shipping for years. The pairwise list offers both TKIP and AES, so a modern client negotiates CCMP, but the legacy support is right there in the group suite.

Second, **AKM is PSK**, a shared passphrase, which is the thing an offline attack ultimately targets. Third, **RSN Capabilities is `0x0000`**. Two bits in that field carry the PMF posture: MFPC (management-frame-protection capable) and MFPR (required). Both are zero here, so Protected Management Frames is neither required nor even advertised as capable. That matters more than it looks. Without PMF, deauthentication and disassociation frames are unprotected, so anyone in range can forge one and bump a client off, which is exactly the nudge that produces a fresh handshake to capture. It's also the weakness KRACK leaned on back in 2017, reinstalling keys by replaying handshake frames, and the push toward PMF and WPA3 is the long tail of that.

### What the handshake actually hands over

The four-way handshake is how the AP and client prove they both know the PSK and derive session keys from it, without ever sending the PSK. The detail that makes it capturable is that the first two messages carry everything an offline check needs.

<figure>
  <img src="/images/wpa2-config-exposure/four-way-handshake.svg" alt="Four-way handshake: M1 ANonce from AP, M2 SNonce plus MIC from client, M3 GTK plus MIC, M4 ack; M1 and M2 together give ANonce, SNonce and a MIC">
  <figcaption>M1 gives the AP nonce, M2 gives the client nonce and a MIC over it. That pair is enough to verify a passphrase guess offline.</figcaption>
</figure>

Message 1 carries the AP's nonce (ANonce). Message 2 carries the client's nonce (SNonce) and a MIC computed over the frame with a key derived from the shared secret. That derivation is the crux, so it's worth following end to end.

<figure>
  <img src="/images/wpa2-config-exposure/key-hierarchy.svg" alt="Passphrase and SSID through PBKDF2 to the PMK, then a PRF over the PMK, both nonces and both MACs to the PTK (KCK, KEK, TK); the KCK keys the MIC over message 2; an attacker guesses a passphrase, recomputes the MIC, and compares it to the capture">
  <figcaption>The whole chain. Everything feeding it except the passphrase travels in the clear, so an attacker can replay the chain offline against guess after guess.</figcaption>
</figure>

The passphrase and SSID go through PBKDF2-SHA1 with 4096 iterations to produce the 256-bit PMK. The PMK then feeds a PRF together with both nonces and both MAC addresses, all of which travel in the clear, to produce the PTK, which splits into the KCK, the KEK, and the TK. The KCK keys the MIC on message 2; the TK is what actually encrypts data afterwards. Every input to that pipeline except the passphrase is sitting in the captured handshake. So an attacker takes a candidate passphrase, runs it through the same PBKDF2 and PRF, recomputes the MIC, and compares it to the one in the capture. A match is the passphrase, with no further contact with the network and no interaction at all. That's the whole basis of WPA2-PSK offline cracking, and it's why a captured handshake is worth capturing.

On Network A, inducing a few reconnects produced clean, complete handshakes, over and over:

<figure>
  <img src="/images/wpa2-config-exposure/sc1-eapol.jpg" alt="Wireshark filtered on eapol showing repeated complete sequences of Key Message 1, 2, 3 and 4 of 4">
  <figcaption>Filtered on <code>eapol</code>: full Message 1 to 4 sequences, repeatedly. Everything the offline step needs.</figcaption>
</figure>

## Network B, the tighter one

Same rig, same process, a network configured more carefully.

<figure>
  <img src="/images/wpa2-config-exposure/sc2-rsn.png" alt="Wireshark RSN Information element: group cipher AES (CCM), pairwise AES (CCM) only, AKM PSK, shorter tag length 20">
  <figcaption>Network B's RSN element: CCMP for both group and pairwise, no TKIP. Note the shorter tag length.</figcaption>
</figure>

The difference is visible before you read a word of it. The RSN element is physically shorter, tag length 20 versus 26, because there's only one cipher in each list instead of two. It's CCMP only, no TKIP, group and pairwise, so the legacy door is shut. AKM is still PSK, and RSN Capabilities is still `0x0000`, so PMF is still not enforced here either, which is the one thing I'd change first.

The capture looked different too, and this is where I want to be precise rather than tidy:

<figure>
  <img src="/images/wpa2-config-exposure/sc2-eapol.jpg" alt="Wireshark filtered on eapol showing mostly Message 2 and Message 4 fragments, with full sequences less consistent">
  <figcaption>Network B: noisier, with a lot of lone Message 2 and Message 4 fragments and fewer clean full sets.</figcaption>
</figure>

It would be easy to write "the stronger config produced weaker captures" and move on. That would be wrong, and worth saying so. The four-way handshake is not protected by the pairwise cipher; it's the exchange that *establishes* that cipher, so CCMP versus TKIP has nothing to say about whether I can see it. PMF doesn't hide it either, because PMF protects management frames like deauth, not the EAPOL data frames. So the thinner capture on Network B tells you about my capture conditions on that run, the timing, the retries, how cooperative the clients were, not about the network being cryptographically quieter. The fuller handshakes were still there intermittently during reconnects. I'd need more controlled runs to say anything stronger than that, so I won't.

## Visibility is not compromise

A complete handshake in a capture file is not a compromised network. It means exactly one thing: offline verification of passphrase guesses is now possible. Whether that goes anywhere is decided entirely by the passphrase.

To check that on my own networks rather than assert it, I converted the capture to hashcat's format and ran it. The modern toolchain dropped the old binary `.hccapx` flow a few years back. `hcxpcapngtool` now emits the text `.hc22000` format that mode 22000 (`WPA-PBKDF2-PMKID+EAPOL`) consumes, folding the PMKID and EAPOL cases into one file:

```bash
hcxpcapngtool -o capture.hc22000 capture.pcapng
hashcat -m 22000 capture.hc22000 wordlist.txt
```

<figure>
  <img src="/images/wpa2-config-exposure/hashcat.jpg" alt="hashcat session, Hash.Mode 22000 WPA-PBKDF2-PMKID+EAPOL, target capture.hc22000, candidate passphrase of repeated sevens">
  <figcaption>Mode 22000 chewing through candidates. A short, all-numeric passphrase is a rounding error to a GPU.</figcaption>
</figure>

A weak passphrase, a run of digits, a dictionary word, a phone number, falls in the time it takes to read this sentence, because PBKDF2 with 4096 iterations is a speed bump rather than a wall once the keyspace is small. A long, random passphrase in the same rig just exhausts the wordlist and recovers nothing. Identical capture, identical tool, identical config: the outcome is set by password policy, and nothing else.

## What WPA3 changes

Everything above rests on one assumption: that capturing the handshake gives an attacker something to grind on offline. WPA3-Personal removes that assumption at the root.

<figure>
  <img src="/images/wpa2-config-exposure/wpa2-vs-wpa3.svg" alt="Side by side: WPA2-PSK four-way handshake where captured M1 and M2 enable offline cracking; WPA3-SAE commit/confirm exchange that is a password-authenticated key exchange, where a capture yields nothing, with forward secrecy and mandatory PMF">
  <figcaption>Same goal, different shape. WPA2 lets you capture the material and attack it later; SAE never puts attackable material on the air.</figcaption>
</figure>

Instead of the PSK exchange, WPA3 uses SAE, the Dragonfly handshake, which is a password-authenticated key exchange built on a Diffie-Hellman exchange. The two sides prove they know the passphrase without ever transmitting anything an eavesdropper can test against a guess. Capture the whole exchange and you still have nothing to feed a wordlist. It adds forward secrecy, so cracking one session wouldn't expose past ones, and it makes PMF mandatory rather than optional. SAE has had implementation bugs of its own (the Dragonblood family), but the specific thing this exercise exploited, offline guessing against a captured handshake, is exactly what it was designed to kill.

## What actually decides exposure

Lining the two networks up, the pattern is that encryption strength was almost a side issue. What moved the needle was configuration, and it comes down to four things:

- **Kill TKIP.** A TKIP group cipher is a standing downgrade path and a legacy liability. CCMP-only, as on Network B, is the floor.
- **Require PMF (802.11w).** Both my networks left it off. With it off, forging a deauth to force the reconnect that yields a handshake is trivial. PMF won't encrypt the handshake, but it takes away the easy, on-demand way to trigger one.
- **Make the PSK long and random.** This is the control that actually decided the offline outcome above. Everything else shapes the attack surface; the passphrase decides whether that surface leads anywhere.
- **Move to WPA3 where you can.** As covered above, SAE takes the captured-handshake attack off the table entirely. It's the one item here that fixes the cause rather than narrowing the surface.

## Why this travels beyond home Wi-Fi

I spend most of my time in embedded and automotive security, and the same shape shows up everywhere a device has to join a network with a shared secret and backward compatibility turned on for the sake of "it just works." It's IoT onboarding and provisioning networks, where a cheap client forces the whole network down to its weakest supported cipher. It's temporary setup APs that live far longer than "temporary." It's automotive infotainment and telematics joining consumer Wi-Fi with legacy modes enabled, and consumer routers shipped in mixed WPA/WPA2 mode so nothing ever fails to connect.

In every one of those, the thing that decides risk isn't whether AES is strong. It's a quiet configuration choice, a legacy cipher left enabled, PMF left off, a default passphrase, made long before anyone shows up with a capture rig.

## Final thought

The most useful result here was the one that didn't look like a result: nothing broke. Two networks, the same tooling, and the gap between them was entirely in decisions made at setup time. The air will tell you which decisions those were if you just read the RSN element, and that reading, not the cracking, is the part worth getting good at.

---

### References

- Hashcat wiki, *Cracking WPA/WPA2*: mode 22000 (`WPA-PBKDF2-PMKID+EAPOL`), the `.hc22000` format, and the deprecation of modes 2500/16800.
- ZerBea, *hcxtools* / `hcxpcapngtool`: converting a `.pcapng` capture to the hashcat 22000 hash line.
- IEEE 802.11-2020 (incorporating 802.11w-2009): RSN information element, cipher and AKM suite selectors, and Protected Management Frames.
- Wi-Fi Alliance, WPA3 and Protected Management Frames: SAE resistance to offline dictionary attacks, and guidance to retire WPA/TKIP.
- Vanhoef & Ronen, *Dragonblood*: implementation-level weaknesses in early SAE deployments.
