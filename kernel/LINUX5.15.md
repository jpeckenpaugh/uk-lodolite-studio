# Linux 5.15.227 port

This is main's default kernel series: `kernel/build.sh` builds **Linux
5.15.227 LTS** unless `KERNEL_SERIES=3.18` selects the 3.18.140 port
([LINUX3.18.md](LINUX3.18.md)). Linux 7.3.8 (stable) and 6.18.70
(experimental; [LINUX6.md](LINUX6.md)) are other release-catalog/branch
kernel lines, not selected by main's `build.sh`. The emulated aarch64 user
mode contract (`include/kw_emu.h`, ABI 7), kwemu (`src/`), the JS SDK and
the other kernel lines are unchanged.

## Base and series

- `kernel/build.sh`: default `KERNEL_SERIES=5.15`; `LINUX_BASE` is pinned
  to upstream Linux 5.15.227
  (`9bdc23a21e3dd189f7352bc41f3c7f225a21ec07`).
- `kernel/patches/linux/`: 75 patches, exported from the adapted 5.15 tree
  (`kernel/build.sh patches`). They apply cleanly to the exact v5.15.227 base
  and pass `check_config` during `kernel/build.sh kernel` / `smp`.

## 5.15 adaptations

- `arch/wasm`: 5.15 MM/page-table/uaccess/signal/reboot/ptrace/entry APIs,
  generic syscall table (with `asm/unistd.h` left unguarded so
  `syscall_table.c` fills all entries), TIF bit definitions, page constants,
  `mem_init()` and `FB_SYS_FOPS`, CPUIDLE text linker section and the
  `vmlinux.lds` builtin_fw alignment for wasm-ld.
- `kernel/rcu/Kconfig`: use `TREE_RCU` on wasm. With tiny RCU, wasm function
  pointers (small Wasm table indices) could be mistaken for `kvfree_rcu`
  offsets and free arbitrary pointers.
- `TIME_NS`: enabled through the 5.15 `GENERIC_VDSO_TIME_NS` dependency with
  minimal `arch_get_vdso_data()` / `vdso_join_timens()` hooks in
  `arch/wasm/kernel/time.c`; there is no user-space vDSO, time-namespace
  offsets apply in the syscalls.
- `erofs`: LZ4 decompression writes through a physically contiguous bounce
  buffer under `VMALLOC_FLAT`, and the per-CPU decompression buffers are
  allocated contiguously; LZ4 success returns 0 as the generic decompressor
  expects. 5.15 erofs supports LZ4 only.
- `kwvsock`: adapted from the 6.18 `sk_buff` transport to 5.15's
  `virtio_vsock_pkt` / `virtio_transport` API (linear pkt queue, `system_wq`
  work items on CPU 0, `find_vqs`-independent socket transport), and
  `CONFIG_KWVSOCK=y` is enabled. `vm.exec()` and terminal sessions work over
  vsock.
- `kwvirtio`: adapted to 5.15 `virtio_config_ops` (`find_vqs` callbacks/names/
  ctx arrays, no `virtqueue::num_max`/`synchronize_cbs`, 5.15
  `virtio_device_for_each_vq`) and `CONFIG_KWVIRTIO=y` is enabled. The host's
  virtio-gpu device initializes as `/dev/dri/card0` and `renderD128`.
- `kw_defconfig` / `kw_smp.config`: 5.15 Kconfig dependencies for swap
  (zram/zswap/crypto LZ4/frontswap), 9p (no separate `NET_9P_FD` symbol on
  5.15), netfilter reject (`IP_NF_FILTER`), and no `PAGE_BLOCK_MAX_ORDER`
  (5.15 keeps its compile-time 4 MiB pageblock order).
- `SMP`: `asm/spinlock_types.h`, `smp_prepare_boot_cpu()`,
  `smp_send_reschedule()`, task CPU id from `task_struct::cpu` (5.15
  `THREAD_INFO_IN_TASK`), `try_invoke_on_locked_down_task()` and 5.15 idle
  unwind hooks for parked/restored CPUs.

## Deferred / dropped from the 6.18 series

- `CONFIG_KWSHM` remains disabled: the driver uses post-5.15 shmem/folio
  pinning APIs (`memfd_pin_folios()`, `unpin_folios()`,
  `folio_mark_dirty_lock()`), not present in 5.15.
