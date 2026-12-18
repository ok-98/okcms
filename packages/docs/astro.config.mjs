import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

export default defineConfig({
  // GitHub Pages project site: https://ok-98.github.io/okcms/. Links between pages are relative, so they work under this base.
  site: "https://ok-98.github.io",
  base: "/okcms",
  integrations: [
    starlight({
      title: "okcms",
      customCss: ["./src/styles/null-kit.css"],
      description: "A Git-based CMS with a schema you can edit in the UI, built-in translations and media wherever you want it.",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/ok-98/okcms" }],
      editLink: { baseUrl: "https://github.com/ok-98/okcms/edit/main/packages/docs/" },
      sidebar: [
        { label: "Start here", items: ["getting-started"] },
        { label: "Guides", items: [{ autogenerate: { directory: "guides" } }] },
        { label: "Reference", items: [{ autogenerate: { directory: "reference" } }] },
      ],
    }),
  ],
});
