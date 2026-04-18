const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const AES_GCM_IV_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;

function bytesToBase64(bytes: Uint8Array): string {
  let value = '';

  for (const byte of bytes) {
    value += String.fromCharCode(byte);
  }

  return btoa(value);
}

function base64ToBytes(value: string): Uint8Array {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);

  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }

  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function deriveWrappingKey(wrappingKey: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest('SHA-256', textEncoder.encode(wrappingKey));

  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encrypt(plaintext: string, wrappingKey: string): Promise<string> {
  const key = await deriveWrappingKey(wrappingKey);
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_LENGTH));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
      },
      key,
      textEncoder.encode(plaintext),
    ),
  );
  const ciphertext = encrypted.slice(0, encrypted.length - AES_GCM_TAG_LENGTH);
  const tag = encrypted.slice(encrypted.length - AES_GCM_TAG_LENGTH);

  return [iv, ciphertext, tag].map(bytesToBase64).join(':');
}

export async function decrypt(encryptedString: string, wrappingKey: string): Promise<string> {
  const [ivBase64, ciphertextBase64, tagBase64] = encryptedString.split(':');

  if (!ivBase64 || !ciphertextBase64 || !tagBase64) {
    throw new Error('Invalid encrypted value format.');
  }

  const iv = base64ToBytes(ivBase64);

  if (iv.length !== AES_GCM_IV_LENGTH) {
    throw new Error('Invalid encrypted value IV.');
  }

  const ciphertext = base64ToBytes(ciphertextBase64);
  const tag = base64ToBytes(tagBase64);
  const payload = new Uint8Array(ciphertext.length + tag.length);

  payload.set(ciphertext, 0);
  payload.set(tag, ciphertext.length);

  const key = await deriveWrappingKey(wrappingKey);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
    },
    key,
    toArrayBuffer(payload),
  );

  return textDecoder.decode(plaintext);
}