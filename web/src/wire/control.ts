// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The host-side gate for Wire remote control: display.ts and
// components/Display.tsx consult isRemoteControlActive() so local keyboard,
// mouse and touch events on the host page never reach the guest's evdev
// devices while a viewer controls them. host.ts sets the flag when control is
// granted, revoked, released, dropped or the session stops.
let active = false;

/** A remote viewer currently has control of the guest's display. */
export const isRemoteControlActive = (): boolean => active;

/** Set whether a remote viewer has control (host.ts). */
export function setRemoteControlActive(next: boolean): void {
	active = !!next;
}
