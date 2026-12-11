import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 characters', () => {
    expect(generatePublicId()).toHaveLength(11);
  });

  it('should use only URL-safe characters', () => {
    const ids = Array.from({ length: 500 }, () => generatePublicId());

    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });

  it('should return a different value on each call', () => {
    const ids = Array.from({ length: 500 }, () => generatePublicId());

    expect(new Set(ids).size).toBe(ids.length);
  });
});
