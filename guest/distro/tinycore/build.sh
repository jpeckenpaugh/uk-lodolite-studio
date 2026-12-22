#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# The Tiny Core Linux distro image: vendor/build/distro/tinycore.erofs and
# tinycore.ext4 (guest/lib/image.sh), the read-only root that the base
# initramfs mounts under the root overlay: the aarch64 userland of piCore64
# 17.0 (the official aarch64 port of Tiny Core Linux; 17.1 is x86/x86_64
# only), glibc 2.42, busybox 1.36.1 and GNU bash 5.3 (the pinned piCore64
# bash.tcz with readline.tcz and ncurses.tcz), with Tiny Core's
# tce/tce-load extension tools. The image is not booted by its own /init
# and /etc/init.d/tc-config: /usr/local/sbin/kw-init runs the base kw
# layer's rc, welcome and net (DHCP in the background), makes Tiny Core's
# runtime directories (the TCE directory /tmp/tce or /data/tce,
# /etc/sysconfig, /home/tc for the native tc account), loads the onboot.lst
# extensions and runs ldconfig for the baked bash libs, then execs the
# base's static busybox init with rootfs/etc/inittab, which keeps kwbox tty
# login on hvc0 (the default account: user, uid 1000, bash, /home/user with
# the README), kwbox tty serve and /usr/lib/kw/shutdown at poweroff. The
# files unkernel adds are in rootfs/, at their installed paths
# (guest/lib/stage.sh: install_tree).
#
#   /usr/local/sbin/kw-init    PID 1: kw layer rc, welcome and net; Tiny
#                             Core dirs and /etc/sysconfig/tcedir; load the
#                             TCE onboot.lst extensions; ldconfig; then the
#                             base's busybox init and /etc/inittab
#   /etc/inittab              hvc0 kwbox tty login, kwbox tty serve,
#                             Ctrl-Alt-Del and /usr/lib/kw/shutdown
#   /usr/local/sbin/poweroff, halt, reboot
#                             write the action to /run/kw-shutdown and signal
#                             busybox init (through sudo -n for user);
#                             /sbin/{poweroff,halt,reboot} link here
#   /usr/local/sbin/kw-tce-install  install the tcz extension providing a
#                             missing command: first the baked command ->
#                             extension table /usr/local/lib/kw-tce-commands
#                             (fast path, no network), else the mirror's
#                             provides.db fetched lazily into $TCEDIR, then
#                             tce-load -wi; /etc/profile.d/kw-tce-auto.sh
#                             is bash's command_not_found_handle (interactive
#                             bash only; KW_AUTO_TCE=0 turns it off)
#   /etc/profile.d/kw-prompt.sh  the prompt and ENV=/usr/lib/kw/shrc for
#                             interactive non-login shells; /etc/skel/.profile
#                             and /root/.profile source it too (Tiny Core's
#                             root .profile would exec login -f tc);
#                             /etc/skel/.bashrc and /root/.bashrc source
#                             shrc for interactive non-login bash
#   /etc/hostname, /etc/hosts "unkernel"
#   /etc/sysconfig/tcuser     "user" (Tiny Core's tce-load/tce-setup read it)
#   /usr/lib/kw-distro        "tinycore"
#   /usr/lib/kw-image         tinycore-<version>-<hash of the tree>
#   user                      uid 1000, gid 1000, /usr/local/bin/bash,
#                             /home/user (mode 700, README), in sudo, staff,
#                             audio, video, input, users and tty; sudo
#                             without a password (/etc/sudoers; sudo is
#                             setuid root). root's shell is bash too. Tiny
#                             Core's native tc (uid 1001, gid 50, /bin/sh,
#                             /home/tc) stays in /etc/passwd but is not the
#                             session user
#   /usr/local/bin/bash, /usr/local/lib/lib*.so*, /usr/local/share/terminfo
#                             the baked bash/readline/ncurses extensions;
#                             /usr/local/tce.installed/{bash,readline,ncurses}
#                             mark them installed for tce-load
#
# The upstream rootfs cpio is taken from the FAT32 boot partition of the
# pinned disk image, verified, and unpacked without root. Stripped are the
# boot-only parts: /init (the initrd's switch_root), the RPi kernel
# modules and firmware directories (empty in the rootfs), /usr/share/
# syslinux/pxelinux.0 and the /dev nodes (the base mounts devtmpfs).
# Tiny Core's tce/tce-setup/tce-load/tce-run tools and /etc/init.d remain;
# its /etc/init.d/tc-config does not run. The image carries the bash,
# readline and ncurses tczs and no GUI; other tcz extensions are installed
# on demand (or into the TCE directory) from the mirror with `tce-load`, or
# automatically for a missing command in interactive bash.
# TINYCORE_TARBALL=file overrides the pinned image (pins.sh). Needs
# unsquashfs (squashfs-tools), zstd and python3 on the host.
set -euo pipefail