- `CONFIG_BPF_CGDEV_ONLY` (bpf(2) device filter without full BPF) is not
  adapted; `CONFIG_BPF_SYSCALL` remains off with 5.15.
- Dropped 6.18-era patches: fuse readdir flat-vma limit (5.15 already uses one
  page), bpf arena flat-vmalloc, mm folio_ref_add optimization, 9p
  metatimeout, sched/deadline deadline-server setup, `NET_DEVMEM` config
  switch, drm/virtio damage-clip optimizations and lib/crc wasm slicing.
- The repo-built `alpine.erofs` uses zstd compression plus erofs
  fragments/dedupe/compressed-config features that 5.15 erofs lacks. With
  5.15 use the 5.15-compatible LZ4 image described below; Alpine 3.24.4
  **ext4** also boots directly.

## 5.15-compatible Alpine 3.24.4 image

`vendor/dev515/alpine-5.15.erofs` is built from the repo's pinned Alpine
sources, guest build, and patched `mkfs.erofs`, with LZ4 and big pclusters
but **without fragments/dedupe** (`incompat: LZ4_0PADDING BIG_PCLUSTER`);
it keeps the KWDISTRO prefetch header. Image id:
`alpine-3.24.4-054ffdab2665bef6`.

Rebuild command (from the repo root, with the base bundle already built):

```sh
KW_BUILD="$PWD/vendor/dev515" \
KW_DISTRO_OUT=/tmp/opencode/distro515 \
KW_DISTRO_FORMATS=erofs \
KW_EROFS_COMPRESS=lz4 \
KW_EROFS_OPTS="-C131072" \
guest/build.sh distro alpine
# then copy /tmp/opencode/distro515/alpine.erofs to vendor/dev515/alpine-5.15.erofs
```

Staging artifacts:

- `vendor/dev515/bundle/unkernel.wasm`: final UP+SMP bundle, 12,390,977
  bytes, sha256 `f31010c03fb29f237c6853bde3caf702ec7f05f4c0fee9bc4397729de8267de4`.
- `vendor/dev515/alpine-5.15.erofs`: 5,664,768 bytes, image id
  `alpine-3.24.4-054ffdab2665bef6`, sha256
  `bf17e05d9588acd3f2f080b3d5351c147c3f9df1a6d914c2a9d3b7e2a24e5660`.

## Catalog availability

Linux 5.15.227 is the **experimental** entry in the page's "Choose a
machine" catalog. `.github/workflows/pages.yml` stages it from the fork
release `linux5-v0.1` (`unkernel-5.15.227.wasm`,
`alpine-5.15.227.erofs`, `distros-5.15.227.json`), with default distro
`alpine`; the entry is omitted with a warning unless all three assets
download. Only Alpine 3.24 is offered on 5.15 (no Debian, LibreELEC or
Tiny Core).

## Verified locally

- Clean-tree apply of all 75 patches to exact v5.15.227 + `kernel/build.sh
  kernel`, `smp`, and `base` passes config checks and builds `vmlinux` /
  `vmlinux32.wasm`; the final bundle carries the matching SMP patch.
- UP and SMP (`--cpus 2`) base shell boot, `uname -a`, `nproc`, `poweroff`
  work.
- UP and SMP Alpine 3.24.4 ext4 and `alpine-5.15.erofs` boot and power off.
- `createKernel()` + `vm.exec("sh", ["-c", "echo hi ..."])` works over
  kwvsock in UP, SMP (`cpus: 2`) and worker mode on `alpine-5.15.erofs`
  (`kwvsock: host vsock, guest CID 3` in the kernel log).
- `--gpu` (with UP/SMP + `alpine-5.15.erofs`) logs `kwvirtio.0: virtio device
  16`, initializes `virtio_gpu` and creates `/dev/dri/card0` and
  `/dev/dri/renderD128`.
- Enabled device drivers build and initialize as offered by the host: `kwnet`
  (eth0), `kwblk`, `kwfb` (display), `kwinput` (keyboard/mouse/tablet),
  `kwsnd` (no host audio), `kwcam` (no host camera), `kwserial`, `kwbt`,
  `kwusb`, `kwvsock`, and `kwvirtio`.
