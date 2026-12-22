#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# The LibreELEC distro image: vendor/build/distro/libreelec.erofs and
# libreelec.ext4 (guest/lib/image.sh), the read-only root that the base
# initramfs mounts under the root overlay: the SYSTEM SquashFS of the
# official LibreELEC 12.2.1 RPi4 aarch64 disk image, the user space Kodi
# runs in (glibc, busybox, Kodi 21.3, Mesa, PulseAudio, ALSA, Python 3.11).
# The image is not booted by its own systemd: /usr/local/sbin/kw-init runs
# the base kw layer's rc, welcome and net (DHCP in the background), makes
# /storage on the writable overlay root and the /run/libreelec state the
# image's /etc links expect, and execs the base's static busybox init with
# rootfs/etc/inittab, which keeps kwbox tty login on hvc0 (the default
# account: root, the image has no "user"), kwbox tty serve, Kodi in the
# background (respawned) and /usr/lib/kw/shutdown at poweroff. The files
# unkernel adds are in rootfs/, at their installed paths (guest/lib/stage.sh:
# install_tree).
#
#   /usr/local/sbin/kw-init    PID 1: kw layer rc, welcome and net; /storage
#                             and /run/libreelec (hosts, resolv.conf, CA
#                             bundle, machine-id); kw-drm-mode when a DRM
#                             card exists; then the base's busybox init with
#                             /etc/inittab (/sbin/init links here)
#   /usr/local/sbin/kw-drm-mode  modetest sets the connector's first mode:
#                             Kodi's GBM backend needs the connector's encoder
#                             bound (encoder_id > 0), which the first modeset
#                             does; without it Kodi uses off-screen mode (no
#                             scanout to the page's Display window)
#   /etc/inittab              hvc0 kwbox tty login, kwbox tty serve once net
#                             wait is done, /usr/local/sbin/kw-kodi, the
#                             Ctrl-Alt-Del reboot and /usr/lib/kw/shutdown
#   /usr/local/sbin/kw-kodi   what kodi.service runs, without systemd:
#                             kodi-config, kodi.sh --standalone -fs with
#                             /usr/lib/kodi/kodi.conf, restarted after 2 s
#   /usr/local/sbin/poweroff, halt, reboot
#                             write the action to /run/kw-shutdown and signal
#                             the busybox init; /usr/sbin/{init,poweroff,halt,
#                             reboot} link here or to kw-init
#   /etc/profile.d/kw-prompt.sh  the prompt and ENV=/usr/lib/kw/shrc for
#                             interactive non-login shells (LE's /etc/profile
#                             sources every profile.d file)
#   /etc/hostname             "unkernel" (upstream links it to the kernel's
#                             /proc/sys/kernel/hostname)
#   /usr/lib/kw-distro        "libreelec"
#   /usr/lib/kw-image         libreelec-<version>-<hash of the tree>
#
# The upstream SquashFS is laid out for a Raspberry Pi: /usr/lib/
# kernel-overlays (its 6.12.56 modules and 52 MiB of firmware), /usr/share/
# bootloader (DTBs and boot firmware), systemd itself (its units and
# binaries, /usr/lib/udev and /usr/share/hwdata) are removed, all of which
# unkernel's kernel, boot and init cannot use. Its non-glvnd Mesa 25.1.9
# (built without virgl/virtio_gpu) is replaced by the Debian 12 binary
# overlay pinned in pins.sh: Mesa 25.0.7 from bookworm-backports (virgl,
# virtio_gpu and virpipe, llvmpipe/kms_swrast in libgallium) with bookworm
# libglvnd 1.6.0, extracted with dpkg-deb into a temp root and copied into
# /usr/lib (flat, plus the multiarch /usr/lib/aarch64-linux-gnu/gbm/dri_gbm.so
# that Debian's libgbm looks for) and /usr/share/glvnd/egl_vendor.d; the
# unused LE libEGL.so.1.0.0, libGLESv2.so.2.0.0 and libgallium-25.1.9.so
# are removed. The libraries Kodi and PulseAudio still need stay
# (libsystemd.so.0 and libudev.so.1). There is no installer or user
# account: every session is root's (the image's sudo is a stub that exits
# 1). LIBREELEC_TARBALL=file overrides the pinned image (pins.sh).
# Needs unsquashfs (squashfs-tools) and dpkg-deb (dpkg) on the host;
# python3 (gzip, tarfile) is already a build dependency.
set -euo pipefail

