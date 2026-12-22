# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# ~/.profile of the "user" account of the Tiny Core image: Tiny Core's
# /etc/profile (and the kw profile.d files) run first; this only sources
# the kw profile files where a login shell has not read them yet (the kw
# prompt and ENV=/usr/lib/kw/shrc come from /etc/profile.d/kw-prompt.sh).
# Tiny Core's own .profile would override PS1 and ENV and run startx.

[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc
