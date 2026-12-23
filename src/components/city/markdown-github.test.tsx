import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./mermaid-diagram", () => ({ MermaidDiagram: () => null }))
vi.mock("@/lib/opened-files", () => ({}))

import { headingSlug } from "./markdown-github"
import { MarkdownPreview } from "./markdown-preview"

const render = (source: string, props = {}) => renderToStaticMarkup(<MarkdownPreview source={source} {...props} />)
const github = { repoUrl: "https://github.com/acme/tool", filePath: "docs/README.md" }

describe("READMEs as GitHub shows them", () => {
  it("keeps the links, lists and code inside an alert", () => {
    const html = render("> [!WARNING]\n> See [the guide](https://example.com) and `run`.\n>\n> - one\n> - two")
    expect(html).toContain("Warning</span>")
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain("two</li>")
    expect(html).not.toContain("[!WARNING]")
    expect(render("> just a quote")).toContain("<blockquote")
  })

  it("gives headings the ids that a table of contents links to", () => {
    expect(headingSlug("What's new in v2.0?")).toBe("whats-new-in-v20")
    const html = render("[Go](#rocket-quick-start)\n\n## :rocket: Quick Start\n\n## Usage\n\n## Usage\n\n<h2>As HTML</h2>")
    for (const id of ["rocket-quick-start", "usage", "usage-1", "as-html"]) expect(html).toContain(`id="user-content-${id}"`)
    expect(html).toContain('href="#rocket-quick-start"')
    expect(html).toContain("🚀 Quick Start")
  })

  it("leaves emoji names in code and unknown names alone", () => {
    const html = render("`:rocket:` and :not_an_emoji: at 10:30:45")
    expect(html).toContain(":rocket:</code>")
    expect(html).toContain(":not_an_emoji: at 10:30:45")
  })

  it("lays out HTML tables as written", () => {
    const html = render('<table><tr><td align="center" colspan="2" width="50%" valign="top"><b>A</b></td></tr></table>')
    expect(html).toMatch(/<td[^>]*colSpan="2"/i)
    expect(html).toMatch(/<td[^>]*width="50%"/)
    expect(html).toMatch(/<td[^>]*valign="top"/)
    expect(html).toMatch(/<td[^>]*text-align:center/)
  })

  it("finds pictures wherever a README points", () => {
    const raw = "https://raw.githubusercontent.com/acme/tool/HEAD"
    expect(render("![](/assets/a.png)", github)).toContain(`src="${raw}/assets/a.png"`)
    expect(render("![](../img/b.png)", github)).toContain(`src="${raw}/img/b.png"`)
    expect(render("![](my%20shot.png)", github)).toContain(`src="${raw}/docs/my%20shot.png"`)
    expect(render("![](https://github.com/acme/tool/blob/main/c.png)")).toContain('src="https://github.com/acme/tool/raw/main/c.png"')
    expect(render('<picture><source srcset="x.png 1x, x@2x.png 2x"><img src="x.png"></picture>', github)).toContain(
      `${raw}/docs/x.png 1x, ${raw}/docs/x%402x.png 2x`,
    )
  })

  it("shows the picture for the theme of the app only", () => {
    const html = render(
      "![](https://e.com/d.png#gh-dark-mode-only) ![](https://e.com/l.png#gh-light-mode-only)\n\n" +
        '<picture><source media="(prefers-color-scheme: dark)" srcset="https://e.com/pd.png"><source media="(prefers-color-scheme: light)" srcset="https://e.com/pl.png"><img src="https://e.com/p.png"></picture>',
    )
    expect(html.includes("/d.png")).not.toBe(html.includes("/l.png"))
    expect(html.includes("pd.png")).not.toBe(html.includes("pl.png"))
    expect(html).not.toContain("prefers-color-scheme")
  })

  it("sets math and leaves prices alone", () => {
    expect(render("Einstein: $E = mc^2$.")).toContain("katex")
    expect(render("```math\n\\sum_i x_i\n```")).toContain("katex-display")
    const prices = render("It costs $5 and $10, or $ 20 $.")
    expect(prices).not.toContain("katex")
    expect(prices).toContain("$5 and $10, or $ 20 $.")
  })

  it("reads the language of a code block however it is written", () => {
    expect(render("```js {1,3}\nconst a = 1\n```")).toContain("hljs-keyword")
    expect(render("```TOML\na = 1\n```")).toContain("hljs-")
    expect(render("```dockerfile\nFROM node\n```")).toContain("hljs-keyword")
    expect(render("```ts:src/a.ts\nconst a = 1\n```")).toContain(">ts<")
    expect(render("```{python}\nimport os\n```")).toContain("hljs-keyword")
  })

  it("links footnotes both ways and keeps numbered lists going", () => {
    const html = render("Text[^1].\n\n[^1]: The note.\n\n3. three\n4. four")
    expect(html).toContain('id="user-content-fn-1"')
    expect(html).toContain('href="#fn-1"')
    expect(html).toContain('<ol start="3"')
  })

  it("still removes scripts, handlers and unsafe links", () => {
    const html = render('<script>x()</script><img src="a" onerror="x()"><a href="javascript:x()">y</a><blockquote data-alert="note" style="position:fixed">z</blockquote>')
    expect(html).not.toMatch(/<script|onerror|javascript:|position/)
  })
})
