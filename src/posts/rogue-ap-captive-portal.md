---
title: "A familiar name is enough: rogue APs and captive-portal trust"
date: 2026-12-27
tags: [Wireless, WiFi, Rogue AP]
excerpt: "I stood up a second Wi-Fi network in my lab with a name a phone already trusted. No encryption was broken. The phone joined on its own, and a login page did the rest."
cover: /images/rogue-ap-captive-portal/rogue-ap-captive-portal-cover.jpg
coverAlt: "A hand holding a phone with a duplicated Wi-Fi name, a warning symbol, a sign-in form, and a hooded figure behind it"
---

You walk into a café, the Wi-Fi list has the name you expect, you tap it, a login page appears, and you type something in. Every part of that is a habit, and every habit is an assumption. The one I wanted to test was the first one: what happens if the network with the familiar name isn't the café's?

So I built the other side of that moment in my own lab, a second access point carrying a name a device already trusted, and watched a phone walk into it. The write-up that follows is deliberately about the *trust*, not the toolkit. There's nothing here you could point at a stranger, and that's on purpose. The point isn't how to run the trick; it's why it works on people who are paying attention.

{% note "warning" %}
This was a closed lab: my own access point, my own phone, my own SSID, and dummy credentials I typed myself. No real users and no real networks were involved. Standing up a look-alike access point to capture other people's credentials is illegal and is not what this post is for. It's here so you can recognise and avoid it.
{% endnote %}

## This one isn't about cryptography

My last write-up was all ciphers and handshakes: WPA2 configuration, what the air gives away, whether a captured handshake survives offline. This is the opposite kind of problem. Nothing here is encrypted or decrypted. WPA2 or WPA3, strong passphrase or weak, none of it matters, because the attack never touches the crypto. It touches the moment *before* the crypto, the decision about **which network to trust in the first place**. That decision is made on a string of text, the SSID, and a string of text is the easiest thing in the world to copy.

## How the trap is set

Phones are built to be helpful. Every network you've joined gets saved to a **Preferred Network List**, and your device will happily rejoin anything on that list the moment it sees the name again, no prompt, no tap. For open networks it will often re-join automatically, and devices even advertise what they're looking for. That convenience is the whole weakness: if an access point simply claims a name that's on your PNL, your phone treats it as an old friend. That's the "evil twin," and the PNL-aware version of it is the long-documented **KARMA** family of attacks.

<figure>
  <img src="/images/rogue-ap-captive-portal/evil-twin-concept.svg" alt="A real AP and a rogue AP both advertising SSID CoffeeWiFi; a phone auto-joins the rogue because its signal is stronger; a captive portal then collects typed credentials">
  <figcaption>Same name, stronger signal. The phone chooses by the name it knows, and a captive portal does the rest.</figcaption>
</figure>

Two access points, one name. A phone picks by familiarity and signal strength, not by identity, because an open network gives it no identity to check. A small shove, knocking a device off the real AP so it reconnects, isn't even always necessary; the device often comes on its own.

<figure>
  <img src="/images/rogue-ap-captive-portal/karma-pnl-flow.svg" alt="A phone sends a probe asking if a known network is nearby, the rogue AP answers claiming to be that network, and the phone associates to the name it trusts">
  <figcaption>The phone asks for a name it knows; the rogue AP simply says yes. Classic KARMA read the whole list straight off the probes.</figcaption>
</figure>

The variants are worth separating, because they fail in different ways. A plain **evil twin** stands up an AP with a known SSID and waits for clients to prefer it. **KARMA** went further: devices used to broadcast their entire Preferred Network List in directed probe requests, so a rogue AP could read the list and answer to whatever name it saw, turning a guess into a certainty. Modern phones mostly closed that off by acting only on broadcast probes for open networks, which is why classic KARMA is less reliable today, and why **MANA**-style attacks were built to answer those broadcast probes and reconstruct the lists anyway. The arms race is real, but the premise underneath every version is the same: the client authenticates the network by its name, and the name is forgeable.

## A name you already know

Here's the moment on the phone. The real network it's connected to, and directly beneath it in the available list, the same name again, the one I stood up:

<figure>
  <img src="/images/rogue-ap-captive-portal/duplicate-ssid.png" alt="Android Wi-Fi settings showing a network connected, and an identical SSID listed again below under Networks, labelled FAKE">
  <figcaption>The connected network, and the imposter with the identical name a line below. From the Wi-Fi list, they are indistinguishable.</figcaption>
</figure>

From the user's side there is nothing to notice. The name is right. It looks familiar. It says "saved." No phone shows you a network's true owner, because open Wi-Fi has no owner to show. The name is the entire identity, and the name is exactly what was copied.

## The login page opens itself

You don't even have to open a browser. Every modern OS runs a **captive-portal check** the instant it joins a network. Android quietly fetches `connectivitycheck.gstatic.com/generate_204` and expects an empty `204`; Apple hits `captive.apple.com/hotspot-detect.html` and expects the word "Success." If something intercepts that probe and answers with an HTTP redirect instead of the expected `204`, the OS concludes the network needs a login and pops the page up on its own. (There's even a standard for doing this cleanly, RFC 7710, where the network announces its portal through DHCP; the attacker just doesn't need the polite version.)