. "$(dirname "$0")/../../lib/env.sh"   # root, build, guest, dl, base_bundle, fetch_verified
. "$guest/lib/stage.sh"                # install_tree, install_common
. "$guest/lib/image.sh"                # distro_images
. "$guest/distro/libreelec/pins.sh"    # LIBREELEC_*
umask 022
here="$guest/distro/libreelec"

# --- the official image and its SYSTEM SquashFS --------------------------------
img="${LIBREELEC_TARBALL:-}"
if [ -z "$img" ]; then
	img="$dl/$LIBREELEC_TARBALL_NAME"
	fetch_verified "$LIBREELEC_URL" "$img" "$LIBREELEC_SHA256"
fi
[ -f "$img" ] || { echo "libreelec: $img: no such file" >&2; exit 1; }
echo "libreelec: $img"

stage="$distro_out/libreelec-root"
sys="$distro_out/libreelec-system.squashfs"
mkdir -p "$distro_out"
rm -rf "$stage" "$sys"
mkdir -p "$stage"
# The gzip stream is read in Python: seeking to SYSTEM decompresses only
# what precedes it, and stopping at its end does not make gzip fail with
# SIGPIPE under pipefail (gzip -dc | dd would). The extracted SquashFS is
# checked by size, magic and the pinned SHA-256.
python3 -I - "$img" "$sys" "$LIBREELEC_SYSTEM_OFFSET" "$LIBREELEC_SYSTEM_SIZE" <<'EOF'
import gzip, sys
src, dst, off, size = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
with gzip.open(src, "rb") as f, open(dst, "wb") as o:
    f.seek(off)
    left = size
    while left:
        b = f.read(min(1 << 20, left))
        if not b:
            sys.exit(f"libreelec: {src}: shorter than SYSTEM ({off} + {size} bytes)")
        o.write(b)
        left -= len(b)
EOF
[ "$(stat -c %s "$sys")" = "$LIBREELEC_SYSTEM_SIZE" ] ||
	{ echo "libreelec: $sys: wrong size (expected $LIBREELEC_SYSTEM_SIZE)" >&2; exit 1; }
[ "$(head -c 4 "$sys")" = hsqs ] ||
	{ echo "libreelec: $sys: not a SquashFS (no hsqs at $LIBREELEC_SYSTEM_OFFSET in $img)" >&2; exit 1; }
echo "$LIBREELEC_SYSTEM_SHA256  $sys" | sha256sum -c --status ||
	{ echo "libreelec: $sys: SYSTEM SquashFS does not match $LIBREELEC_SYSTEM_SHA256" >&2; exit 1; }

command -v unsquashfs >/dev/null ||
	{ echo "libreelec: need unsquashfs (squashfs-tools) on the host" >&2; exit 1; }
unsquashfs -no-xattrs -d "$stage" "$sys" >/dev/null
rm -f "$sys"

chmod -R u+rwX "$stage"   # only /usr/cache/shadow (mode 000) changes

# --- what the image does not need ----------------------------------------------
# RPi kernel modules and firmware (the base bundle brings its own kernel and
# the host its devices), the RPi bootloader/DTBs, and systemd (the image's
# init; kw-init replaces it). libudev and libsystemd.so.0 stay: Kodi, libinput
# and PulseAudio link them; udev's database is synthesized by the kw layer's
# rc. The LibreELEC Settings service script is replaced by rootfs/ with a
# no-op: the add-on must stay installed (Kodi fails to start without it),
# but its upstream service needs D-Bus/systemd and raises a Configuration
# error toast at boot.
rm -rf "$stage/usr/lib/kernel-overlays" \
	"$stage/usr/share/bootloader" \
	"$stage/usr/lib/systemd" \
	"$stage/usr/lib/udev" \
	"$stage/usr/share/hwdata" \
	"$stage/etc/systemd"
