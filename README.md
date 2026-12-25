# mx-v8

V8 with Rust bindings, built for MercuryOS: one version, with V8's own sandbox on and the settings that Chromium gives V8. This repository
holds the bindings (the crate `v8`), the few changes they need for this V8, and the build of the library for each system. V8 itself is not
here: the build fetches it from Google and applies the two small [patches](tools/mx/patches/v8) that V8 inside another project needs.

| | |
|---|---|
| V8 | 16.0.141.32, the V8 of Chromium 160 ([`v8.json`](tools/mx/v8.json)) |
| Bindings | [Lexmount's fork](https://github.com/lexmount/moli_v8) of [rusty_v8](https://github.com/denoland/rusty_v8) 158.1.0, at `ccb36a8` |
| Systems | Linux and macOS on x64 and ARM; Windows on x64 has no release yet ([`targets.txt`](tools/mx/targets.txt)) |

## Use it

```toml
[dependencies]
v8 = { git = "https://github.com/jonny-novikov/mx-v8", rev = "COMMIT", features = ["v8_enable_sandbox"] }
```

Cargo downloads the library and its bindings from the [release](https://github.com/jonny-novikov/mx-v8/releases) that
[`release-tag`](tools/mx/release-tag) names, and checks both against the release's `SHA256SUMS`. There is no other source: without that
feature, or for a system that is not in the table, the build stops and says so.

- *Offline:* put the files of a release into a folder and set `RUSTY_V8_ARCHIVE` to its absolute path.
- *A V8 of your own:* set `RUSTY_V8_ARCHIVE` to the library and `RUSTY_V8_SRC_BINDING_PATH` to its `src_binding.rs`, both as absolute paths.
- *Only checking types:* `RUSTY_V8_SKIP_DOWNLOAD=1` leaves the library out.

V8's sandbox takes no memory of Rust for an `ArrayBuffer`. Let V8 allocate it, and copy the bytes in.

The library has ICU's data inside, so a program needs no `icudtl.dat`. The bindings' own tests do: two of them read
`third_party/icu/common/icudtl.dat`, which comes with V8's sources. To run them on the library of a release:

```sh
python3 tools/mx/v8.py sources
cargo test --release --locked --features v8_enable_sandbox --lib --tests -- --exact --skip ui
```

## Build it

```sh
python3 tools/mx/v8.py sources                          # V8 and what it needs: half a minute, 3 GB
python3 tools/mx/v8.py cargo build                      # about an hour on 4 cores
python3 tools/mx/v8.py cargo test --lib --tests -- --exact --skip ui
```

It needs Python 3.11, git and rustup; on Linux also `libglib2.0-dev` and `pkg-config`, on macOS Xcode, on Windows Visual Studio 2022 with
the Windows SDK 10.0.26100. The compiler comes with the sources. Three tests of the bindings are left out, because Chromium's settings or
the sandbox leave out what they ask for; each says so where it stands.

## Release it

Write a new name into `release-tag` and commit. Then build on machines of your own, for each system on one that can run its tests:

```sh
export CARGO_BUILD_JOBS=4                       # each job takes up to 1 GB of memory
python3 tools/mx/v8.py dist aarch64-apple-darwin      # a line of targets.txt; its two files go to dist/
python3 tools/mx/v8.py test aarch64-apple-darwin
```

Bring the files of all systems into `dist/` of one checkout, and publish them there. `sums` stops when a file is missing:

```sh
python3 tools/mx/v8.py licences
python3 tools/mx/v8.py sums dist TARGET...            # without a TARGET: all of targets.txt
gh release create "$(python3 tools/mx/v8.py tag)" dist/* --target "$(git rev-parse HEAD)" --title "$(python3 tools/mx/v8.py tag)"
```

Or start [the workflow V8](.github/workflows/v8.yml) with `release`, and GitHub does all of this for every system. Without `release` it keeps
the files for a week.

## MercuryOS Core

The releases named `core-…` are MercuryOS Core, the headless browser on this V8: the program `mx-browser-cli`, the library `mx_headless`
with its header, and all licences. The name has the first letters of the commit of MercuryOS. Its source is not public. Whoever has it
builds the Core on a machine of each system:

```sh
python3 tools/mx/core.py build SOURCE TARGET          # SOURCE is the checkout of MercuryOS
python3 tools/mx/core.py check TARGET                 # opens a page with the program and with the library
python3 tools/mx/core.py pack SOURCE TARGET           # an archive in dist-core/
python3 tools/mx/core.py sums TARGET...
gh release create "$(python3 tools/mx/core.py tag SOURCE)" dist-core/* --title "MercuryOS Core"
```

## Move to another V8

1. Take the version and the revision of V8 from the Chromium release into `v8.json`, and run `v8.py sources`. A folder that V8's `DEPS`
   does not name any more, or a patch in [`patches`](tools/mx/patches) that does not apply, stops it.
2. Build, and mend the bindings where V8 renamed something. `src/module_ext.cc` writes to V8's table of roots by number; `src/binding.cc`
   holds that number, so a change stops the build.
3. Run the tests, and release.

## Whose it is

The bindings are by the Deno authors and Lexmount, under the [MIT licence](LICENSE), and so are our changes to them.
[`MOLI.md`](MOLI.md) says what Lexmount added. The licences of V8 and of all else in a library are in the `LICENSES.txt` of its release.
