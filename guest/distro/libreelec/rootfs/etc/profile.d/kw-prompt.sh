# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# Prompt: a minimal take on oh-my-zsh's pygmalion theme, "dir ⇒", and ENV
# for interactive non-login shells: busybox ash reads ENV, /usr/lib/kw/shrc
# (the kw-*.sh files, this one included). LibreELEC's /etc/profile sets
# PATH and HOME and sources every /etc/profile.d file; 10-locale.conf sets
# LANG, set it here too for shells that skip the profile.

# unkernel: the prompt and the kw profile files in every interactive shell.
export LANG=${LANG:-C.UTF-8}
PS1='\[\033[36m\]\w \[\033[35m\]⇒\[\033[0m\] '
export PS1 ENV=/usr/lib/kw/shrc
