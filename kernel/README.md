# kernel/

Linux built as one wasm module (`arch/wasm`, grown from Joel Severin's
linux-wasm port), with the kwemu aarch64 CPU (`src/`, contract in
`include/kw_emu.h`, ABI 7) linked in to run unmodified aarch64 user space,
and the bundle that carries it with the base initramfs (the guest side is
in the top-level `guest/`, its README.md).

Main's `kernel/build.sh` is multi-series: it defaults to **Linux 5.15.227**
(`kernel/patches/linux/`, 75 patches; [LINUX5.15.md](LINUX5.15.md)), and
`KERNEL_SERIES=3.18` selects **Linux 3.18.140**
(`kernel/patches/linux-3.18/`; [LINUX3.18.md](LINUX3.18.md)) and
`KERNEL_SERIES=4.19` selects **Linux 4.19.325**
(`kernel/patches/linux-4.19/`; [LINUX4.19.md](LINUX4.19.md)). **Linux
7.3.8** (stable) and **Linux 6.18.70** (experimental backport;
[LINUX6.md](LINUX6.md)) are other release-catalog/branch kernel lines,
not offered by main's `KERNEL_SERIES` selector. The deployed "Choose a
machine" catalog (staged by `.github/workflows/pages.yml` from the upstream
release and the fork releases `linux6-v0.1`, `linux5-v0.1`, `linux4-v0.1`,
`linux3-v0.1`, `tinycore-v0.1` and `libreelec-v0.1`) offers:

| Kernel | Status | Distros | Default |
| --- | --- | --- | --- |
| Linux 7.3.8 | stable | Alpine 3.24, Debian 13, LibreELEC 12 (Kodi) | debian |
| Linux 6.18.70 | experimental | Alpine 3.24, Debian 13, LibreELEC 12 (Kodi), Tiny Core 17.0 | alpine |
| Linux 5.15.227 | experimental | Alpine 3.24 | alpine |
| Linux 4.19.325 | experimental | Alpine 3.24 (ext4) | alpine |
| Linux 3.18.140 | experimental | Alpine 3.24 (ext4) | alpine |

The overview is the top-level README.md; the reference for changing
anything here is in `.agents/` (start at [.agents/kernel.md](../.agents/kernel.md)).

