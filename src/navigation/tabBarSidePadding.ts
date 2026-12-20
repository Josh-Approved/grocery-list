/** iPhone Duo's outer display has a right-only status column. React Navigation's
 *  bottom tab bar pads max(left, right) on both sides, which centres the tabs on the
 *  full display while every screen stops at the column. Pad each side by its own
 *  inset instead; explicit paddingLeft/Right override the library's paddingHorizontal. */
export function tabBarSidePadding(insets: { left: number; right: number }) {
  return { paddingLeft: insets.left, paddingRight: insets.right };
}
