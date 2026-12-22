# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# Command not found (e.g. tree, htop): install the tcz extension that
# provides the command with `tce-load -wi` (in gray) when there is a
# network, then run the command with its arguments (kw-tce-install does the
# work: provides.db lookup and tce-load). bash calls
# command_not_found_handle in the forked child that was to exec the
# command, with the whole command line as arguments, so running "$@" here
# is running the command; its status is the line's. 127 when nothing
# provides it. Interactive shells only; KW_AUTO_TCE=0 turns it off.

# unkernel: install missing commands.
case $- in *i*)
command_not_found_handle() {
	if [ "${KW_AUTO_TCE:-1}" = 0 ]; then
		echo "bash: $1: command not found" >&2
		return 127
	fi
	/usr/local/sbin/kw-tce-install "$1" || return 127
	"$@"
}
;; esac
