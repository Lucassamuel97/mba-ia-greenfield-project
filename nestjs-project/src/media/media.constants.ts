export const FFPROBE_COMMAND = 'ffprobe';
export const FFMPEG_COMMAND = 'ffmpeg';

// Both tools read only the index and a few frames, even over HTTP, so these
// limits are generous. They exist to stop a process that hangs.
export const FFPROBE_TIMEOUT_MS = 60_000;
export const FFMPEG_TIMEOUT_MS = 120_000;

// The thumbnail is the frame at this fraction of the duration.
export const THUMBNAIL_POSITION_RATIO = 0.1;
// Used when the duration is unknown.
export const THUMBNAIL_FALLBACK_SECONDS = 1;

// JPEG quality of the extracted frame, from 2 (best) to 31 (worst).
export const THUMBNAIL_JPEG_QUALITY = 3;
