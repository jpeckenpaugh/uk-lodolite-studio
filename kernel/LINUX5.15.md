# Linux 5.15.227 port (`feat/linux-5.15`)

This branch adapts unkernel's wasm kernel stack from Linux 6.18.70 to
**Linux 5.15.227 LTS**. The emulated aarch64 user mode contract
(`include/kw_emu.h`), kwemu (`src/`), the JS SDK and the main 7.3.8 build are
unchanged.

## Base and series

- `kernel/build.sh`: `LINUX_BASE` is pinned to upstream Linux 5.15.227
  (`9bdc23a21e3dd189f7352bc41f3c7f225a21ec07`).
- `kernel/patches/linux/`: 73 patches, exported from the adapted 5.15 tree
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
- `kw_defconfig` / `kw_smp.config`: 5.15 Kconfig dependencies for swap
  (zram/zswap/crypto LZ4/frontswap), 9p (no separate `NET_9P_FD` symbol on
  5.15), netfilter reject (`IP_NF_FILTER`), and no `PAGE_BLOCK_MAX_ORDER`
  (5.15 keeps its compile-time 4 MiB pageblock order).
- `SMP`: `asm/spinlock_types.h`, `smp_prepare_boot_cpu()`,
  `smp_send_reschedule()`, task CPU id from `task_struct::cpu` (5.15
  `THREAD_INFO_IN_TASK`), `try_invoke_on_locked_down_task()` and 5.15 idle
  unwind hooks for parked/restored CPUs.

## Deferred / dropped from the 6.18 series

- `CONFIG_KWVSOCK`, `CONFIG_KWVIRTIO` and `CONFIG_KWSHM` are disabled in
  `kw_defconfig`; their drivers are present in the tree but still use 6.18
  transport/shmem APIs.
- `CONFIG_BPF_CGDEV_ONLY` (bpf(2) device filter without full BPF) is not
  adapted; `CONFIG_BPF_SYSCALL` remains off on this branch.
- Dropped 6.18-era patches: fuse readdir flat-vma limit (5.15 already uses one
  page), bpf arena flat-vmalloc, mm folio_ref_add optimization, 9p
  metatimeout, sched/deadline deadline-server setup, `NET_DEVMEM` config
  switch, drm/virtio damage-clip optimizations and lib/crc wasm slicing.
- Repo-built Alpine `alpine.erofs` uses zstd compression plus erofs
  fragments/dedupe/compressed-config features that 5.15 erofs lacks. On this
  branch the Alpine 3.24.4 **ext4** image boots directly; an Alpine 3.24.4
  erofs image must be LZ4-compressed without fragments (see the boot tests
  below).

## Verified locally

- Clean-tree build from exact v5.15.227 + exported series:
  `KSRC=... KW_BUILD=... kernel/build.sh kernel` passes config check and
  builds `vmlinux` / `vmlinux32.wasm`.
- UP and SMP (`--cpus 2`) base shell boot, `uname -a`, `nproc`, `poweroff`
  work.
- UP and SMP Alpine 3.24.4 ext4 boot reaches the Alpine shell and powers off.
- UP Alpine 3.24.4 erofs with LZ4 + big pclusters (built from the repo's
  `alpine.tar` with `mkfs.erofs -zlz4 -C131072`) boots and powers off.
