# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# Pinned inputs of the Tiny Core Linux image (build.sh), sourced: the
# official aarch64 piCore64 17.0 disk image for Raspberry Pi (the aarch64
# port of Tiny Core Linux; Tiny Core 17.1 is x86/x86_64 only), and the
# rootfs cpio archive in its FAT boot partition. build.sh reads the image's
# MBR and FAT32 partition directly (no root, no uncompressed .img on
# disk), takes rootfs-piCore64-17.0.zst out of it, checks its SHA-256 and
# unpacks the cpio. TINYCORE_TARBALL=file overrides the download (another
# image with the same layout).
#
# TINYCORE_TCZS are the piCore64 extensions baked into the image: GNU bash
# (5.3) for command_not_found_handle and its deps readline and ncurses
# (the libs and terminfo for interactive line editing). They are fetched
# from the piCore64 17.x aarch64 repository, checked, extracted with
# unsquashfs and merged into the stage (build.sh); the runtime
# `tce-load -wi` uses the same repository mirror for missing commands.
# TINYCORE_PROVIDES is the repository's file list (gzip, ~11 MiB
# uncompressed), pinned so that the image's compact command -> extension
# table (/usr/local/lib/kw-tce-commands) is reproducible; the same
# provides.db.gz is fetched lazily at runtime for commands not in it.
# Lines are "FILE SHA256".
#
# TINYCORE_EPOCH is the fixed mtime of every file of the image (2026-08-02
# 00:00 UTC, the release date), as mktree.py takes owners, modes and times
# from the metadata tar build.sh generates: a reproducible image.
TINYCORE_VERSION=17.0
TINYCORE_TARBALL_NAME="piCore64-$TINYCORE_VERSION.img.gz"
TINYCORE_URL="http://www.tinycorelinux.net/17.x/aarch64/release/RPi/$TINYCORE_TARBALL_NAME"
TINYCORE_SHA256=13fe9d11fc8800177d4ed1b66c2ebff0460c4079c29172744c98794ca57c13de
# The rootfs cpio, compressed with zstd, in the image's FAT32 partition.
TINYCORE_ROOTFS_NAME="rootfs-piCore64-$TINYCORE_VERSION.zst"
TINYCORE_ROOTFS_SIZE=3458656
TINYCORE_ROOTFS_SHA256=aed587061d3f00a527a77f1d8a7f3c9a84bb7b4706d110fa7c12c5f8a3a3a385
TINYCORE_TCZ_URL="http://repo.tinycorelinux.net/17.x/aarch64/tcz"
TINYCORE_TCZS="
bash.tcz 2e537683242881e57b03c16cdfdae5f1b699b23061eb8daef74d7a4d4f0e120b
readline.tcz b4d763777e20d9a355f83daf1e09b22adf8e6e025d8737ccf158d9647694803b
ncurses.tcz f6b086e81e682b337a68d82d7f9e946cc0dfde4aca897b07a30c2053ca2009be
"
TINYCORE_PROVIDES_NAME="provides.db.gz"
TINYCORE_PROVIDES_SHA256=6676922f86cb046961b892fd2c32b68b2a0f562df2ea4402842f33b548695b87
TINYCORE_EPOCH=1785628800
