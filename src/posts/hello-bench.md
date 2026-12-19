---
title: "Hello, bench"
date: 2026-12-01
tags: [Notes]
excerpt: "Why this blog exists, what to expect, and how the posts here are put together."
---

This is where I'll write up hardware and embedded security research: the boards I open, the debug ports I find, the protocols I poke at, and the things that break along the way.

## What goes here

- Full research write-ups, once a vendor has had time to fix things
- Shorter bench notes and cheat sheets I keep reaching for
- Tooling: scripts, harnesses and lab setups

{% note "info" %}
Everything here is personal research and doesn't represent my employer. Vulnerabilities are reported to the affected vendor before anything is published.
{% endnote %}

## How a post is written

Each post is a single Markdown file in `src/posts/`. The top of the file holds its title, date and topics:

```yaml
---
title: "Dumping SPI flash from a smart camera"
date: 2027-01-10
tags: [Hardware, IoT]
excerpt: "One sentence shown on the home page card."
cover: /images/spi-dump/cover.jpg   # optional
draft: true                         # optional: hidden from the live site
---
```

Push it to GitHub and the site rebuilds itself in about a minute.
