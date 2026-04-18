import { decrypt, encrypt } from '../../src/crypto/encryption';

describe('encryption', () => {
  it('round-trips encrypted values', async () => {
    const ciphertext = await encrypt('hello world', 'wrapping-key');
    const plaintext = await decrypt(ciphertext, 'wrapping-key');

    expect(plaintext).toBe('hello world');
  });

  it('produces distinct ciphertexts for repeated encryption', async () => {
    const first = await encrypt('same plaintext', 'wrapping-key');
    const second = await encrypt('same plaintext', 'wrapping-key');

    expect(first).not.toBe(second);
  });
});