import { LanguageDescription } from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { describe, expect, it } from "vitest"
import { languageFilenameFor } from "./file-language"

const language = (path: string, text?: string) =>
  LanguageDescription.matchFilename(languages, languageFilenameFor(path, text))?.name

describe("languageFilenameFor", () => {
  it("knows every name it points to", () => {
    const names = "a.zsh a.bat a.tf a.ini a.json5 a.lock/flake.lock a.graphql a.csproj a.svelte a.twig a.pcss a.prisma a.zig a.sol a.glsl a.asm a.m a.pyi a.sbt a.nf go.mod a.lean a.rkt a.bb a.bib a.psql a.rst a.pde a.dockerfile Cargo.lock"
    for (const name of names.split(" ")) expect(language(name), name).toBeDefined()
  })

  it.each([
    ["app/build.gradle", "Groovy"],
    ["settings.gradle.kts", "Kotlin"],
    ["gradlew", "Shell"],
    ["gradlew.bat", "PowerShell"],
    ["gradle/wrapper/gradle-wrapper.properties", "Properties files"],
    ["Makefile", "Shell"],
    ["Dockerfile.dev", "Dockerfile"],
    ["docker/Containerfile", "Dockerfile"],
    [".env.local", "Shell"],
    [".gitignore", "Properties files"],
    ["Cargo.lock", "TOML"],
    ["infra/main.tf", "Ruby"],
    ["Main.ELM", "Elm"],
    ["ViewController.m", "Objective-C++"],
    ["setup.cfg", "Properties files"],
    ["src/main.rs", "Rust"],
    ["analysis.ipynb", "JSON"],
  ])("%s is %s", (path, name) => expect(language(path)).toBe(name))

  it("reads the first line of a script without an ending", () => {
    expect(language("bin/tool", "#!/usr/bin/env python3\n")).toBe("Python")
    expect(language("bin/tool", "#!/bin/bash\n")).toBe("Shell")
    expect(language("LICENSE", "MIT")).toBeUndefined()
    expect(language("mod", "not a go.mod")).toBeUndefined()
  })
})
