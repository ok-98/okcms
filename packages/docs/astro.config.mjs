import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

// null-kit's mono themes are keyed to data-theme="mono" / "mono-dark"; Starlight
// writes "light" / "dark" on <html>. Re-key the real theme files so the docs get
// the theme's semantic tokens (--color-primary, --color-base-*, …) unchanged.
const nullKitMonoThemes = {
  name: "null-kit-mono-themes",
  transform(code, id) {
    if (!/null-kit[\\/]dist[\\/]themes[\\/]mono(-dark)?\.css/.test(id)) return;
    return code.replaceAll('data-theme="mono-dark"', 'data-theme="dark"').replaceAll('data-theme="mono"', 'data-theme="light"');
  },
};

export default defineConfig({
  // GitHub Pages project site: https://ok-98.github.io/okcms/. Links between pages are relative, so they work under this base.
  site: "https://ok-98.github.io",
  base: "/okcms",
  vite: { plugins: [nullKitMonoThemes] },
  integrations: [
    starlight({
      title: "okcms",
      customCss: ["null-kit/themes/mono", "null-kit/themes/mono-dark", "./src/styles/null-kit.css"],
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
