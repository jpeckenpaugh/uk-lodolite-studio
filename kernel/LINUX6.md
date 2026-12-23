# Linux 6.18.70 backport (experimental catalog line)

The `l6/integration` branch rebases unkernel's wasm kernel stack from Linux
7.3.8 to **Linux 6.18.70 LTS**. It is not built by main's `kernel/build.sh`
selector (main defaults to 5.15.227 and can select 3.18.140;
[README.md](README.md)). The 6.18 build's first guest is **Alpine 3.24.4**;
the deployed catalog also offers the kernel-independent Debian 13 and
LibreELEC 12 images copied from the upstream release, and optional Tiny
Core 17.0 from the fork release `tinycore-v0.1`.

Status: Gate G4 passed for Alpine (UP + SMP, Node + localhost). The line is
distributed as the experimental catalog entry from the fork release
`linux6-v0.1`, not from main's `release.yml` build.

## What is on the `l6/integration` branch

Main's tree carries the 5.15.227 series in `kernel/patches/linux/` and the
3.18.140 series in `kernel/patches/linux-3.18/`; on `l6/integration`:

- `kernel/build.sh`: `LINUX_BASE` pinned to Linux 6.18.70
  (`c56bb084258ccdde24e31544c5074b90bf3a530e`); the tree is fetched from
  kernel.org and the series applied as branch `kw-arm64-user` as on main.
- `kernel/patches/linux/`: **47 patches** (all adapted to 6.18.70; the series is
  exported from the built tree with `kernel/build.sh patches`). Classes:
  - arch/wasm (`wasm-add-the-Wasm-WebAssembly-architecture.patch`): 6.18 API
    drift (`clear_user_page`/`ZERO_PAGE`/`empty_zero_page`, `free_area_init`,
    `syscall_enter_from_user_mode`, `vma_test`/`zap_vma`), linker layout
    (`DATA_MAIN`/`BSS_MAIN` so clang wasm's `.data.<sym>`/`.bss.<sym>` stay
    before `_end`), SMP fixes (const-safe `smp_load_acquire`,
    `arch_exit_to_user_mode_schedule` wrapper, `NSEC_PER_USEC` include), and
    minimal generic-vDSO clocksource stubs so 6.18 `CONFIG_TIME_NS` survives.
  - kbuild/toolchain (`NOMERGE-kbuild-Provide-Wasm-support...`,
    `wasm-allow-building-with-stock-LLVM...`).
  - sched/kthread/parking/random/SMP hooks: kthread park points and restart
    points, freezer signal, random reseed, tasks-stay-on-CPU (with
    `update_rq_clock()` before `__do_set_cpus_allowed()`), cpuset fork
    affinity, csd wait, cond_resched poll, fair `kw_fork_local`, and the
    sched/deadline late-CPU fair-server setup rewritten for 6.18 (no
    `rq->ext_server`).
  - mm/fs/net/drm/bpf config switches: VMALLOC_FLAT (+ `vmalloc_nr_pages()`),
    fuse readdir one-page replies, percpu-km, bpf arena/cgdev, erofs lz4 bounce,
    folio_ref_add, drop_caches, 9p metatimeout, NET_DEVMEM, dummy, DRM/tty
    switches.
  - kw drivers (`kwblk`, `kwnet`, `kwfb`, `kwinput`, `kwsnd`, `kwvsock`,
    `kwshm`, `kwvirtio`, `kwcam`, `kwserial`, `kwbt`, `kwusb`) and
    `kw_defconfig`/`kw_smp.config`: 6.18 transport/signatures, kwshm init_fs
    swap, kwcam `kzalloc`, kwserial Kconfig.
- `guest/base/initramfs/init`: 6.x refuses `pivot_root()` when the current root
  is the initramfs rootfs (`EINVAL`). On failure it now binds the old root at
  `/run/kw-lower` (including the `/kw/tmp` upper/work tmpfs) and `chroot`s into
  the overlay; 7.x still takes the original pivot path. The expected `EINVAL`
  is hidden.
- ABI 7 (`include/kw_emu.h`), kwemu (`src/`), the JS SDK, and the 7.3.8
  release build are unchanged.

## Build

Requires the Linux toolchain (clang 22.1.8, patched `wasm-ld`, Binaryen 134.a,
Zig 0.16, Node >= 24.20, mke2fs). In the local builder container
`unkernel-l6-builder:local` (Debian trixie arm64, toolchain in
`/opt/unkernel-toolchain`), from the repo root:

```sh
cp -a /opt/unkernel-toolchain vendor/toolchain   # first time only
git -C vendor/src/linux-wasm-kernel config core.ignorecase false   # case-insensitive bind mounts
JOBS=8 bash kernel/build.sh kernel   # UP vmlinux + vmlinux32.wasm + bundle
JOBS=8 bash kernel/build.sh smp      # SMP kernel + bundle with SMP patch
JOBS=8 bash kernel/build.sh datadisk # data disk template (mke2fs)
JOBS=8 bash kernel/build.sh base     # base initramfs + bundle
bash guest/build.sh distro alpine    # Alpine 3.24.4 erofs + ext4 + distros.json
```

