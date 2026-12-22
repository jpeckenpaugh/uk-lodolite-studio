# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# Pinned inputs of the LibreELEC image (build.sh), sourced: the official
# LibreELEC 12.2.1 disk image for Raspberry Pi 4 (aarch64, RPi4 project)
# from releases.libreelec.tv, and the Debian 12 binary packages of the Mesa
# 25.0.7 (bookworm-backports) + glvnd 1.6.0 (bookworm) virgl overlay.
# Its FAT boot partition holds KERNEL and SYSTEM, a SquashFS root file
# system; build.sh takes SYSTEM out of the compressed image at the fixed
# offset and size pinned here (no root, no decompressed .img on disk).
# LIBREELEC_TARBALL=file overrides the download (another image with the
# same layout).
LIBREELEC_VERSION=12.2.1
LIBREELEC_TARBALL_NAME="LibreELEC-RPi4.aarch64-$LIBREELEC_VERSION.img.gz"
LIBREELEC_URL="https://releases.libreelec.tv/$LIBREELEC_TARBALL_NAME"
LIBREELEC_SHA256=689e8e9b08313bbb7117c22879ffbae9c08815cfd2ab2d31a992562ed64dc152
# The SYSTEM SquashFS in the image (bytes, from the first partition's
# directory: 16278016 = 0xf86000, 151138304 bytes), and its SHA-256.
LIBREELEC_SYSTEM_OFFSET=16278016
LIBREELEC_SYSTEM_SIZE=151138304
LIBREELEC_SYSTEM_SHA256=87c64f879ef1c1908911fccab19ac444dfb005c131298ad4bc2f118332d070db
# Fixed mtime for every file of the image (2025-11-01 00:00 UTC, the
# release's date), as mktree.py takes owners, modes and times from the
# metadata tar build.sh generates: a reproducible image.
LIBREELEC_EPOCH=1761955200
# Debian's Mesa 25.0.7 (bookworm-backports, built for glibc 2.36 <= LE's
# 2.38) has the virgl (virtio_gpu/virpipe), llvmpipe and kms_swrast drivers
# statically in libgallium; bookworm libglvnd 1.6.0 provides libEGL.so.1,
# libGLESv2.so.2 and libGLdispatch.so.0, with 50_mesa.json selecting
# libEGL_mesa.so.0. The rest are their runtime dependencies not already in
# LibreELEC (libxml2, libdrm, libexpat, libz, libelf, libstdc++, libgcc_s
# and libc are reused from LE). 23 bookworm and 7 bookworm-backports debs,
# fetched from LIBREELEC_DEBS_URL (deb.debian.org) at their pool paths into
# $dl/libreelec-debs/<filename>; lines are "POOL_PATH SHA256".
LIBREELEC_DEBS_URL="https://deb.debian.org/debian"
LIBREELEC_DEBS="
# bookworm
pool/main/libb/libbsd/libbsd0_0.11.7-2_arm64.deb ef00f132ddd268ee67d756998723ee18543db27ab34930c0a9f1cff75cf55382
pool/main/libe/libedit/libedit2_3.1-20221030-2_arm64.deb 6ca1e355586ebfcfe8122b4d317fcaad4a9a10ca455c6a9bbd36f55bf4be85d3
pool/main/libg/libglvnd/libegl1_1.6.0-1_arm64.deb 707097a275155c600e2e9251c4ee7cdfdb2d8f50a678a850a2526a7bc9664166
pool/main/libf/libffi/libffi8_3.4.4-1_arm64.deb 80b5c36177dc0e29d531c7eddbed3cc7355cb490e49f8cfa5959572d161f27b3
pool/main/libg/libglvnd/libgles2_1.6.0-1_arm64.deb efeb2717380f8411d66b3f669bb99bbd83ff09db3d4a1661533aa31af659608c
pool/main/libg/libglvnd/libglvnd0_1.6.0-1_arm64.deb d5063205fab5322ee686f33f87c6315b3fcd1335ea4e7bc8202b48ed4f9c9e83
pool/main/l/llvm-toolchain-15/libllvm15_15.0.6-4+b1_arm64.deb 9eecca617a53fb80ce0de5c6f475817528b3284cd43eec3863126715dc850dd2
pool/main/libm/libmd/libmd0_1.0.4-2_arm64.deb 99a8c7dd591fae9fb37d8bf8dfdffa850e207fa405b3198c5b24711a5f972381
pool/main/l/lm-sensors/libsensors5_3.6.0-7.1_arm64.deb adfdf7c7ee1a1c7bc61b5bf691d3a501e857c44243c7cdb6c8b81de86592e03b
pool/main/n/ncurses/libtinfo6_6.4-4_arm64.deb baef0f6776f84c7eed4f1146d6e5774689567dad43216894d41da02e6608e4b3
pool/main/libx/libx11/libx11-xcb1_1.8.4-2+deb12u2_arm64.deb 21c7e6f19909bb1e02bb3c2089789791858c54d37e86cef9d7872782c1cb711e
pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb 36c2bf400641a80521093771dc2562c903df4065f9eb03add50d90564337ea6c
pool/main/libx/libxcb/libxcb-dri3-0_1.15-1_arm64.deb a4b2a700d0da1dcaddc6435986d2ae45e8efdb58a2892a2e87cebb0c85dca359
pool/main/libx/libxcb/libxcb-present0_1.15-1_arm64.deb df2148b69f25b6a31af73bcfb355b2ae3724678167457996febb3d335377ca17
pool/main/libx/libxcb/libxcb-randr0_1.15-1_arm64.deb 9e09fe9b7f6ac596f8b14499e9a10c336b7d3ff27e78f751dffeac9975113004
pool/main/libx/libxcb/libxcb-shm0_1.15-1_arm64.deb 825931950d42f51cd795cf2e5b9399d840225491e95ec530e0c5a9145c4ba5a0
pool/main/libx/libxcb/libxcb-sync1_1.15-1_arm64.deb 63f165fb851ffacf021cdc4224fb93f5694a5c03dc699f2f4237aa67e1550d25
pool/main/libx/libxcb/libxcb-xfixes0_1.15-1_arm64.deb e6cfc1f2a68d4c7f0c10e8bf24ebab20d791ba96ec1ca70824ccd927f0fa9e21
pool/main/libx/libxcb/libxcb1_1.15-1_arm64.deb 041d9a68415c3ccf3ce8f4f8b88e4bbfb5dc1f0d97013c6ef8423e620ea50f84
pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb e92569ac33247261aa09adfadc34ced3994ac301cf8b58de415a2d5dbf15ccfc
pool/main/libx/libxshmfence/libxshmfence1_1.3-1_arm64.deb fa2edaae6902681ecd02534dcdf8389ac48714d3385d572cc17747160957acc8
pool/main/z/z3/libz3-4_4.8.12-3.1_arm64.deb 115080b0aee2d75f316da4be24c8a5e88ed7c362c7b4a4cd13f3af9b9da130f2
pool/main/libz/libzstd/libzstd1_1.5.4+dfsg2-5_arm64.deb 95e173c9538f96ede4fc275ec7863f395a97dd0ea62454be9bc914efa1b9be93
# bookworm-backports
pool/main/libd/libdrm/libdrm-amdgpu1_2.4.123-1~bpo12+1_arm64.deb 4460164bf165eb51f16b7308c2b94420c36a4924c320906dc8d6a4d3c4fd4791
pool/main/m/mesa/libegl-mesa0_25.0.7-2~bpo12+1_arm64.deb 1172b7984c812fcadd97e2456c6e267d0133493c7c4593361442990c6c115632
pool/main/m/mesa/libgbm1_25.0.7-2~bpo12+1_arm64.deb 888cee7a3b623c8a0ad9a411d38b490ded10134563f898211575a7880d2ba6bb
pool/main/m/mesa/libgl1-mesa-dri_25.0.7-2~bpo12+1_arm64.deb 911ee0966ab0ba1c8d9a09a299e71ee20a8b4de8aec08dab350b00c13e93a6d4
pool/main/w/wayland/libwayland-client0_1.23.0-1~bpo12+1_arm64.deb b913aa31c504469c3a2ab02765fd698c89fb32a997a8b0fdc9a3009b427ff34a
pool/main/w/wayland/libwayland-server0_1.23.0-1~bpo12+1_arm64.deb 7a26e548f8fa419be72f25953edb5e3c05e2c28fd0f5953eefae8c2d6818f68d
pool/main/m/mesa/mesa-libgallium_25.0.7-2~bpo12+1_arm64.deb 4dc0189d6258388edd067abaf6e14e10254c323b91c966676fd7d0a557ef881f
"
