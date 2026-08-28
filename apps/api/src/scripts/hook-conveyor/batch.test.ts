import { describe, expect, test } from 'bun:test';
import { MAX_LINE_CHARS, parseBatch } from './batch.ts';

const valid = {
  id: 'H02V01',
  persona: 'long dark curly hair, green eyes',
  background: 'cozy kitchen, morning light',
  line: 'giiirl… what is that?',
};

describe('parseBatch', () => {
  test('accepts a valid batch and trims fields', () => {
    const [v] = parseBatch([{ ...valid, line: '  hi there  ' }]);
    expect(v).toEqual({ ...valid, line: 'hi there' });
  });
  test('rejects a non-array and an empty array', () => {
    expect(() => parseBatch({})).toThrow('BATCH_INVALID');
    expect(() => parseBatch([])).toThrow('BATCH_INVALID');
  });
  test('rejects missing/empty fields', () => {
    expect(() => parseBatch([{ ...valid, line: '' }])).toThrow('BATCH_INVALID');
    expect(() => parseBatch([{ id: 'X' }])).toThrow('BATCH_INVALID');
  });
  test('rejects unsafe and duplicate ids', () => {
    expect(() => parseBatch([{ ...valid, id: '../evil' }])).toThrow('BATCH_INVALID');
    expect(() => parseBatch([valid, valid])).toThrow('BATCH_INVALID');
  });
  test('rejects ids that differ only by case (Windows directory collision)', () => {
    expect(() => parseBatch([valid, { ...valid, id: valid.id.toLowerCase() }])).toThrow(
      'BATCH_INVALID',
    );
  });
  test('rejects a line that cannot fit the 5s video tail', () => {
    expect(() => parseBatch([{ ...valid, line: 'x'.repeat(MAX_LINE_CHARS + 1) }])).toThrow(
      'BATCH_INVALID',
    );
  });
  test('accepts an optional subject and voice', () => {
    const [v] = parseBatch([{ ...valid, subject: 'man', voice: 'abc123' }]);
    if (!v) throw new Error('expected one parsed variant');
    expect(v.subject).toBe('man');
    expect(v.voice).toBe('abc123');
  });
  test('rejects an unknown subject', () => {
    expect(() => parseBatch([{ ...valid, subject: 'robot' }])).toThrow('BATCH_INVALID');
  });
});
