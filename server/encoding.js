import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

// 回环演练也按真实浏览器的 Accept-Encoding 压缩脚本与业务响应，
// 使 19 KiB 预算按“实际传输字节”计量（ResourceTiming.transferSize）。
export function chooseEncoding(request) {
  const accepted = request?.headers?.['accept-encoding'] ?? '';
  if (/\bbr\b/.test(accepted)) return 'br';
  if (/\bgzip\b/.test(accepted)) return 'gzip';
  return null;
}

export function encodeBody(body, encoding) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (encoding === 'br') {
    return { data: brotliCompressSync(buffer, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }), encoding };
  }
  if (encoding === 'gzip') return { data: gzipSync(buffer, { level: 6 }), encoding };
  return { data: buffer, encoding: null };
}

export function encodingHeaders(encoding) {
  return encoding
    ? { 'Content-Encoding': encoding, Vary: 'Accept-Encoding' }
    : { Vary: 'Accept-Encoding' };
}
