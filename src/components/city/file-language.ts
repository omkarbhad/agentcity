// The editor picks its colours by file name and does not know many of the names projects use.
// Each of those is treated like a file it does know, in the same language or the closest one.

const ENDINGS: Record<string, string> = {
  "x.sh": "zsh fish ksh bats envrc mk mak pro pri awk ac am",
  "x.ps1": "psm1 psd1 bat cmd",
  "x.rb": "podspec gemspec rake ru jbuilder tf tfvars hcl nomad nix ex exs",
  "x.properties": "conf cfg cnf service desktop socket timer xcconfig editorconfig gitconfig gitmodules npmrc yarnrc flake8 pylintrc coveragerc gitignore dockerignore npmignore eslintignore prettierignore vercelignore gcloudignore helmignore gitattributes tres tscn godot import sln sum env",
  "x.json": "webmanifest code-workspace asmdef geojson topojson har avsc resolved swcrc map",
  "x.js": "json5 jsonc qml re rei res wxs",
  "x.yaml": "graphql gql graphqls prettierrc eslintrc babelrc stylelintrc clang-format clang-tidy clangd yamllint cff cabal unity prefab mat meta asset",
  "x.xml": "csproj fsproj vbproj vcxproj props targets xaml axaml plist storyboard xib entitlements resx nuspec wsdl rss atom uxml config ui qrc iml launch urdf sdf wxml xhtml drawio",
  "x.html": "svelte astro erb ejs mustache hbs razor cshtml vbhtml jsp aspx cfm gohtml tmpl tpl haml slim",
  "x.jinja": "twig njk tera",
  "x.css": "pcss postcss wxss uss",
  "x.proto": "prisma thrift capnp fbs",
  "x.rs": "zig ron wgsl move cairo nr",
  "x.cs": "sol bicep",
  "x.cpp": "cu cuh inl ipp tcc tpp glsl vert frag geom comp tesc tese hlsl metal shader cginc compute fx cl td",
  "x.s": "asm nasm ptx ll mlir",
  "x.mm": "m",
  "x.py": "pyi star gn gd nim rpy mojo",
  "x.scala": "sbt sc mill",
  "x.groovy": "nf",
  "x.go": "templ mod cue v",
  "x.hs": "purs lean idr agda",
  "x.scm": "rkt fnl",
  "x.clj": "bb",
  "x.tex": "bib sty cls",
  "x.sql": "psql pgsql mysql ddl hql cql",
  "x.md": "mdx rst adoc",
  "x.java": "pde",
  Dockerfile: "dockerfile",
}

const NAMES: Record<string, string> = {
  "x.sh": "makefile gnumakefile gradlew mvnw configure justfile procfile pkgbuild .bashrc .bash_profile .bash_aliases .zshrc .zshenv .zprofile .profile",
  "x.rb": "vagrantfile podfile brewfile fastfile appfile matchfile guardfile dangerfile gemfile.lock",
  "x.properties": "codeowners requirements.txt constraints.txt .curlrc .wgetrc",
  "x.toml": "cargo.lock poetry.lock uv.lock pdm.lock pipfile",
  "x.json": "flake.lock composer.lock pipfile.lock deno.lock bun.lock package.resolved .lintstagedrc",
  "x.yaml": "yarn.lock pubspec.lock podfile.lock",
  "x.py": "build workspace build.bazel workspace.bazel module.bazel meson.build meson_options.txt sconstruct sconscript wscript tiltfile snakefile",
  Dockerfile: "containerfile",
}

const invert = (table: Record<string, string>) =>
  new Map(Object.entries(table).flatMap(([known, names]) => names.split(" ").map((name) => [name, known])))
const BY_ENDING = invert(ENDINGS)
const BY_NAME = invert(NAMES)

const SCRIPTS: [RegExp, string][] = [
  [/\bpython/, "x.py"],
  [/\b(?:node|deno|bun)\b/, "x.js"],
  [/\bruby\b/, "x.rb"],
  [/\bperl\b/, "x.pl"],
  [/\bphp\b/, "x.php"],
  [/sh\b/, "x.sh"],
]

/** A file name the editor knows for the language of `path`. `text` helps with scripts that have no ending. */
export function languageFilenameFor(path: string, text = ""): string {
  const leaf = path.split(/[\\/]/).pop() ?? path
  const name = leaf.toLowerCase()
  if (name.endsWith(".ipynb")) return "notebook.json"
  if (/^(?:docker|container)file\./.test(name)) return "Dockerfile"
  if (name.startsWith("jenkinsfile")) return "Jenkinsfile"
  if (/^\.env(?:\.|$)/.test(name)) return "x.sh"
  const known = BY_NAME.get(name) ?? BY_ENDING.get(name.slice(name.lastIndexOf(".") + 1))
  // `mod` and `m` are endings only behind a dot.
  if (known && (BY_NAME.has(name) || name.includes("."))) return known
  if (!name.includes(".") && text.startsWith("#!")) {
    const shebang = text.slice(0, 200).split("\n", 1)[0]
    return SCRIPTS.find(([program]) => program.test(shebang))?.[1] ?? leaf
  }
  // The editor compares endings as written, and `MAIN.PY` is Python too.
  return leaf.replace(/\.[^.]+$/, (ending) => ending.toLowerCase())
}