`kernel/build.sh kernel` and `smp` pass their built-in `check_config` without
`KW_SKIP_CHECK_CONFIG`.

## Run

Node:

```sh
node js/cli.ts --distro alpine --timeout 40 \
  --input '{8}uname -a; nproc; cat /etc/alpine-release; apk --version\n{3}poweroff\n'
node js/cli.ts --kernel vendor/build/kernel-smp/vmlinux --cpus 2 \
  --append "console=hvc0 rdinit=/usr/bin/kwtest"
```

Localhost page (from the repo root; needs `pnpm install` once):

```sh
pnpm -C web dev --host 127.0.0.1 --port 8091
# http://127.0.0.1:8091/?distro=alpine
```

## Catalog entry and chooser

The page's multi-kernel "Choose a machine" catalog is built from
`vendor/kernels/<id>/` in both dev and production builds. Production
`.github/workflows/pages.yml` stages the 6.18 entry from the fork release
`linux6-v0.1` (`unkernel-6.18.70.wasm`, `alpine-6.18.70.erofs`,
`distros-6.18.70.json`), copies the shared Debian and LibreELEC images onto
it when available, and adds Tiny Core 17.0 from `tinycore-v0.1` when that
asset downloads. The entry is `experimental` with default distro `alpine`
(Alpine 3.24, Debian 13, LibreELEC 12 (Kodi), Tiny Core 17.0).

Each catalog entry has `meta.json` (`{ id, label, status, note,
defaultDistro }`), `bundle/unkernel.wasm` (with the SMP patch section if
any), `distro/*.{erofs,ext4}` and optional `distro/distros.json`. The
catalog is the `kernelCatalog` export from `web/scripts/kernel-plugin.ts`;
`entry.ts` shows `chooser.ts` on first load when no `?kernel=`/saved choice
exists (or with `?choose=1`), remembers the choice in `localStorage`
(`kw.kernel`), and reloads with `?kernel=<id>&distro=<name>`. `?boot=1`
skips the chooser; `config.ts` picks the selected kernel's UP/SMP bundle
URLs and distro list. A single-kernel build (no catalog) behaves as before.
`.agents/web.md` has the production matrix and staging details.

## Verification (6.18.70)

- `kwtest: 0 failure(s)` on UP `vmlinux`, lowered `vmlinux32.wasm`, default
  bundle, SMP at 2 and 4 CPUs, and with `--no-jit`; no WARN/panic.
- `abitest: 0 failure(s)` on UP/SMP/no-JIT.
- `test/api.test.ts`: 197 pass, 0 fail, 3 skipped (Debian-dependent).
- `test/kpatch.test.ts` with real kernels: 8/8 pass (UP↔SMP remap,
  byte-identical).
- `test/host-yield.test.ts`: UP inline/worker pass; Debian SMP cases skipped.
- `test/usb.test.ts`, `test/bluetooth.test.ts`, `test/serial.test.ts`: all pass
  in the builder container (the serial snapshot-without-device case was a test
  race: `park()` creates `/tmp/park.out` before writing it; the test now waits
  for the expected content).
- Device registration with `--display --gpu --sound --sound-in --camera --shm
  --serial --bluetooth --usb --data`: all kw* devices present; guest camera
  frames, sound capture, serial loopback pass; host device unit tests 104/104.
- Alpine 3.24.4 boots UP (`nproc=1`) and SMP (`--cpus 2`, localhost 4 CPUs
  ~0.6–0.9 s); `/data` persists across boots; snapshot/restore of Alpine SMP
  (56.1 MiB) resumes cleanly; `maxcpus=1` + deferred SMP (`kw.smp=3000`/`boot`)
  and an RT fair-server probe pass; localhost page Wisp accepts
  `Origin: http://127.0.0.1:8091`.

## Known limits / gaps

- CPU hotplug re-online and the patch 22 `-EBUSY` (no deadline bandwidth)
  path are not testable with the current config (`CONFIG_HOTPLUG_CPU` absent).
- `CONFIG_TIME_NS` uses minimal generic-vDSO clocksource stubs; there is no
  user-space vDSO mapping.
- Debian image/tests were out of scope for the `l6/integration` first
  milestone: the 6.18 catalog offers the kernel-independent Debian image
  copied from upstream, but the 6.18 verification below is Alpine.
- `test/serial.test.ts` was a test race (fixed); guest device e2e tests need
  the builder container's toolchain paths (`/opt/z`, `/usr/lib/llvm-22`); run
  them there, not on the macOS host.
- GPU KMS/virtio-gpu rendering, camera H.264, and mid-stream device snapshot
  restore were not exercised.
- Guest USB/BT/serial e2e tests need the builder container's toolchain paths
  (`/opt/z`, `/usr/lib/llvm-22`); run them there, not on the macOS host.
