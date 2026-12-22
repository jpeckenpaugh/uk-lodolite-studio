# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
# No-op replacement of service.libreelec.settings/service.py for unkernel.
# Kodi's LibreELEC build refuses to start without this add-on installed, but
# the upstream service imports dbus_utils at once and fails on the missing
# system D-Bus (and manages systemd services that this image does not run),
# raising a "LibreELEC Configuration error" toast every boot. Keep the
# add-on installed and its service running without touching D-Bus/systemd.

import xbmc


if __name__ == "__main__":
    monitor = xbmc.Monitor()
    while not monitor.abortRequested():
        if monitor.waitForAbort(60):
            break