. "$(dirname "$0")/../../lib/env.sh"   # root, build, guest, dl, base_bundle, fetch_verified
. "$guest/lib/stage.sh"                # install_tree, install_common, install_user, install_readme
. "$guest/lib/image.sh"                # distro_images
. "$guest/distro/tinycore/pins.sh"     # TINYCORE_*
umask 022
here="$guest/distro/tinycore"

# --- the official image and its rootfs cpio ------------------------------------
img="${TINYCORE_TARBALL:-}"
if [ -z "$img" ]; then
	img="$dl/$TINYCORE_TARBALL_NAME"
	fetch_verified "$TINYCORE_URL" "$img" "$TINYCORE_SHA256"
fi
[ -f "$img" ] || { echo "tinycore: $img: no such file" >&2; exit 1; }
echo "tinycore: $img"
command -v zstd >/dev/null || { echo "tinycore: need zstd on the host" >&2; exit 1; }

stage="$distro_out/tinycore-root"
mkdir -p "$distro_out"
rm -rf "$stage"
mkdir -p "$stage"
# The MBR's first partition is a FAT32 file system whose root holds
# rootfs-piCore64-17.0.zst, a zstd-compressed newc cpio archive. Read the
# gzip image in memory, follow the FAT chain to the file, check its pinned
# size and SHA-256, decompress it and unpack the cpio (regular files,
# directories, symlinks and hard links; device nodes are left out).
python3 -I - "$img" "$stage" "$TINYCORE_ROOTFS_NAME" "$TINYCORE_ROOTFS_SHA256" "$TINYCORE_ROOTFS_SIZE" <<'EOF'
import gzip, hashlib, os, stat, struct, subprocess, sys

img, stage, want_name, want_sha, want_size = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5])

def die(msg):
    sys.exit(f"tinycore: {msg}")

with gzip.open(img, "rb") as f:
    data = f.read()
if len(data) < 512 or data[510:512] != b"\x55\xaa":
    die(f"{img}: no MBR")
lba, nsec = struct.unpack_from("<II", data, 446 + 8)
ptype = data[446 + 4]
if ptype not in (0x0B, 0x0C):
    die(f"{img}: partition 1 is type {ptype:#x}, not FAT32")
part_off = lba * 512
bs = data[part_off:part_off + 512]
bps, spc, rsv, nf = struct.unpack_from("<HBHB", bs, 11)
if bps != 512 or spc == 0 or nf == 0:
    die(f"{img}: partition 1 is not a FAT file system")
fatsz = struct.unpack_from("<I", bs, 36)[0]
rootclus = struct.unpack_from("<I", bs, 44)[0]
fat_off = part_off + rsv * bps
data_off = part_off + (rsv + nf * fatsz) * bps

