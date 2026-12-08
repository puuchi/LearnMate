/** Keep the time under the pointer fixed while changing pixels per hour. */
export function zoomScrollTop(scrollTop: number, anchorY: number, headerHeight: number, oldHourHeight: number, newHourHeight: number): number {
  const timeOffset = scrollTop + anchorY - headerHeight
  return Math.max(0, timeOffset * newHourHeight / oldHourHeight - anchorY + headerHeight)
}
export function wheelZoomDelta(deltaY: number, deltaMode: number): number {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 100 : 1)
  return Math.max(-80, Math.min(80, pixels))
}
