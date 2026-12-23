# Linux 4.19.325 port

Linux 4.19.325 (`a67e7cdde7cc7984ae24c3c81a70dc1aa34424b1`, the final 4.19
LTS release) is an experimental `KERNEL_SERIES=4.19` profile alongside the
default 5.15.227 and the 3.18.140 port. It keeps `include/kw_emu.h` ABI 7
and `src/` kwemu unchanged.

## Build and run

```sh
KERNEL_SERIES=4.19 bash kernel/build.sh kernel
KERNEL_SERIES=4.19 bash kernel/build.sh smp
KERNEL_SERIES=4.19 KW_DISTRO_FORMATS=ext4 bash kernel/build.sh distro alpine
node js/cli.ts --cpus 2                 # Alpine 3.24.4 on 4.19, ext4
node js/cli.ts --cpus 2 --append "console=hvc0 rdinit=/usr/bin/kwtest"
```

The series is in [patches/linux-4.19/](patches/linux-4.19/) and applies to
a clean 4.19.325 tree in `series` order. Like 3.18, 4.19 has no usable
`LLVM=1` kbuild support, so `build.sh` uses the `fake-llvm` wrappers,
`LLVM_IAS=1`, an explicit `READELF`, `merge_config.sh` for config fragments
and `kernel/tools/fix-wasm-name-count.py` before lowering.

4.19 has only the old staging erofs driver, incompatible with the current
compressed erofs images; the Alpine 3.24.4 image is ext4
(`KW_DISTRO_FORMATS=ext4`, `vendor/build/distro/alpine.ext4`).

RubyOS's AArch64 Linux userspace target can be staged as another ext4 distro
on this kernel (`rubyos.ext4`):

```sh
node js/cli.ts --distro vendor/build/rubyos.ext4 --display=1280x720 --mem 512
```

Its `/dev/fb0` display follows the viewport and re-layouts live when the
viewport changes. That uses `kwfb`'s private `KWFB_IOCTL_DESIRED` (`0x46F0`)
ioctl (in `drivers/video/fbdev/kwfb.c` in this series), which returns the
host's currently desired mode to userspace; RubyOS then unmaps, calls
`FBIOPUT_VSCREENINFO`, remaps the new buffer and resizes its desktop.

## Status

- UP and SMP kernels boot to the base shell and to Alpine 3.24.4 (ext4) as
  uid 1000.
- Deferred SMP bring-up (the default) and `kw.smp=boot` both reach 2 CPUs;
  `--cpus 2` and `--cpus 4` boot and pass the kwtest SMP checks.
- Drivers ported: kwblk, kwnet, kwvsock, kwfb, kwinput, kwsnd, kwserial,
  kwbt, kwusb, kwvirtio. `kwshm`, `kwcam` and `CONFIG_KW_PARK` are off for
  this bring-up (park.c depends on 5.15+ APIs).
- kwtest on SMP completes with 11 failures: the same 10 as the 4.19 UP
  bring-up (`config` cgroups/PSI/sysrq/tun, `seccomp`, `landlock`, three
  `ptrace` checks, `camera`, three `park` checks) plus `cpuset fork`,
  because 4.19's cpuset controller is cgroup v1-only (no cgroup2 cpuset).

## Notes on the 4.19 adaptation

- The `kwfb` driver has a private `KWFB_IOCTL_DESIRED` (`0x46F0`) ioctl so a
  userspace framebuffer client can ask the host for its current desired mode
  at runtime; RubyOS uses it to re-layout live when the page viewport changes.

- `THREAD_INFO_IN_TASK` keeps a task's CPU in `task_struct::cpu`, so wasm
  reads that for `smp_processor_id()` instead of `thread_info.cpu`.
- RCU `kfree_rcu` callbacks are encoded/decoded because small wasm function
  table indices look like offsets; arm64-compatible uapi headers are used
  for fcntl/dirent; `VMALLOC_FLAT`, `TREE_RCU` and flat vmalloc adaptations
  cover 4.19's mm/percpu APIs.
- `ARCH_TASKS_STAY_ON_CPU` holds tasks on their stack's CPU, releasing user
  tasks at the reschedule on exit to user mode and kthreads at restart
  points; `sched_getaffinity`, `/proc/<pid>/status` and `cpuset_fork` report
  and propagate the real `cpus_mask`.
- A restarted kthread finishes its switch with `sched_stay_switch_tail()`,
  not `schedule_tail()`: a kthread's `set_child_tid` holds its `struct
  kthread`, and the child-TID store would overwrite `kthread->flags`.