def chain(c):
    seen = set()
    while 2 <= c < 0x0FFFFFF8:
        if c in seen:
            die(f"{img}: FAT cluster loop at {c}")
        seen.add(c)
        yield c
        c = struct.unpack_from("<I", data, fat_off + c * 4)[0] & 0x0FFFFFFF

def read_chain(c, size=None):
    out = bytearray()
    for x in chain(c):
        start = data_off + (x - 2) * spc * bps
        out += data[start:start + spc * bps]
        if size is not None and len(out) >= size:
            break
    return bytes(out[:size] if size is not None else out)

rootfs = None
b = read_chain(rootclus)
lfn = []
for i in range(0, len(b), 32):
    e = b[i:i + 32]
    if e[0] == 0:
        break
    if e[0] == 0xE5:
        lfn = []
        continue
    attr = e[11]
    if attr == 0x0F:
        part = e[1:11] + e[14:26] + e[28:32]
        lfn.insert(0, part.decode("utf-16le", "ignore").split("\0")[0])
        continue
    if attr & 0x08:
        lfn = []
        continue
    short = e[0:8].decode("ascii", "ignore").rstrip()
    ext = e[8:11].decode("ascii", "ignore").rstrip()
    full = "".join(lfn) or (short + ("." + ext if ext else ""))
    lfn = []
    if full != want_name:
        continue
    cl = struct.unpack_from("<H", e, 26)[0] | (struct.unpack_from("<H", e, 20)[0] << 16)
    size = struct.unpack_from("<I", e, 28)[0]
    rootfs = read_chain(cl, size)
    if len(rootfs) != size:
        die(f"{img}: {want_name}: FAT chain ends early ({len(rootfs)} of {size} bytes)")
    break
if rootfs is None:
    die(f"{img}: {want_name} not found in partition 1")
if len(rootfs) != want_size:
    die(f"{img}: {want_name}: {len(rootfs)} bytes, expected {want_size}")
got = hashlib.sha256(rootfs).hexdigest()
if got != want_sha:
    die(f"{img}: {want_name}: sha256 {got}, expected {want_sha}")
cpio = subprocess.run(["zstd", "-dc"], input=rootfs, stdout=subprocess.PIPE, check=True).stdout

# newc cpio: entries first, then write files and hard links, then modes.
entries = []
i = 0
while True:
    if cpio[i:i + 6] not in (b"070701", b"070702"):
        die(f"rootfs cpio: bad magic at {i}")
    h = cpio[i:i + 110]
    vals = [int(h[6 + 8 * j:6 + 8 * (j + 1)], 16) for j in range(13)]
    ino, mode, uid, gid, nlink, mtime, filesize, dmaj, dmin, rmaj, rmin, namesize, chk = vals
    name = cpio[i + 110:i + 110 + namesize - 1].decode("utf-8")
    off = (110 + namesize + 3) & ~3
    body = cpio[i + off:i + off + filesize]
    i += off + ((filesize + 3) & ~3)
    if name == "TRAILER!!!":
        break
    name = name.lstrip("/")
    if name.startswith("./"):
        name = name[2:]
    if name in ("", "."):
        continue
    if any(c in ("", ".", "..") for c in name.split("/")):
        die(f"rootfs cpio: unsafe path {name!r}")
    entries.append((name, mode, ino, dmaj, dmin, filesize, body))

def fullname(rel):
    return os.path.join(stage, rel)

# Group hard links by (devmajor, devminor, ino); the data is on one entry.
groups = {}
for idx, (name, mode, ino, dmaj, dmin, filesize, body) in enumerate(entries):
    if stat.S_ISREG(mode):
        groups.setdefault((dmaj, dmin, ino), []).append(idx)

