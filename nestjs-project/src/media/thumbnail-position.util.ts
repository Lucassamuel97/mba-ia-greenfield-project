import {
  THUMBNAIL_FALLBACK_SECONDS,
  THUMBNAIL_POSITION_RATIO,
} from './media.constants';

/**
 * The instant of the frame used as thumbnail: 10% into the video, which
 * skips the black frames and intros of the very beginning. Without a known
 * duration, a fixed instant is used instead.
 */
export function thumbnailTimestamp(durationSeconds: number | null): number {
  if (
    durationSeconds === null ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return THUMBNAIL_FALLBACK_SECONDS;
  }
  return durationSeconds * THUMBNAIL_POSITION_RATIO;
}