rm -f "$stage/usr/lib/modules" "$stage/usr/lib/firmware" "$stage/etc/firmware" \
	"$stage"/usr/bin/systemd-* \
	"$stage/usr/bin/systemctl" "$stage/usr/bin/bootctl" "$stage/usr/bin/busctl" \
	"$stage/usr/bin/journalctl" "$stage/usr/bin/hostnamectl" \
	"$stage/usr/bin/localectl" "$stage/usr/bin/loginctl" \
	"$stage/usr/bin/timedatectl" "$stage/usr/bin/oomctl" \
	"$stage/usr/bin/varlinkctl" "$stage/usr/bin/udevadm" \
	"$stage"/usr/sbin/systemd-* \
	"$stage/usr/sbin/init" "$stage/usr/sbin/halt" \
	"$stage/usr/sbin/poweroff" "$stage/usr/sbin/reboot" \
	"$stage/usr/sbin/shutdown" \
	"$stage/etc/hostname"

# --- the distro and its rootfs overlay -----------------------------------------
echo libreelec > "$stage/usr/lib/kw-distro"
install_tree "$here/rootfs" "$stage"
install_common "$stage"

# --- the Mesa virgl overlay (pinned Debian debs) --------------------------------
# LibreELEC's Mesa 25.1.9 is non-glvnd and has no virgl/virtio_gpu driver;
# the 30 pinned Debian 12 bookworm/bookworm-backports packages in pins.sh
# supply Mesa 25.0.7 (virgl/virpipe, llvmpipe, kms_swrast in libgallium)
# and glvnd 1.6.0 plus their support libraries. Each is fetched verified
# into $dl/libreelec-debs (reused when its checksum matches), extracted
# with dpkg-deb -x into a temp root, and its usr/lib/aarch64-linux-gnu
# contents copied flat into $stage/usr/lib (dri/ and gbm/ included).
# libtinfo6 is in the extracted lib/aarch64-linux-gnu, which LE's
# /lib -> usr/lib merges into /usr/lib too. Debian's libgbm.so.1 looks for
# gbm/dri_gbm.so in its multiarch dir even on LE, so keep that copy, and
# glvnd needs /usr/share/glvnd/egl_vendor.d/50_mesa.json.
command -v dpkg-deb >/dev/null ||
	{ echo "libreelec: need dpkg-deb (dpkg) on the host" >&2; exit 1; }
mesa="$distro_out/libreelec-mesa"
rm -rf "$mesa"
mkdir -p "$mesa" "$dl/libreelec-debs"
trap 'rm -rf "$mesa"' EXIT
n=0
while read -r path sum extra; do
	case ${path-} in '' | \#*) continue ;; esac
	[ -n "${sum-}" ] && [ -z "${extra-}" ] ||
		{ echo "libreelec: pins.sh LIBREELEC_DEBS: malformed line: $path ${sum-}" >&2; exit 1; }
	case $path in
	pool/*.deb) ;;
	*) echo "libreelec: pins.sh LIBREELEC_DEBS: not a pool path: $path" >&2; exit 1 ;;
	esac
	file="$dl/libreelec-debs/${path##*/}"
	fetch_verified "$LIBREELEC_DEBS_URL/$path" "$file" "$sum"
	dpkg-deb -x "$file" "$mesa"
	n=$((n + 1))
done <<< "$LIBREELEC_DEBS"
[ "$n" = 30 ] ||
	{ echo "libreelec: pins.sh LIBREELEC_DEBS: expected 30 debs, got $n" >&2; exit 1; }
for f in libEGL.so.1.1.0 libEGL_mesa.so.0.0.0 libGLESv2.so.2.1.0 \
	libgallium-25.0.7-2~bpo12+1.so libgbm.so.1.0.0 libLLVM-15.so.1 \
	dri/libdril_dri.so gbm/dri_gbm.so; do
	[ -f "$mesa/usr/lib/aarch64-linux-gnu/$f" ] ||
		{ echo "libreelec: extracted Mesa tree has no usr/lib/aarch64-linux-gnu/$f" >&2; exit 1; }
