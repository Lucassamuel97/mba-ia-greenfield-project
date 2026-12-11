// Containers browsers play natively. The original file is what gets played,
// so this list decides which uploads can be watched.
export const ALLOWED_VIDEO_CONTENT_TYPES = ['video/mp4', 'video/webm'] as const;

// Tries to insert a draft before giving up on finding a free public id.
export const MAX_PUBLIC_ID_ATTEMPTS = 5;