handled = set()
for name, mode, ino, dmaj, dmin, filesize, body in entries:
    if stat.S_ISDIR(mode):
        os.makedirs(fullname(name), exist_ok=True)
        continue
    if stat.S_ISLNK(mode):
        os.makedirs(os.path.dirname(fullname(name)), exist_ok=True)
        os.symlink(body.decode("utf-8"), fullname(name))
        continue
    if not stat.S_ISREG(mode):
        continue   # device nodes and FIFOs: the base mounts devtmpfs
    key = (dmaj, dmin, ino)
    g = groups[key]
    if len(g) > 1:
        if key in handled:
            continue
        handled.add(key)
        data = max((entries[j][6] for j in g), key=len)
        first = entries[g[0]][0]
        os.makedirs(os.path.dirname(fullname(first)), exist_ok=True)
        with open(fullname(first), "wb") as f:
            f.write(data)
        for j in g[1:]:
            p = entries[j][0]
            os.makedirs(os.path.dirname(fullname(p)), exist_ok=True)
            os.link(fullname(first), fullname(p))
        continue
    os.makedirs(os.path.dirname(fullname(name)), exist_ok=True)
    with open(fullname(name), "wb") as f:
        f.write(body)

for name, mode, ino, dmaj, dmin, filesize, body in entries:
    if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
        continue
    os.chmod(fullname(name), mode & 0o7777)
EOF
chmod -R u+rwX "$stage"
echo tinycore > "$stage/usr/lib/kw-distro"

# --- what the image does not need ----------------------------------------------
# Tiny Core's initrd /init (switch_root; the base initramfs has its own
# /init), RPi kernel modules and firmware (empty directories in the rootfs),
# the PXE bootloader, and the /dev nodes of the cpio (the base mounts
# devtmpfs). Tiny Core's /etc/init.d scripts and tce tools stay for the
# userland; tc-config is simply never run.
rm -rf "$stage/init" "$stage/lib/modules" "$stage/lib/firmware" \
	"$stage/usr/local/lib/firmware" "$stage/usr/share/syslinux" \
	"$stage/dev"
mkdir -p "$stage/dev"
chmod 755 "$stage/dev"

# --- the distro and its rootfs overlay -----------------------------------------
install_tree "$here/rootfs" "$stage"

# --- GNU bash and its deps (pinned piCore64 tczs) ------------------------------
# Tiny Core's busybox ash has no command_not_found_handle; bash.tcz gives
# interactive sessions bash and the hook for missing commands (and
# readline.tcz/ncurses.tcz its runtime libraries and terminfo). Each tcz is
# checked against its pinned SHA-256, extracted with unsquashfs on the host
# and merged into the stage; the tce.installed markers (empty, like
# tce-load's for a package with no install script) keep tce-load from
# installing them again.
command -v unsquashfs >/dev/null ||
	{ echo "tinycore: need unsquashfs (squashfs-tools) on the host" >&2; exit 1; }
tczs="$distro_out/tinycore-tcz"
rm -rf "$tczs"
mkdir -p "$tczs" "$dl/tinycore-tcz"
while read -r f sum extra; do
	case ${f-} in '' | \#*) continue ;; esac
	[ -n "${sum-}" ] && [ -z "${extra-}" ] ||
		{ echo "tinycore: pins.sh TINYCORE_TCZS: malformed line: $f ${sum-}" >&2; exit 1; }
	fetch_verified "$TINYCORE_TCZ_URL/$f" "$dl/tinycore-tcz/$f" "$sum"
	unsquashfs -no-xattrs -d "$tczs/${f%.tcz}" "$dl/tinycore-tcz/$f" >/dev/null
	[ -d "$tczs/${f%.tcz}/usr" ] ||
		{ echo "tinycore: $f: unsquashfs made no usr tree" >&2; exit 1; }
	cp -a --remove-destination "$tczs/${f%.tcz}/." "$stage/"
done <<< "$TINYCORE_TCZS"
rm -rf "$tczs"
mkdir -p "$stage/usr/local/tce.installed"
for x in bash readline ncurses; do
	rm -f "$stage/usr/local/tce.installed/$x"
	: > "$stage/usr/local/tce.installed/$x"
	chmod 644 "$stage/usr/local/tce.installed/$x"
