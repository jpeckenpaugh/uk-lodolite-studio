# Linux 3.18.140 port

Experimental Linux 3.18 port, selected with `KERNEL_SERIES=3.18` in
`kernel/build.sh`. The base is the final 3.18 LTS tarball commit
`d212db1ffd40f5cadcde6910e0271bcbb45d221f`; the series is
`kernel/patches/linux-3.18/` (`series` applies three aggregate patches: the
wasm arch port, the kwemu drivers, and core kernel/mm/fs/build fixes; the
adapted component patches and `series-core`/`series.mmfs` sit alongside).
The emulated aarch64 contract is ABI 7 (`include/kw_emu.h`).

## Build and run

- 3.18 kbuild has no `LLVM=1`: `build.sh` passes the `fake-llvm` toolchain
  wrappers (`CC`, `LD`, `AR`, `NM`, `OBJCOPY`, `OBJDUMP`, `STRIP`),
  `HOSTCC=gcc`, `LDFLAGS=-mwasm64`, and merges `kw_smp.config` with
  `scripts/kconfig/merge_config.sh`.
- `lower` runs `kernel/tools/fix-wasm-name-count.py` on `vmlinux` before
  `wasm-opt`, repairing a function-name subsection count that LLVM 22 can
  emit inconsistently with 3.18 kbuild.
- Use a separate `KSRC` (and `KW_BUILD`/`KOUT`/`KOUT_SMP` as needed) when
  the default tree is already the 5.15 `kw-arm64-user` branch: `build.sh`
  never re-applies patches to an existing branch.
- Build the Alpine image as ext4 with `KW_DISTRO_FORMATS=ext4` (the Alpine
  apkgen image is built as ext4 when only ext4 is selected), e.g.
  `KERNEL_SERIES=3.18 KW_DISTRO_FORMATS=ext4 kernel/build.sh kernel`,
  `smp`, `base`, `distro alpine`. 3.18 has no erofs; only the ext4 image
  mounts.
- The deployed catalog stages the 3.18 entry from the fork release
  `linux3-v0.1` (`unkernel-3.18.140.wasm`, `alpine-3.18.140.ext4`,
  `distros-3.18.140.json`), experimental, default distro `alpine`, and only
  when all three assets download. It offers Alpine 3.24 only (no Debian,
  LibreELEC or Tiny Core).

## What was adapted

- `arch/wasm`: the 3.18-era MM, page-table, uaccess, signal, ptrace,
  syscall, entry/IRQ, kthread/RCU and kbuild/linker-script APIs (3.18 has
  no p4d, uses the old user_regset callbacks, `cond_syscall` weak entries,
  and `head-y`/`LDFLAGS_vmlinux` without `KBUILD_LDFLAGS`).
- Drivers: kwblk, kwnet, kwfb, kwinput, kwsnd, kwshm, kwvirtio, kwvsock
  (3.18 predates virtio-vsock, so the transport is adapted to the 3.18
  AF_VSOCK core), kwserial, kwbt, kwusb and hvc_wasm, with the kw_defconfig
  and kw_smp.config fragments.
- Filesystems and storage: no erofs (3.18 predates it). The ext4 patch
  accepts `metadata_csum_seed` (`EXT4_FEATURE_INCOMPAT_CSUM_SEED`, reading
  `s_checksum_seed` from the superblock); the guest image builder and data
  disk template still omit `metadata_csum_seed` and `orphan_file`. The
  base's `/init` falls back to nested overlayfs mounts because 3.18's
  overlayfs takes only one lowerdir and no `redirect_dir`/`index`/`xino`/
  `metacopy` options (the kw layer is copied into a tmpfs upper over the
  image, then used as the lower layer of the root overlay; see
  `.agents/data-disk.md`).
- SMP fixes: SMP bring-up (2 CPUs online, task move at user reschedule,
  kthread restart), skipping the blk-mq queue reinit notifier (frozen queue
  / disk I/O hang), atomic FUTEX_WAKE_OP operations, vsock CPU 0 routing,
  blk-mq CPU hotplug and IRQ entry accounting, workqueue worker CPU
  binding, and aliasing `jiffies` to `jiffies_64` (fixes RCU stalls on
  SMP). Also `DEVPTS_MULTIPLE_INSTANCES`, re-enabled IRQs in
  `arch_cpu_idle`, and WASI boot entropy credited to all random pools so
  `getrandom`/TLS/apk do not block.
- vsock: partial skbs consumed in `stream_dequeue`, user iovec copies
  through `copy_{to,from}_user`, and an RST sent for a REQUEST with no
  listener.

## Status and verified gaps

- Alpine 3.24 ext4 boots on 3.18, UP and SMP (2 CPUs online per the SMP
  bring-up work), or the base shell without an image.
- Not available or not verified on 3.18: erofs (Alpine is ext4-only);
  Debian, LibreELEC and Tiny Core images are not offered; kwcam is deferred
  (no vb2-v4l2 API); 3.18 has no virtio-gpu driver (kwvirtio is compiled,
  but there is no DRM/virtio-gpu); seccomp is deferred (`arch/wasm` not
  wired, config off); `CONFIG_KW_PARK` is unset (parking/snapshots off);
  guest PC sampling is deferred.
- `test/distro.test.ts` loops only Alpine and Debian, and `release.yml`
  does not build or validate 3.18; its catalog entry comes only from the
  fork release above.
