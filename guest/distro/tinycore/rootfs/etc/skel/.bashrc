# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# ~/.bashrc of the "user" account of the Tiny Core image: bash reads it in
# interactive non-login shells (a nested bash, sudo -s); source the kw
# profile files (PATH, prompt, command-not-found hook) from shrc. A login
# shell has read /etc/profile, which already sources the kw-*.sh files, so
# shrc skips them there.

[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc
