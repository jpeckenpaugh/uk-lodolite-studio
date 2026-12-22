# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# /root/.bashrc of the Tiny Core image: bash reads it in interactive
# non-login root shells (sudo -s, su, kw.user=root then bash); source the
# kw profile files from shrc. A login shell has read /etc/profile.

[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc
