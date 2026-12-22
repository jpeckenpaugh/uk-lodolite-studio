# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# Prompt: a minimal take on oh-my-zsh's pygmalion theme, "dir ⇒", and ENV
# for interactive non-login shells: Tiny Core's busybox ash reads ENV,
# /usr/lib/kw/shrc (the kw-*.sh files, this one included), and bash reads
# it through ~/.bashrc (which sources shrc). Tiny Core's /etc/profile sets
# PATH and sources every /etc/profile.d/*.sh; set LANG here too for shells
# that skip the profile, so ash and bash count ⇒ as one column.

PS1='\[\033[36m\]\w \[\033[35m\]⇒\[\033[0m\] '
export LANG=${LANG:-C.UTF-8} PS1 ENV=/usr/lib/kw/shrc
