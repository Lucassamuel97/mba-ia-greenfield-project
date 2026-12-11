import { thumbnailTimestamp } from './thumbnail-position.util';

describe('thumbnailTimestamp', () => {
  it.each([
    [100, 10],
    [2, 0.2],
    [3600, 360],
  ])('should return 10%% of a duration of %d seconds', (duration, expected) => {
    expect(thumbnailTimestamp(duration)).toBeCloseTo(expected, 10);
  });

  it('should return 1 second when the duration is unknown', () => {
    expect(thumbnailTimestamp(null)).toBe(1);
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])(
    'should return 1 second for the unusable duration %d',
    (duration) => {
      expect(thumbnailTimestamp(duration)).toBe(1);
    },
  );
});
