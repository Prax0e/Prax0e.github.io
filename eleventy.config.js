import { HtmlBasePlugin } from "@11ty/eleventy";
import pluginRss from "@11ty/eleventy-plugin-rss";
import syntaxHighlight from "@11ty/eleventy-plugin-syntaxhighlight";
import markdownItAnchor from "markdown-it-anchor";

export default function (eleventyConfig) {
  eleventyConfig.addPlugin(HtmlBasePlugin);
  eleventyConfig.addPlugin(pluginRss);
  eleventyConfig.addPlugin(syntaxHighlight);

  eleventyConfig.addPassthroughCopy("src/css");
  eleventyConfig.addPassthroughCopy("src/images");

  // Heading anchors (so you can link to #section in long writeups)
  eleventyConfig.amendLibrary("md", (md) =>
    md.use(markdownItAnchor, {
      level: [2, 3],
      permalink: markdownItAnchor.permalink.headerLink(),
    })
  );

  // Posts with `draft: true` show up in `npm start` but never in the published site
  eleventyConfig.addPreprocessor("drafts", "md", (data) => {
    if (data.draft && process.env.ELEVENTY_RUN_MODE === "build") return false;
  });

  // ---- Filters ----
  eleventyConfig.addFilter("readableDate", (d) =>
    new Date(d).toLocaleDateString("en-GB", {
      day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
    })
  );
  eleventyConfig.addFilter("isoDate", (d) => new Date(d).toISOString().slice(0, 10));
  eleventyConfig.addFilter("year", (d) => new Date(d).getUTCFullYear());
  eleventyConfig.addFilter("readingTime", (html = "") => {
    const words = html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
    return `${Math.max(1, Math.round(words / 220))} min read`;
  });
  eleventyConfig.addFilter("topicTags", (tags = []) => tags.filter((t) => t !== "posts"));
  // Stable colour per tag, used for card thumbnails without a cover image
  eleventyConfig.addFilter("tagHue", (tag = "") => {
    let h = 0;
    for (const c of String(tag)) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  });

  // ---- Shortcodes ----
  // {% note "warning" %}Markdown here{% endnote %}  — kinds: info, warning, danger, tip
  eleventyConfig.addPairedShortcode("note", function (content, kind = "info") {
    const md = eleventyConfig.markdownLibrary;
    const body = md ? md.render(content) : content;
    return `<aside class="note note-${kind}"><div class="note-label">${kind}</div>${body}</aside>`;
  });

  // ---- Collections ----
  eleventyConfig.addCollection("topics", (api) => {
    const counts = {};
    api.getFilteredByTag("posts").forEach((p) =>
      (p.data.tags || []).forEach((t) => {
        if (t !== "posts") counts[t] = (counts[t] || 0) + 1;
      })
    );
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  });

  eleventyConfig.addCollection("postsByYear", (api) => {
    const byYear = {};
    api.getFilteredByTag("posts").reverse().forEach((p) => {
      const y = p.date.getUTCFullYear();
      (byYear[y] ||= []).push(p);
    });
    return Object.entries(byYear)
      .sort((a, b) => b[0] - a[0])
      .map(([year, posts]) => ({ year, posts }));
  });
}

export const config = {
  dir: { input: "src", includes: "_includes", data: "_data", output: "_site" },
  markdownTemplateEngine: "njk",
  htmlTemplateEngine: "njk",
  // Set by the GitHub Action: "/" for <user>.github.io repos, "/<repo>/" otherwise
  pathPrefix: process.env.PATH_PREFIX || "/",
};
