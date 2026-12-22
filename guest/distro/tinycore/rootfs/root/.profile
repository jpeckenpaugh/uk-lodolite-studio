# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# /root/.profile of the Tiny Core image: Tiny Core's would exec
# /bin/login -f tc, switching a root shell to the tc account (and its
# autologin); a root shell (kw.user=root) only gets the kw profile files.

[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc
