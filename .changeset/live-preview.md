---
"okcms": minor
---

Live preview: a **Preview** button shows the site's real page next to the form, and the page changes while you type, before saving. It works with static sites. Add `siteUrl` and each collection's `page` to the schema (or fill them in under **Content model**), load `preview.js` in the site's layout, and mark elements with `data-okcms`. `okcms dev --site-url http://localhost:3000` previews a local site.
