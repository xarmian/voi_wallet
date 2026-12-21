// Content is capped at this width and centered on wider windows (tablets). The backdrop stays full-bleed.
export const MAX_CONTENT_WIDTH = 640;

export const columnStyle = {
  width: '100%',
  maxWidth: MAX_CONTENT_WIDTH,
  alignSelf: 'center',
} as const;

export const contentColumnStyle = {
  ...columnStyle,
  backgroundColor: 'transparent',
} as const;

// Gorhom pins the absolute container to both edges. Clear those offsets
// with logical edges so Yoga can honor alignSelf while the scrim fills the window.
export const bottomSheetColumnStyle = {
  ...columnStyle,
  start: 'auto',
  end: 'auto',
} as const;
