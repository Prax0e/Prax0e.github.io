# prax0e blog

A dark, research-log style blog (inspired by 0x434b.dev) built with [Eleventy](https://www.11ty.dev/) and hosted free on GitHub Pages.

## Go live (one time)

1. Create a GitHub repo named **`Prax0e.github.io`** (gives you `https://prax0e.github.io`).
   Any other name works too; the site will be at `https://prax0e.github.io/<repo>/`.
2. Push this folder:
   ```bash
   git init -b main
   git add .
   git commit -m "Initial blog"
   git remote add origin git@github.com:Prax0e/Prax0e.github.io.git
   git push -u origin main
   ```
3. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Watch the **Actions** tab. When the run is green, the site is live.

If you use a repo name other than `<user>.github.io`, also change `url` in `src/_data/site.json`.

## Write a post

Create `src/posts/my-post.md`:

```markdown
---
title: "Breaking secure boot on X"
date: 2027-01-10
tags: [Hardware, Automotive]
excerpt: "One-line summary for the home page card."
cover: /images/my-post/cover.jpg   # optional
draft: true                        # optional: hidden on the live site
---

Your write-up in Markdown…
```

- **Topics** are just `tags`; topic pages and counts are generated automatically.
- **Images**: put them in `src/images/<post-name>/` and reference `/images/<post-name>/file.png`.
- **Callouts**:
  ```
  {% note "warning" %}Text in **Markdown**.{% endnote %}
  ```
  Kinds: `info`, `warning`, `danger`, `tip`.
- **Code** blocks get syntax highlighting: ` ```python `, ` ```c `, ` ```bash `, ` ```asm ` and so on.
- If a code block contains `{{` or `{%`, wrap it in `{% raw %}…{% endraw %}`.

Then `git add . && git commit -m "New post" && git push`.

## Preview locally

```bash
npm install
npm start          # http://localhost:8080, live reload, drafts visible
```

## Customise

| What                         | Where                          |
|------------------------------|--------------------------------|
| Title, tagline, nav, socials, PGP | `src/_data/site.json`     |
| Colours, fonts               | top of `src/css/style.css`     |
| Home page layout             | `src/index.njk`                |
| Post layout                  | `src/_includes/layouts/post.njk` |
| About page                   | `src/about.md`                 |

## Custom domain (optional)

Add a file `src/CNAME` containing e.g. `prax0e.dev`, add `eleventyConfig.addPassthroughCopy("src/CNAME")` to `eleventy.config.js`, point DNS to GitHub Pages, and set the domain under Settings → Pages.
