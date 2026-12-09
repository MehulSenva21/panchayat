import { maskPhone, normalizePhone } from './phone';

describe('normalizePhone', () => {
  it.each([
    ['+919876543210', '+919876543210'],
    ['9876543210', '+919876543210'],
    ['098765 43210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
  ])('normalises %s to E.164', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(['12345', 'abcdefghij', '+91 79 2632 1234', '+447700900123', ''])(
    'rejects %p (invalid or landline)',
    (input) => {
      expect(normalizePhone(input)).toBeNull();
    },
  );

  it('masks all but the last four digits', () => {
    expect(maskPhone('+919876543210')).toBe('*********3210');
  });
});
