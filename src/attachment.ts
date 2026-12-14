// Matrix EncryptedFile v2: https://spec.matrix.org/latest/client-server-api/#sending-encrypted-attachments
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=+$/, '');

export async function encryptAttachment(input: Blob) {
  const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, true, ['encrypt', 'decrypt']);
  const counter = new Uint8Array(16);
  crypto.getRandomValues(counter.subarray(0, 8));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-CTR', counter, length: 64 }, key, await input.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
  return {
    blob: new Blob([ciphertext], { type: 'application/octet-stream' }),
    file: {
      v: 'v2',
      key: await crypto.subtle.exportKey('jwk', key),
      iv: base64(counter),
      hashes: { sha256: base64(hash) },
    },
  };
}