<figure>
  <img src="/images/rogue-ap-captive-portal/captive-portal-flow.svg" alt="Sequence: phone joins the open SSID, sends the connectivity-check probe, the rogue AP answers with a 302 redirect to its portal, the OS auto-opens the page, the user POSTs an email and password, and the portal logs the credentials">
  <figcaption>The sequence, end to end. Every step is the operating system behaving exactly as designed; the attacker only supplies the redirect.</figcaption>
</figure>

<figure>
  <img src="/images/rogue-ap-captive-portal/captive-portal.png" alt="A captive portal served over the rogue network, asking for a Gmail email and password under a 'Guest WiFi' banner">
  <figcaption>The portal from the lab run, asking for a Gmail login. I've stripped out the real provider brand it was imitating; in the wild it would wear one. Email, password, a button: the shape of every hotspot page people sign into.</figcaption>
</figure>

That auto-launch is the clever part, because it isn't the attacker being clever, it's the operating system doing its normal job. The page that appears can ask for anything, and asking for an email and a password is precisely what legitimate café, hotel and airport portals already do. The user is in a flow they've completed a hundred times. Nothing about it feels like an attack.

## There's nothing to crack

Whatever gets typed into that page is simply *received*. No encryption stands between the form and whoever is running the portal, because the form is the endpoint. In my lab the dummy address and password I entered came straight back out the other side in plain text:

<figure>
  <img src="/images/rogue-ap-captive-portal/portal-capture.png" alt="The portal and, beside it, the capture device's handler log showing the dummy email and password that were submitted">
  <figcaption>The portal next to the capture device's handler log. The dummy email and password I typed appear in the clear the moment I submit, not decrypted, just received.</figcaption>
</figure>

This is the uncomfortable inversion. The entire WPA2 and WPA3 apparatus, the four-way handshakes, PBKDF2 and AES, exists to protect data *in transit on a network you trust*. None of it has anything to say about a user volunteering a password to a form on a network they shouldn't have trusted. The strongest encryption in the world sits one layer below the mistake.

## Why it works

Stripped down, the attack runs on four things, and not one of them is technical. There's the **familiar SSID**, which is free to copy. There's **auto-connect**, which removes the one moment the user might have hesitated. There's the **automatic captive-portal popup**, which makes the login feel system-blessed. And there's **habit and urgency**: people on public Wi-Fi want to be online *now*, and a login prompt is just background noise. The encryption never enters into it, which is why "but it's WPA2" is no comfort here.

## How to not fall for it

Because the weakness is behavioural, the defences are too, and they're cheap:

- **Turn off auto-join for open and public networks**, and "forget" café, airport and hotel SSIDs after you leave. A name that isn't on your PNL can't be silently rejoined.
- **Treat every captive portal as untrusted.** Never enter a reused password, and never your email *account* password, into one. If a "free Wi-Fi" page wants your Google or Microsoft login, that's the tell, because real hotspots don't need it.
- **Do sensitive things on mobile data.** Banking, email, anything with a real login: use the cellular connection, not the café's Wi-Fi, full stop.
- **Enable phishing-resistant MFA**, a passkey or a hardware key, on the accounts that matter, so a captured password alone is worthless.
- **Prefer WPA3, Enhanced Open or Passpoint** networks where they exist. They bring authentication and encryption to the join itself, which is exactly the step an open evil twin exploits.
- **If you can, verify the name with staff.** It's a low-tech check, but the attack is a low-tech trick.

None of that requires tooling. It requires treating the network name as a claim rather than a fact.

## Why this goes past the café

I work mostly in embedded and automotive security, and the café is just the friendliest version of a pattern that shows up wherever a device joins a network by name and trusts what answers. It's enterprise guest Wi-Fi, where a cloned guest SSID harvests corporate logins. It's IoT onboarding, where a device looks for a known provisioning SSID and will pair with whatever claims it. It's automotive infotainment and telematics, where head units and companion-app flows join Wi-Fi to pull updates or pair a phone. And it's the airport and hotel hotspots that are the native habitat of the "sign in to continue" page. In every case the same substitution works, because the device is doing what it was told to do: trust the name.

## Final thought

Nothing broke. That's the whole lesson for the second time running. The WPA2 post was about configuration deciding exposure; this one is about a name deciding trust. Both land in the same place: the failure happens well before any attacker needs a clever exploit, in a quiet default nobody looks at. Familiarity isn't a security property. It just feels like one, and that feeling is the thing being attacked.

---

### References

- MITRE ATT&CK, T1557.004, *Adversary-in-the-Middle: Evil Twin*: rogue APs, PNL probe responses, and credential capture.
- KARMA attack and the Preferred Network List: how a rogue AP adopts an SSID a client is already looking for.
- Captive-portal detection: Android `connectivitycheck.gstatic.com/generate_204`, Apple `captive.apple.com/hotspot-detect.html`, and RFC 7710 (Captive-Portal Identification).
- Wi-Fi Alliance, WPA3, Enhanced Open (OWE) and Passpoint: authenticated and encrypted alternatives to open Wi-Fi.
- CISA and FIDO Alliance guidance on phishing-resistant MFA (passkeys, hardware security keys).
