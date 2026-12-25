import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/index.js';

describe('VERSION', () => {
  it('is a non-empty string', () => {
    expect(VERSION).toMatch(/\S/);
  });
});