done
for f in usr/local/bin/bash usr/local/lib/libncursesw.so.6 \
	usr/local/lib/libreadline.so.8 usr/local/share/terminfo/x/xterm-256color; do
	[ -e "$stage/$f" ] || { echo "tinycore: extracted tcz tree has no $f" >&2; exit 1; }
done

# --- the baked command -> extension map ----------------------------------------
# The repository's provides.db.gz lists each tcz's files (records separated
# by a blank line: extension name, then paths, a leading slash optional).
# Build the compact table that kw-tce-install looks in first: commands in
# the bin dirs, sorted and unique, one "CMD<TAB>EXT.tcz" per command, a
# non--dev extension preferred. ~67 KiB raw (2898 commands for the pinned
# file); misses fall back to fetching provides.db at runtime.
provides="$dl/tinycore-tcz/$TINYCORE_PROVIDES_NAME"
fetch_verified "$TINYCORE_TCZ_URL/$TINYCORE_PROVIDES_NAME" "$provides" "$TINYCORE_PROVIDES_SHA256"
map="$stage/usr/local/lib/kw-tce-commands"
python3 -I - "$provides" "$map" <<'EOF'
import gzip, sys
src, out = sys.argv[1], sys.argv[2]
bins = {"usr/local/bin", "usr/local/sbin", "usr/bin", "usr/sbin", "bin", "sbin"}
best = {}
dev = {}
with gzip.open(src, "rt", encoding="utf-8", errors="replace") as f:
    raw = f.read()
for rec in raw.split("\n\n"):
    lines = [l.strip() for l in rec.splitlines() if l.strip()]
    if not lines:
        continue
    ext = lines[0].lstrip("/")
    if not ext.endswith(".tcz"):
        continue
    for p in lines[1:]:
        p = p.lstrip("/")
        d, sep, cmd = p.rpartition("/")
        if not sep or d not in bins or not cmd:
            continue
        if ext.endswith("-dev.tcz"):
            dev.setdefault(cmd, ext)
        elif cmd not in best or ext < best[cmd]:
            best[cmd] = ext
m = dict(dev)
m.update(best)
with open(out, "w") as f:
    for cmd in sorted(m):
        f.write(f"{cmd}\t{m[cmd]}\n")
EOF
chmod 644 "$map"
awk -F '\t' '$1 == "tree" && $2 == "tree.tcz" { f = 1 } END { exit !f }' "$map" ||
	{ echo "tinycore: $map has no tree -> tree.tcz" >&2; exit 1; }

install_common "$stage"
grep -qx hvc0 "$stage/etc/securetty" || echo hvc0 >> "$stage/etc/securetty"

# Tiny Core's default /etc/sudoers is root and tc, passwordless for tc; the
# unkernel user account (uid 1000) is added below. /usr/bin/sudo is not
# setuid in the upstream cpio (tc-config sets it), so set it here.
grep -q '^user[[:space:]]' "$stage/etc/sudoers" ||
	printf '\nDefaults env_keep += "ENV"\nuser ALL=(ALL) NOPASSWD: ALL\n' >> "$stage/etc/sudoers"
chmod 440 "$stage/etc/sudoers"
chmod 4755 "$stage/bin/busybox.suid" "$stage/usr/bin/sudo"