done
[ -f "$mesa/lib/aarch64-linux-gnu/libtinfo.so.6.4" ] && [ -f "$mesa/usr/share/glvnd/egl_vendor.d/50_mesa.json" ] ||
	{ echo "libreelec: extracted Mesa tree lacks libtinfo6 or 50_mesa.json" >&2; exit 1; }
cp -a --remove-destination "$mesa/usr/lib/aarch64-linux-gnu/." "$stage/usr/lib/"
cp -a --remove-destination "$mesa/lib/aarch64-linux-gnu/." "$stage/usr/lib/"
mkdir -p "$stage/usr/lib/aarch64-linux-gnu/gbm" "$stage/usr/share/glvnd/egl_vendor.d"
cp -a --remove-destination "$mesa/usr/lib/aarch64-linux-gnu/gbm/dri_gbm.so" \
	"$stage/usr/lib/aarch64-linux-gnu/gbm/dri_gbm.so"
cp -a --remove-destination "$mesa/usr/share/glvnd/egl_vendor.d/50_mesa.json" \
	"$stage/usr/share/glvnd/egl_vendor.d/50_mesa.json"
rm -rf "$mesa"
trap - EXIT
# The old LE libEGL/libGLESv2/gbm linked libgallium-25.1.9.so, which nothing
# else uses; its symlinks now point at glvnd's libEGL.so.1/libGLESv2.so.2.
rm -f "$stage/usr/lib/libgallium-25.1.9.so" \
	"$stage/usr/lib/libEGL.so.1.0.0" \
	"$stage/usr/lib/libGLESv2.so.2.0.0"

# --- mktree.py's upstream metadata ---------------------------------------------
# The upstream tree is a SquashFS, not a tarball: mktree.py takes owners,
# modes and mtimes from the upstream tarball given to distro_images, and
# only reads those (content comes from STAGE). Write a metadata-only tar of
# the final tree, all root:root (the SquashFS is root:root throughout) and
# fixed LIBREELEC_EPOCH, with no file data; modes are STAGE's, preserving
# the extracted dpkg files' modes (644) and rootfs/ modes, with the one
# unreadable SquashFS file (/usr/cache/shadow, 000; chmod -R u+rwX made it
# 600) written 600 so fsck.erofs extraction and diff -r can read it back.
meta="$distro_out/libreelec-upstream.tar"
python3 -I - "$stage" "$meta" "$LIBREELEC_EPOCH" <<'EOF'
import os, stat, sys, tarfile
stage, out, epoch = sys.argv[1], sys.argv[2], int(sys.argv[3])
def info(name, rel, full, st):
    i = tarfile.TarInfo(name)
    i.uid = i.gid = 0
    i.uname = i.gname = ""
    i.mtime = epoch
    i.mode = 0o600 if rel == "usr/cache/shadow" else stat.S_IMODE(st.st_mode)
    if stat.S_ISDIR(st.st_mode):
        i.type = tarfile.DIRTYPE
    elif stat.S_ISLNK(st.st_mode):
        i.type = tarfile.SYMTYPE
        i.linkname = os.readlink(full)
    elif stat.S_ISREG(st.st_mode):
        i.type = tarfile.REGTYPE
        i.size = 0
    else:
        raise SystemExit(f"libreelec: {name}: unexpected file type")
    return i
with tarfile.open(out, "w", format=tarfile.GNU_FORMAT) as t:
    t.addfile(info(".", "", stage, os.lstat(stage)))
    for root, dirs, files in os.walk(stage):
        dirs.sort()
        files.sort()
        for n in dirs + files:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, stage)
            t.addfile(info("./" + rel, rel, full, os.lstat(full)))
EOF

distro_images libreelec "$stage" "$meta" "libreelec-$LIBREELEC_VERSION"
rm -f "$meta"
