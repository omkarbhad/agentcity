# Contributing to Agentcity

Thanks for helping. Agentcity is a Tauri 2 desktop app with a Next.js frontend
and a Rust backend. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Report a bug or ask for a feature

Use the [issue forms](https://github.com/omkarbhad/agentcity/issues/new/choose).
For a security problem, follow [SECURITY.md](SECURITY.md) instead of opening a
public issue.

## Set up

You need Node.js 22, pnpm 9.15.0, stable Rust and the Tauri system packages.
[Getting Started](docs/GETTING-STARTED.md) lists them for each platform.

```bash
pnpm install
pnpm desktop     # the desktop app
pnpm dev         # the interface alone, without the Rust backend
```

[Development](docs/DEVELOPMENT.md) covers the code layout and how to add an RPC
method or a language.

## Before you open a pull request

Run what CI runs:

```bash
pnpm type-check
pnpm test
pnpm build
cargo test --workspace
```

If you changed Rust code, also run `cargo clippy --workspace --all-targets`. If
you changed the homepage, run `pnpm --dir homepage install`,
`pnpm lint:homepage` and `pnpm build:homepage`.

- Branch from `main` and keep each pull request to one change.
- Add screenshots or a short clip for visible changes.
- Link the issue, for example `Closes #12`.
- Do not reformat files you are not otherwise changing. The Rust code has not
  been run through `cargo fmt` as a whole.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/) with an
optional scope: `feat(mcp): ...`, `fix(core): ...`, `docs: ...`, `perf: ...`,
`refactor: ...`, `chore: ...`, `ci: ...`. Write the subject in the imperative
and keep it under about 72 characters.

## License

Contributions are accepted under the [MIT License](LICENSE). If you copy code,
fonts or images from another project, check that its license allows it and add
it to [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
