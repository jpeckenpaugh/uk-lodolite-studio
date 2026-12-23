// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The host-side compatibility flag for Wire remote control: display.ts and
// components/Display.tsx consult isRemoteControlActive() to decide whether
// local keyboard, mouse and touch events on the host page are suppressed. The
// shared control model keeps approved viewers alongside the host, so the host
// input gate is not engaged by shared control and host.ts keeps the flag
// false (it stays available for any future exclusive-control mode).
let active = false;

/** A remote viewer currently has control of the guest's display. */
export const isRemoteControlActive = (): boolean => active;

/** Set whether a remote viewer has control (host.ts). */
export function setRemoteControlActive(next: boolean): void {
	active = !!next;
}