| Path | What |
| --- | --- |
| `build.sh` | every kernel-side build step (below); `KERNEL_SERIES=5.15` (default), `4.19` or `3.18` |
| `patches/linux/` | the Linux 5.15.227 series (base `9bdc23a21e3`), 75 patches, applied as branch `kw-arm64-user` in `vendor/src/linux-wasm-kernel` (.agents/kernel.md, Tree and patch workflow) |
| `patches/linux-3.18/` | the Linux 3.18.140 series (base `d212db1ffd40`); `series` applies three aggregate patches (wasm arch port, kwemu drivers, core kernel/mm/fs/build fixes); the adapted component patches and `series-core`/`series.mmfs` sit alongside |
| `patches/linux-4.19/` | the Linux 4.19.325 series (base `a67e7cdde7cc`), one patch per porting step in `series` |
| `patches/llvm/` | the wasm-ld patches (.agents/toolchain.md) |
| `tools/` | `bundle.mjs` (the bundle), `kwdiff.mjs` (the UP-to-SMP patch), `kwsparse.mjs`, `fix-wasm-name-count.py` (3.18/4.19 name-section repair before lowering), `fake-llvm/` (Kbuild's toolchain wrapper), `env.sh` (host tools and the build helpers) |
| `LINUX5.15.md` | Linux 5.15.227 notes: changes, build/run, tests, gaps |
| `LINUX3.18.md` | Linux 3.18.140 notes: port, build/run, status, gaps |
| `LINUX4.19.md` | Linux 4.19.325 notes: port, build/run, status, gaps |
| `LINUX6.md` | Linux 6.18.70 backport notes: changes, build/run, tests, gaps |

## Build

`./setup.sh` (repository root) checks the prerequisites and runs `zig
build` and `kernel/build.sh all`. Steps, each on its own:

| Step | Output |
| --- | --- |
| `toolchain` | `wasm-ld` from LLVM 22.1.8 with `patches/llvm/` (clang 22 comes from the system; .agents/toolchain.md) |
| `binaryen` | Binaryen 134.a in `vendor/toolchain/binaryen` (`lower` fetches it if needed) |
| `kernel` | the UP kernel `vendor/build/kernel/vmlinux` (wasm64) with kwemu from `zig-out/lib/libkwemu.a`, then `lower` and the bundle; the quick loop |
| `smp` | the SMP kernel in `vendor/build/kernel-smp`, then the bundle with its patch |
| `lower` | `vmlinux32.wasm`, the 32-bit-memory build every host runs |
| `datadisk` | `vendor/build/disk/kwdata.kwsparse.gz`, the data disk template |
| `base` | the base initramfs `vendor/build/initramfs/base.cpio` and `base-test.cpio` (`guest/build.sh base`) and the bundle `vendor/build/bundle/unkernel.wasm` (kernel, base initramfs, command line, template, SMP patch), also copied to `web/kernel/`; `KW_BASE_OUT=dir` writes all three to dir and copies nothing |
| `distro [NAME...]` | the distro images `vendor/build/distro/NAME.{erofs,ext4}`, their ids `NAME.id` and the index `distros.json` (`guest/build.sh distro`) |
| `all` | all of the above |
| `stats` | `vendor/build/bundle/unkernel-stats.wasm`, kwemu with exit counters (`--stats`; not in `all`) |

`KERNEL_SERIES=3.18` and `KERNEL_SERIES=4.19` build Linux 3.18.140 and
4.19.325 instead of 5.15.227: their kbuild has no usable `LLVM=1`, so
`build.sh` passes the `fake-llvm` toolchain wrappers and host compiler
explicitly, merges `kw_smp.config` with `scripts/kconfig/merge_config.sh`,
and runs `kernel/tools/fix-wasm-name-count.py` before lowering. Build
their Alpine images with `KW_DISTRO_FORMATS=ext4` (neither has a usable
erofs; see [LINUX3.18.md](LINUX3.18.md) and [LINUX4.19.md](LINUX4.19.md)).

`kernel`, `smp`, `lower` and `datadisk` refresh the bundle when
`base.cpio` exists, and `distros.json` (its ABI and base id) when there are
images. `KSRC`, `KOUT`, `KOUT_SMP` and `KW_BUILD` build another tree or into
another output root; the header of `build.sh` lists every variable.
Downloads are pinned (`build.sh`, `tools/env.sh`, `guest/**/pins.sh`).

## Run

```sh
node js/cli.ts                                                    # Alpine on the bundle; Ctrl-] quits; --help lists options
node js/cli.ts --distro debian                                    # Debian; --distro none: the base shell
node js/cli.ts --append "console=hvc0 rdinit=/usr/bin/kwtest"     # kernel tests as /init (no distro)
node js/cli.ts --cpus 2 --append "console=hvc0 rdinit=/usr/bin/kwtest"   # the same on the SMP kernel
node js/cli.ts --kernel vendor/build/kernel/vmlinux --append "console=hvc0 rdinit=/usr/bin/kwtest"   # the wasm64 build (with base.cpio)
node js/cli.ts --data /tmp/kwdata.img                             # with the data disk at /data (changes persist)
```

For 3.18 or 4.19, build with `KERNEL_SERIES=3.18` or
`KERNEL_SERIES=4.19` and boot its Alpine ext4 image with
`node js/cli.ts --distro alpine` (or the catalog's `linux-3.18` or
`linux-4.19` entry on the page when staged). The deployed page's first-load chooser uses
`?choose=1`, `?kernel=<id>` and `?boot=1`; `.agents/web.md` describes the
catalog.

Which tests to run for a change: .agents/testing.md.
