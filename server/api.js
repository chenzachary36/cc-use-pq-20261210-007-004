import { dossier, exportEvidence } from '../dispatch/evidence.js';
import { historyView, nightDesk, parseAt } from '../dispatch/night.js';
import { reject } from '../dispatch/errors.js';
import { chooseEncoding, encodeBody, encodingHeaders } from './encoding.js';

function json(request, response, body, status = 200) {
  const raw = JSON.stringify(body);
  const encoding = chooseEncoding(request);
  const { data, encoding: used } = encodeBody(raw, encoding);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    ...encodingHeaders(used),
  });
  response.end(data);
}

async function payload(request) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
    reject('json_required', '请求应使用 JSON', 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16384) {
      request.resume();
      reject('too_large', '请求数据过大', 413);
    }
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    reject('invalid_json', '无法读取 JSON 对象', 400);
  }
}

const detail = /^\/api\/journeys\/([0-9a-f-]{36})(?:\/(evidence\.csv|handover|rebook|cancel|gate|desk|history))?$/;

export async function api(desk, request, response, url) {
  const path = url.pathname;
  if (request.method === 'GET') {
    if (path === '/api/layout') {
      const { legs, ...compact } = desk.schedule();
      return json(request, response, compact);
    }
    if (path === '/api/board') return json(request, response, { jobs: desk.board() });
    if (path === '/api/capacity') {
      const place = url.searchParams.get('place') ?? '';
      if (place && !desk.schedule().facilities.some(facility => facility.id === place)) {
        reject('unknown_facility', '查不到该场站', 404);
      }
      return json(request, response, { legs: desk.capacity(place) });
    }
  }

  if (request.method === 'POST') {
    if (path === '/api/preview') return json(request, response, desk.preview(await payload(request)));
    if (path === '/api/journeys') {
      return json(request, response, desk.action('book', null, request.headers['x-desk-request'], await payload(request)), 201);
    }
  }
  const match = detail.exec(path);
  if (match) {
    const [, id, command] = match;
    const row = () => desk.get(id);
    if (request.method === 'GET' && command === 'evidence.csv') {
      const at = parseAt(url.searchParams.get('at'), desk.schedule());
      const raw = exportEvidence(row(), desk.schedule(), at);
      const encoding = chooseEncoding(request);
      const { data, encoding: used } = encodeBody(raw, encoding);
      response.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Length': data.length,
        'Content-Disposition': 'attachment; filename="transfer-' + id + '.csv"',
        'Cache-Control': 'no-store',
        ...encodingHeaders(used),
      });
      response.end(data);
      return;
    }
    if (request.method === 'GET' && command === 'desk') {
      return json(request, response, nightDesk(row(), desk.schedule()));
    }
    if (request.method === 'GET' && command === 'history') {
      const at = url.searchParams.get('at');
      return json(request, response, historyView(row(), desk.schedule(), at));
    }
    if (request.method === 'GET' && !command) return json(request, response, dossier(row()));
    if (request.method === 'POST' && command && command !== 'evidence.csv' && command !== 'desk' && command !== 'history') {
      return json(request, response, desk.action(command, id, request.headers['x-desk-request'], await payload(request)));
    }
    reject('method', '该入口不支持此操作', 405);
  }
  reject('unknown_endpoint', '查不到该服务入口', 404);
}
