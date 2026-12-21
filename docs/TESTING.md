# Testing

| Layer | Runner | Where the tests are |
| --- | --- | --- |
| Frontend | [Vitest](https://vitest.dev) | `src/**/*.test.ts` and `src/**/*.test.tsx`, beside the code |
| Rust | `cargo test` | `#[cfg(test)] mod tests` at the bottom of each file, plus fixtures in `src-tauri/tests/fixtures/` |
| Homepage | `astro build` | No unit tests; the build must pass |

There are no end-to-end tests of the desktop window, so check UI changes by hand.

## Run the tests

```bash
pnpm test                          # all frontend tests
pnpm test src/lib/city-thumbnail   # tests whose path matches
pnpm type-check                    # tsc --noEmit

cargo test --workspace             # all Rust crates
cargo test -p codecity-core        # one crate
cargo test -p codecity             # the desktop crate in src-tauri/
cargo test -p codecity-core skip_dir   # tests whose name matches
```

The desktop crate embeds the static export, so `out/` must exist. Run
`pnpm build` once, or `mkdir -p out`.

A few Rust tests open a listener on `127.0.0.1`. They skip themselves when the
operating system does not permit that. Tests marked `#[ignore]` call the live
GitHub API and do not run by default.

## Write a test

- Put it beside the code it covers and name it after the behaviour, for example
  `skip_dir_known_entries`.
- Prefer pure logic. When you need files, use a unique temporary directory and
  remove it afterwards.
- Keep fixtures small and free of real names, paths and tokens.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request: type check, frontend
tests, the static export, the homepage build, and the Rust tests, with the
desktop crate on macOS.

## Check the desktop app by hand

1. Run `pnpm desktop` and open a small local folder.
2. Watch the progress screen, then cancel a second analysis part-way.
3. Orbit the city, select a building, and open its file.
4. Switch between the 3D, 2D and Network views.
5. Quit, start again, and confirm the city is still listed.
6. Run `pnpm build:desktop` before a release to catch build-only problems.