# The groups the dev nodes and the kw sessions want (the kw layer sets
# device ownership by name; install_user adds user to them).
for g in tty:5 sudo:27 audio:29 video:44 users:100 input:104; do
	n=${g%:*} id=${g#*:}
	if ! grep -q "^$n:" "$stage/etc/group"; then
		! awk -F: -v id="$id" '$3 == id { f = 1 } END { exit !f }' "$stage/etc/group" ||
			{ echo "tinycore: gid $id is taken: pick another for $n" >&2; exit 1; }
		echo "$n:x:$id:" >> "$stage/etc/group"
		[ ! -f "$stage/etc/gshadow" ] || echo "$n:!::" >> "$stage/etc/gshadow"
	fi
done

# --- the user ------------------------------------------------------------------
# The unkernel user (uid 1000, bash, /home/user with the README); Tiny
# Core's tc (uid 1001, /home/tc) is kept as the distro ships it. user is in
# staff so Tiny Core's tce tools (chown user:staff) and the device groups
# work. root's shell becomes bash too; /bin/bash links to /usr/local/bin.
ln -sfn /usr/local/bin/bash "$stage/bin/bash"
for s in /usr/local/bin/bash /bin/bash; do
	grep -qx "$s" "$stage/etc/shells" || echo "$s" >> "$stage/etc/shells"
done
sed -i 's#^root:x:0:0:root:/root:/bin/sh$#root:x:0:0:root:/root:/usr/local/bin/bash#' "$stage/etc/passwd"
grep -qx 'root:x:0:0:root:/root:/usr/local/bin/bash' "$stage/etc/passwd" ||
	{ echo "tinycore: could not set root's shell to bash" >&2; exit 1; }
install_user "$stage" /usr/local/bin/bash sudo staff audio video input users tty
install_readme "$stage" tinycore NAME="Tiny Core Linux (piCore64)" USERLAND="glibc, bash, busybox" \
	PKG="tce-load -wi" MIRROR="Tiny Core's" AUTO=KW_AUTO_TCE DISTRO=tinycore REPO=https://github.com/pithings/unkernel
mkdir -p "$stage/home/tc"
chmod 700 "$stage/home/tc"
cp "$stage/etc/skel/.profile" "$stage/etc/skel/.bashrc" "$stage/home/tc/"
printf 'user\n' > "$stage/etc/sysconfig/tcuser"
chmod 644 "$stage/etc/sysconfig/tcuser"
ln -sfn /tmp/tce "$stage/etc/sysconfig/tcedir"

# --- mktree.py's upstream metadata ---------------------------------------------
# The upstream is a cpio, not a tarball: mktree.py takes owners, modes and
# mtimes from the metadata tar given to distro_images, and only reads file
# data from STAGE. Write a metadata-only tar of the final tree, all
# root:root (Tiny Core's files are root:root throughout) and fixed
# TINYCORE_EPOCH, with no file data; modes are STAGE's (setuid included).
# The user homes get their uids from passwd/group: home/user 1000:1000,
# home/tc 1001:50 (tc:staff).
meta="$distro_out/tinycore-upstream.tar"
python3 -I - "$stage" "$meta" "$TINYCORE_EPOCH" <<'EOF'
import os, stat, sys, tarfile
stage, out, epoch = sys.argv[1], sys.argv[2], int(sys.argv[3])
def info(name, rel, full, st):
    i = tarfile.TarInfo(name)
    i.uname = i.gname = ""
    i.mtime = epoch
    i.mode = stat.S_IMODE(st.st_mode)
    if rel == "home/user" or rel.startswith("home/user/"):
        i.uid = i.gid = 1000
    elif rel == "home/tc" or rel.startswith("home/tc/"):
        i.uid, i.gid = 1001, 50
    else:
        i.uid = i.gid = 0
    if stat.S_ISDIR(st.st_mode):
        i.type = tarfile.DIRTYPE
    elif stat.S_ISLNK(st.st_mode):
        i.type = tarfile.SYMTYPE
        i.linkname = os.readlink(full)
        i.mode = 0o777
    elif stat.S_ISREG(st.st_mode):
        i.type = tarfile.REGTYPE
        i.size = 0
    else:
        raise SystemExit(f"tinycore: {name}: unexpected file type")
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

distro_images tinycore "$stage" "$meta" "tinycore-$TINYCORE_VERSION" "${user_owner[@]}"
rm -f "$meta"
